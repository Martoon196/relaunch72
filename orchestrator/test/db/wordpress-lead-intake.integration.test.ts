import assert from 'node:assert/strict';
import { createHmac, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import test from 'node:test';
import { Client, type Pool } from 'pg';
import { createPgCrmTransactionRunner } from '../../src/crm-pg/repository.js';
import { createWordPressLeadIntake, loadWordPressLeadConfig, WORDPRESS_LEAD_INTAKE_PATH } from '../../src/integrations/wordpress-leads/intake.js';
import { createApp, type AppDeps } from '../../src/server/app.js';
import { assertDisposableTestDatabase, testDatabaseSkipReason } from './database-helper.js';

test('WordPress forms bind to the configured site and keep separate follow-ups on retry', { skip: testDatabaseSkipReason() }, async () => {
  const url = process.env.TEST_DATABASE_URL!;
  assertDisposableTestDatabase(url);
  const seed = new Client({ connectionString: url });
  await seed.connect();
  const organizationId = randomUUID(), workspaceId = randomUUID(), ownerUserId = randomUUID(), actorUserId = randomUUID();
  const pipelineId = randomUUID(), stageId = randomUUID(), siteId = randomUUID(), formId = 'test-mentoring';
  const capitalFormId = 'test-capital-partner';
  const secret = 'local-wordpress-intake-key-' + 'a'.repeat(24);
  const env = { R72_PIUK_WP_LEAD_SECRET: secret, R72_PIUK_WP_LEAD_ACTOR_USER_ID: actorUserId, R72_PIUK_WP_LEAD_SITE_ID: siteId, R72_PIUK_WP_LEAD_FORM_ID: formId };
  const inbox = { secret: 'group-hq-test-key-' + 'b'.repeat(24), scopes: {
    piuk: { label: 'Prop Invest UK', organizationId, workspaceId, ownerUserId, pipelineId, stageId, actorEmails: ['owner@example.test'] },
  } };
  assert.equal(loadWordPressLeadConfig({}, inbox), undefined);
  assert.equal(loadWordPressLeadConfig(env, inbox)?.capitalFormId, undefined);
  assert.equal(loadWordPressLeadConfig({ ...env, R72_PIUK_WP_CAPITAL_FORM_ID: formId }, inbox)?.capitalFormId, undefined);
  assert.throws(() => loadWordPressLeadConfig({ ...env, R72_PIUK_WP_LEAD_SECRET: inbox.secret }, inbox));
  assert.throws(() => loadWordPressLeadConfig({ ...env, R72_KPUK_BRIEF_INTAKE_SECRET: secret }, inbox));
  assert.throws(() => loadWordPressLeadConfig({ ...env, R72_PIUK_WP_LEAD_ACTOR_USER_ID: ownerUserId }, inbox));
  const commandPool = { async connect() {
    const client = new Client({ connectionString: url });
    await client.connect();
    await client.query('SET ROLE r72_crm_command');
    return { query: client.query.bind(client), release() { void client.end(); } };
  } } as unknown as Pick<Pool, 'connect'>;
  const config = loadWordPressLeadConfig({ ...env, R72_PIUK_WP_CAPITAL_FORM_ID: capitalFormId }, inbox)!;
  const wordPressLeadIntake = createWordPressLeadIntake(config, createPgCrmTransactionRunner(commandPool));
  const server = createServer(createApp({ wordPressLeadIntake, cfg: { dataDir: '/tmp/unused' } as AppDeps['cfg'],
    stripe: {} as AppDeps['stripe'], orders: {} as AppDeps['orders'], now: () => new Date().toISOString(), kickPipeline: () => 'unused' }));
  try {
    await seed.query('SET ROLE r72_owner');
    await seed.query("INSERT INTO app.organizations(id,name,slug,kind) VALUES($1,'Prop Invest test',$2,'direct_customer')", [organizationId, `piuk-${organizationId}`]);
    await seed.query("INSERT INTO app.workspaces(id,organization_id,name,slug) VALUES($1,$2,'Prop Invest UK','piuk')", [workspaceId, organizationId]);
    await seed.query("INSERT INTO app.users(id,email,status) VALUES($1,$2,'active'),($3,$4,'active')",
      [ownerUserId, `owner-${ownerUserId}@example.test`, actorUserId, `actor-${actorUserId}@example.test`]);
    await seed.query("INSERT INTO app.workspace_memberships(workspace_id,organization_id,user_id,role,status) VALUES($1,$2,$3,'owner','active'),($1,$2,$4,'sales','active')",
      [workspaceId, organizationId, ownerUserId, actorUserId]);
    await seed.query("INSERT INTO app.pipelines(id,workspace_id,name,slug,is_default) VALUES($1,$2,'Sales','sales',true)", [pipelineId, workspaceId]);
    await seed.query("INSERT INTO app.pipeline_stages(id,workspace_id,pipeline_id,name,slug,position,stage_type) VALUES($1,$2,$3,'New lead','new',1,'open')",
      [stageId, workspaceId, pipelineId]);
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const endpoint = `http://127.0.0.1:${(server.address() as AddressInfo).port}${WORDPRESS_LEAD_INTAKE_PATH}`;
    const event = (name: string, phone: string) => ({ eventId: randomUUID(), type: 'wordpress.lead.submitted', siteId, formId,
      occurredAt: new Date().toISOString(), lead: { name, phone, email: `${name}-${siteId}@example.test` } });
    const post = (payload: ReturnType<typeof event>, signedWith = secret) => {
      const body = JSON.stringify(payload);
      const stamp = String(Math.floor(Date.now() / 1000));
      const signature = createHmac('sha256', signedWith).update(`${stamp}\nPOST\n${WORDPRESS_LEAD_INTAKE_PATH}\n${body}`).digest('hex');
      return fetch(endpoint, { method: 'POST', body, headers: { 'X-R72-Lead-Timestamp': stamp, 'X-R72-Lead-Signature': signature } });
    };
    const first = event('Local', '07700 900123');
    assert.equal((await post(first, inbox.secret)).status, 401);
    assert.equal((await post({ ...first, siteId: randomUUID() })).status, 403);
    assert.equal((await post({ ...first, formId: 'wrong-form' })).status, 403);
    const fixtures = [first, first, event('Pasted', '+44 (0)7700 900124'), event('International', '0044‑7700‑900125'), event('NeedsReview', 'ask me by email')];
    for (const fixture of fixtures) {
      const response = await post(fixture);
      assert.equal(response.status, 200);
      assert.deepEqual(await response.json(), { eventId: fixture.eventId, status: 'accepted' });
    }
    assert.equal((await post({ ...first, lead: { ...first.lead, name: 'Changed' } })).status, 409);
    const points = await seed.query("SELECT normalized_value, consent_status FROM app.contact_points WHERE workspace_id=$1 AND kind='phone' ORDER BY normalized_value", [workspaceId]);
    assert.deepEqual(points.rows, ['+447700900123', '+447700900124', '+447700900125'].map(normalized_value => ({ normalized_value, consent_status: 'unknown' })));
    const leads = await seed.query(`SELECT c.display_name, c.source, a.actor_user_id, t.description, t.assignee_user_id, o.stage_id
      FROM app.contacts c JOIN app.opportunities o ON o.contact_id=c.id JOIN app.tasks t ON t.opportunity_id=o.id
      JOIN app.activities a ON a.opportunity_id=o.id AND a.activity_type='crm.lead.created' WHERE c.workspace_id=$1`, [workspaceId]);
    assert.equal(leads.rowCount, 4);
    assert.ok(leads.rows.every(row => row.source === 'piuk:thrive_mentoring' && row.actor_user_id === actorUserId
      && row.assignee_user_id === ownerUserId && row.stage_id === stageId));
    assert.match(leads.rows.find(row => row.display_name === 'NeedsReview')?.description, /Check the number from the form: ask me by email/);

    const capital = { ...event('Capital', ''), formId: capitalFormId };
    assert.equal((await post({ ...capital, siteId: randomUUID() })).status, 403);
    for (const fixture of [capital, capital]) {
      const response = await post(fixture);
      assert.equal(response.status, 200);
      assert.deepEqual(await response.json(), { eventId: fixture.eventId, status: 'accepted' });
    }
    const otherEnquiry = { ...first, eventId: randomUUID(), formId: capitalFormId };
    assert.equal((await post(otherEnquiry)).status, 200);
    const capitalTasks = await seed.query(`SELECT c.display_name, c.source, t.title, o.name FROM app.contacts c
      JOIN app.opportunities o ON o.contact_id=c.id JOIN app.tasks t ON t.opportunity_id=o.id
      WHERE c.workspace_id=$1 AND t.title='Follow up Prop Invest UK capital-partner registration'
      ORDER BY c.display_name`, [workspaceId]);
    assert.deepEqual(capitalTasks.rows, [
      { display_name: 'Capital', source: 'piuk:thrive_capital_partner', title: 'Follow up Prop Invest UK capital-partner registration',
        name: 'Capital-partner registration · Capital' },
      { display_name: 'Local', source: 'piuk:thrive_mentoring', title: 'Follow up Prop Invest UK capital-partner registration',
        name: 'Capital-partner registration · Local' },
    ]);
  } finally {
    if (server.listening) await new Promise<void>(resolve => server.close(() => resolve()));
    try {
      for (const table of ['activities', 'opportunity_stage_history', 'tasks', 'opportunities', 'contact_points', 'contacts', 'command_receipts', 'outbox_events', 'pipeline_stages', 'pipelines', 'workspace_memberships']) {
        await seed.query(`DELETE FROM app.${table} WHERE workspace_id=$1`, [workspaceId]);
      }
      await seed.query('DELETE FROM app.workspaces WHERE id=$1', [workspaceId]);
      await seed.query('DELETE FROM app.organizations WHERE id=$1', [organizationId]);
      await seed.query('DELETE FROM app.users WHERE id=ANY($1::uuid[])', [[ownerUserId, actorUserId]]);
    } finally { await seed.end(); }
  }
});
