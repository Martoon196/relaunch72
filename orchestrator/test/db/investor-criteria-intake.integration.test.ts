import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import test from 'node:test';
import { Client, type Pool } from 'pg';
import { InvestorService } from '../../src/portal/investor-service.js';
import { parseInvestorCriteria } from '../../src/portal/investor-criteria.js';
import { assertDisposableTestDatabase, testDatabaseSkipReason } from './database-helper.js';

test('two-stage investor signup records one deal and a typed profile without overwriting an existing brief',
  { skip: testDatabaseSkipReason() }, async () => {
    const url = process.env.TEST_DATABASE_URL!;
    assertDisposableTestDatabase(url);
    const db = new Client({ connectionString: url });
    await db.connect();
    const org = randomUUID(), workspace = randomUUID(), user = randomUUID(), pipeline = randomUUID(), stage = randomUUID();
    const slug = `fit-${workspace.slice(0, 8)}`;
    const owner = `${slug}-owner@example.test`, visitor = `${slug}-visitor@example.test`;
    const rolePool = (role: string) => {
      const connect = async () => {
        const connection = new Client({ connectionString: url });
        await connection.connect();
        await connection.query(`SET ROLE ${role}`);
        return { query: connection.query.bind(connection), release: () => { void connection.end(); } };
      };
      return { connect, async query(sql: string, values: unknown[]) {
        const connection = await connect();
        try { return await connection.query(sql, values); }
        finally { connection.release(); }
      } } as unknown as Pool;
    };
    const service = new InvestorService(rolePool('r72_web'), rolePool('r72_identity_command'), rolePool('r72_crm_command'));
    const form = {strategy_btl:'yes', capital_gbp:'45,000', target_areas:'Durham, DH1', funding:'aip', purchase_timing:'within_3_months', fit_notes:'Light refurbishment only'};
    const criteria = parseInvestorCriteria(name => form[name as keyof typeof form] ?? '');
    try {
      await db.query('SET ROLE r72_owner');
      await db.query(`INSERT INTO app.organizations(id,name,slug,kind) VALUES($1,'Fit form proof',$2,'direct_customer')`, [org, slug]);
      await db.query(`INSERT INTO app.workspaces(id,organization_id,name,slug) VALUES($1,$2,'Test investor desk',$3)`, [workspace,org,slug]);
      await db.query(`INSERT INTO app.users(id,email,status,email_verified_at) VALUES($1,$2,'active',clock_timestamp())`, [user,owner]);
      await db.query(`INSERT INTO app.workspace_memberships(workspace_id,organization_id,user_id,role,status) VALUES($1,$2,$3,'owner','active')`, [workspace, org, user]);
      await db.query(`INSERT INTO app.investor_businesses(workspace_id,administrator_user_id,owner_user_id,owner_email,owner_name,brand_name,access_state,creation_key,creation_hash)
        VALUES($1,$2,$2,$3,'Test Owner','Test Guide','test',$4,decode(repeat('ff',32),'hex'))`, [workspace,user,owner,randomUUID()]);
      await db.query(`INSERT INTO app.pipelines(id,workspace_id,name,slug,is_default) VALUES($1,$2,'Pipeline','pipeline',true)`, [pipeline,workspace]);
      await db.query(`INSERT INTO app.pipeline_stages(id,workspace_id,pipeline_id,name,slug,position,stage_type) VALUES($1,$2,$3,'New','new',1,'open')`, [stage,workspace,pipeline]);
      await db.query(`INSERT INTO app.investor_sites(workspace_id,slug,headline,introduction,contact_email,privacy_url,published)
        VALUES($1,$2,'Property deals','Synthetic test only',$3,'https://example.test/privacy',true)`, [workspace,slug,owner]);
      const site = await service.publicSite(slug);
      assert.equal(site?.brandName, 'Test Guide');
      const token = randomUUID(), offer = 'Durham Deal Filter';
      await assert.rejects(service.captureInvestorFit(slug, token, offer, undefined, criteria), /Start with the signup/);
      const signup = { name: 'Synthetic Investor', email: visitor };
      await service.captureInvestorFit(slug, token, offer, signup);
      await service.captureInvestorFit(slug, token, offer, signup);
      await service.captureInvestorFit(slug, token, offer, undefined, criteria);
      await service.captureInvestorFit(slug, token, offer, undefined, criteria);
      const second = randomUUID();
      await service.captureInvestorFit(slug, second, offer, signup);
      await service.captureInvestorFit(slug, second, offer, undefined, { ...criteria, capitalGbp: 100 });
      const rows = await db.query(`SELECT requirements.criteria, point.consent_status, point.is_verified,
          (SELECT count(*)::int FROM app.opportunities WHERE workspace_id=$1 AND contact_id=point.contact_id) AS opportunities,
          (SELECT count(*)::int FROM app.activities WHERE workspace_id=$1 AND contact_id=point.contact_id AND activity_type='investor.criteria.submitted') AS submissions
        FROM app.contact_points point JOIN app.investor_requirements requirements ON requirements.workspace_id=point.workspace_id AND requirements.contact_id=point.contact_id
        WHERE point.workspace_id=$1 AND point.normalized_value=$2`, [workspace,visitor]);
      assert.deepEqual(rows.rows, [{criteria, consent_status:'unknown', is_verified:false, opportunities:1, submissions:2}]);
      const contact = (await db.query('SELECT contact_id FROM app.contact_points WHERE workspace_id=$1 AND normalized_value=$2',[workspace,visitor])).rows[0].contact_id;
      const identity = { sessionToken: randomUUID(), requestId: randomUUID() };
      await db.query(`INSERT INTO app.user_sessions(token_hash,csrf_secret_hash,user_id,selected_workspace_id,expires_at)
        VALUES($1,decode(repeat('af',32),'hex'),$2,$3,clock_timestamp()+interval '1 hour')`, [createHash('sha256').update(identity.sessionToken).digest(),user,workspace]);
      await service.saveRequirements(identity, { ...form, capital_gbp:'52000', criteria_version:'1', contactId:contact, version:'1' });
      assert.equal((await service.requirements(identity, contact)).criteria?.capitalGbp, 52000);
      const consult = { ...form, strategy_land:'yes', strategy_rent_to_sa:'yes', strategy_title_split:'yes', capital_gbp:'62000', funding:'bridging',
        criteria_version:'2', contactId:contact, version:'2', investor_goal:'Build long-term rental income', investor_experience:'some',
        purchase_budget_gbp:'260000', borrowing_gbp:'195000', capital_availability:'release', finance_readiness:'broker', finance_support:'asked',
        agreed_next_step:'Confirm when funds can be released', follow_up_on:'2026-12-10', internal_notes:'Ask whether timing depends on the sale.' };
      await assert.rejects(service.saveRequirements(identity, { ...consult, capital_gbp:'1e5' }), /whole amount in pounds/);
      await assert.rejects(service.saveRequirements(identity, { ...consult, follow_up_on:'2026-02-30' }), /valid follow-up date/);
      await assert.rejects(service.saveRequirements(identity, {
        ...consult, internal_notes:'"'.repeat(2000), fit_notes:'"'.repeat(1200),
      }), /consultation is too long to save/);
      await service.saveRequirements(identity, consult);
      const saved = (await service.requirements(identity, contact)).criteria;
      assert.deepEqual(saved?.strategies, ['btl','title_split','rent_to_sa','land']);
      assert.equal(saved?.capitalGbp, 62000);
      assert.equal(saved?.funding, 'bridging');
      assert.equal(saved?.consultation?.purchaseBudgetGbp, 260000);
      assert.equal(saved?.consultation?.borrowingGbp, 195000);
      assert.equal(saved?.consultation?.followUpOn, '2026-12-10');
      assert.equal(saved?.consultation?.internalNotes, consult.internal_notes);
      assert.equal((await service.requirementSummaries(identity, [contact]))[contact]?.criteriaStatus, 'recorded');
      await service.saveRequirements(identity, { contactId:contact, version:'3', criteria_version:'2', investor_goal:'Start with a rental', capital_gbp:'0' });
      const partial = await service.requirements(identity, contact);
      assert.equal(partial.criteria?.capitalGbp, 0);
      assert.equal(partial.criteria?.timing, null);
      assert.equal((await service.requirementSummaries(identity, [contact]))[contact]?.criteriaStatus, 'partial');
      const authors = await db.query(`SELECT actor_user_id FROM app.activities WHERE workspace_id=$1 AND activity_type='investor.criteria.saved'`, [workspace]);
      assert.deepEqual(authors.rows, Array(3).fill({actor_user_id:user}));
      const legacyContact = randomUUID();
      await db.query('INSERT INTO app.contacts (id,workspace_id,display_name) VALUES ($1,$2,$3)', [legacyContact,workspace,'Historic investor']);
      await db.query('INSERT INTO app.investor_requirements (workspace_id,contact_id,capital_notes,notes) VALUES ($1,$2,$3,$4)', [workspace,legacyContact,'Around sixty thousand','Ask about their existing portfolio']);
      await service.saveRequirements(identity, {contactId:legacyContact,version:'1',criteria_version:'2',investor_goal:'Discuss income'});
      await service.saveRequirements(identity, {contactId:legacyContact,version:'2',criteria_version:'2',investor_goal:'Discuss income again'});
      const preserved = await service.requirements(identity, legacyContact);
      assert.equal(preserved.capital,'Around sixty thousand');
      assert.equal(preserved.criteria?.capitalGbp,null);
      assert.equal(preserved.notes,'Ask about their existing portfolio');
      await db.query(`UPDATE app.investor_sites SET published=false WHERE workspace_id=$1`, [workspace]);
      await assert.rejects(service.captureInvestorFit(slug, token, offer, undefined, criteria), /Site unavailable/);
    } finally {
      try {
        await db.query(`DELETE FROM app_private.investor_site_submissions WHERE workspace_id=$1`,[workspace]);
        await db.query('DELETE FROM app.user_sessions WHERE selected_workspace_id=$1', [workspace]);
        for (const table of ['investor_sites','investor_requirements','activities','opportunities','contact_points','contacts','pipeline_stages','pipelines','investor_businesses','workspace_memberships']) {
          await db.query(`DELETE FROM app.${table} WHERE workspace_id=$1`, [workspace]);
        }
        await db.query('DELETE FROM app.workspaces WHERE id=$1', [workspace]);
        await db.query('DELETE FROM app.organizations WHERE id=$1', [org]);
        await db.query('DELETE FROM app.users WHERE id=$1', [user]);
      } finally { await db.end(); }
    }
  });
