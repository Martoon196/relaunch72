/**
 * One Lane Mentoring applications into the Martin Howard Property brand CRM, on a disposable PostgreSQL at the
 * production migrations, with the real logins (r72_web, r72_identity_command, r72_crm_command), the real form route and
 * the real CRM runner:
 *
 *  - a new applicant: the confirmation, a new contact with source "MHP Mentoring Application", one enquiry in "New
 *    enquiry", one follow-up task linked to the saved application, the form's details and only the permissions given;
 *  - an applicant already in Leads (matched by normalised email): no second contact, their own enquiry and follow-up,
 *    a ticked box upgrades only an "unknown" email, an earlier opt-out is kept, someone else's phone is never attached;
 *  - duplicate delivery: the form's copy, the owner's catch-up, two at once and another manager all end in one result;
 *  - failure and recovery: the applicant's confirmation is unchanged when the CRM fails, nothing half-written is left,
 *    and the owner's next visit to HQ › Applications brings the saved application in;
 *  - applications before the start time, held-back test records, test addresses and an archived record are left alone.
 * Nothing is sent and no provider is called. All data is synthetic (@example.test).
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { Readable } from 'node:stream';
import type { IncomingMessage, ServerResponse } from 'node:http';
import pg from 'pg';
import { assertDisposableTestDatabase, openTestDatabase, ownerQuery, testDatabaseSkipReason } from './database-helper.js';
import { createInboxCrmRunner } from '../../src/integrations/group-hq-crm/inbox.js';
import { CrmCommandService } from '../../src/crm-pg/commands.js';
import type { CrmTransactionRunner } from '../../src/crm-pg/types.js';
import { requestDatabaseContext } from '../../src/db/rls.js';
import type { PostgresPortalDeps } from '../../src/portal/router.js';
import { handleMhpGrowth } from '../../src/mhp/growth-router.js';
import { PgMhpGrowthService, mhpApplicationConfig, mhpWebinarConfig } from '../../src/mhp/growth-service.js';
import { MHP_MARKETING_WORKSPACE_ID as WS } from '../../src/mhp/marketing-workspace-service.js';
import { readMhpWorkspaceOwner } from '../../src/mhp/book-leads-service.js';
import { MhpApplicationLeadService, applicationLeadKey, applicationTaskDue, MHP_APPLICATION_ACTIVITY, MHP_APPLICATION_SOURCE,
  MHP_APPLICATION_TASK_TITLE } from '../../src/mhp/application-leads-service.js';

const skip = testDatabaseSkipReason();
type Admin = Awaited<ReturnType<typeof openTestDatabase>>;
const ORG = 'ba41b1a4-9752-4dbf-8312-d04a0f03d0b8';
const SITE = 'https://martinhowardproperty.co.uk', APP = 'https://app.martinhowardproperty.co.uk';
/** mhp_is_programme_admin (0116) recognises only the business office address, so the synthetic owner uses it. */
const OWNER_EMAIL = 'office@propertypredator.com';
/** The office user the migrations seed (pending); the seed below activates it. Read once per run. */
let OWNER = '';
/** A workspace admin who may not manage the MHP CRM (mhp_workspace_write_allowed): a misconfigured lead owner. */
const MANAGER = 'a2a40000-0000-4000-8000-000000000002';

async function login(admin: Admin, role: string, max = 6): Promise<pg.Pool> {
  assertDisposableTestDatabase(process.env.TEST_DATABASE_URL ?? '');
  const password = randomUUID() + randomUUID();
  const statement = await admin.query<{ sql: string }>("SELECT format('ALTER ROLE %I PASSWORD %L', $1::text, $2::text) AS sql", [role, password]);
  await admin.query(statement.rows[0]!.sql);
  const url = new URL(process.env.TEST_DATABASE_URL!);
  url.username = role;
  url.password = password;
  return new pg.Pool({ connectionString: url.toString(), max, application_name: 'relaunch72-disposable-mhp-application-crm' });
}

/** The synthetic MHP brand workspace (the real fixed id), its owner, an admin who cannot manage it and the enquiries pipeline. Once. */
async function seed(admin: Admin): Promise<void> {
  const client = await admin.connect();
  try {
    await client.query('BEGIN');
    await client.query('SET LOCAL ROLE r72_owner');
    await client.query("SELECT set_config('app.request_id','mhp-application-crm-seed',true)");
    const existing = (await client.query<{ id: string }>('SELECT id FROM app.users WHERE email=$1', [OWNER_EMAIL])).rows[0];
    OWNER = existing?.id ?? 'a2a40000-0000-4000-8000-000000000001';
    if ((await client.query('SELECT 1 FROM app.workspaces WHERE id=$1', [WS])).rowCount) { await client.query('COMMIT'); return; }
    if (existing) await client.query(`UPDATE app.users SET status='active', email_verified_at=clock_timestamp() WHERE id=$1`, [OWNER]);
    else await client.query(`INSERT INTO app.users(id,email,display_name,status,email_verified_at) VALUES($1,$2,'Synthetic MHP owner','active',clock_timestamp())`, [OWNER, OWNER_EMAIL]);
    await client.query(`INSERT INTO app.users(id,email,display_name,status,email_verified_at) VALUES($1,'mhp-manager@example.test','Synthetic MHP manager','active',clock_timestamp())`, [MANAGER]);
    await client.query('INSERT INTO app_private.investor_programme_admins(user_id) VALUES($1)', [OWNER]);
    await client.query(`INSERT INTO app.organization_memberships(organization_id,user_id,role,status) VALUES($1,$2,'owner','active'),($1,$3,'admin','active')
      ON CONFLICT (organization_id,user_id) DO NOTHING`, [ORG, OWNER, MANAGER]);
    await client.query(`INSERT INTO app.workspaces(id,organization_id,name,slug) VALUES($1,$2,'Martin Howard Property · Marketing','mhp-brand-marketing')`, [WS, ORG]);
    await client.query(`INSERT INTO app.workspace_memberships(workspace_id,organization_id,user_id,role,status) VALUES($1,$2,$3,'owner','active'),($1,$2,$4,'admin','active')`, [WS, ORG, OWNER, MANAGER]);
    await client.query(`WITH p AS (INSERT INTO app.pipelines(workspace_id,name,slug,is_default) VALUES($1,'Enquiries and follow-ups','enquiries',true) RETURNING id)
      INSERT INTO app.pipeline_stages(workspace_id,pipeline_id,name,slug,position,stage_type,is_terminal)
      SELECT $1,p.id,label,slug,position,kind,kind IN('won','lost') FROM p,(VALUES
       ('New enquiry','new',10,'open'),('Contacted','contacted',20,'open'),('Call booked','call-booked',30,'open'),
       ('Completed','completed',70,'won'),('Not proceeding','not-proceeding',80,'lost')) s(label,slug,position,kind)`, [WS]);
    await client.query('COMMIT');
  } catch (error) { await client.query('ROLLBACK').catch(() => undefined); throw error; }
  finally { client.release(); }
}

/** A fresh synthetic UK mobile (Ofcom drama range 07700 900xxx is too small to stay unique across reruns of one database). */
const mobile = (): { typed: string; national: string; international: string } => {
  const digits = String(Math.floor(Math.random() * 1_000_000)).padStart(6, '0');
  return { typed: `07700 ${digits.slice(0, 3)} ${digits.slice(3)}`, national: `07700${digits}`, international: `+447700${digits}` };
};
const form = (email: string, extra: Record<string, string> = {}): Record<string, string> => ({ NAME: 'Synthetic Applicant', EMAIL: email,
  PHONE: mobile().typed, LOCATION: 'Test Town', EXPERIENCE: 'Some reading or courses', DOOR: 'Source', HOURS: '5 to 10',
  OBJECTIVE: 'Complete my first sourcing deal in ninety days', OBSTACLE: 'Direction', SUPPORT: 'Group mentoring', PRICE_UNDERSTOOD: 'yes',
  DISCUSS: 'yes', CONSENT: '1', SOURCE: 'replay', ...extra });
const unique = (label: string): string => `${label}-${randomUUID().slice(0, 8)}@example.test`;

async function world(admin: Admin) {
  await seed(admin);
  const web = await login(admin, 'r72_web'), identityPool = await login(admin, 'r72_identity_command'), crm = await login(admin, 'r72_crm_command', 8);
  const growth = new PgMhpGrowthService(web, identityPool, mhpWebinarConfig({}), mhpApplicationConfig({ MHP_APPLICATION_NOTIFY_TO: 'mhp-notify@example.test' }));
  const base = createInboxCrmRunner(crm);
  let fault: string | null = null;
  /** The real CRM runner, with an optional fault at the first statement whose text contains `fault`. */
  const runner: CrmTransactionRunner = { run: (context, operation) => base.run(context, tx => operation({ query: async (sql, values) => {
    if (fault && sql.includes(fault)) throw Object.assign(new Error(`injected fault at ${fault}`), { code: 'XX161' });
    return tx.query(sql, values);
  } })) };
  const logs: string[] = [];
  const pending: Promise<unknown>[] = [];
  const service = (options: { ownerUserId?: string | null; since?: string; skip?: string[] } = {}) => {
    const leads = new MhpApplicationLeadService({ transactions: runner, ownerUserId: options.ownerUserId === undefined ? OWNER : options.ownerUserId,
      workspaceOwner: who => readMhpWorkspaceOwner(web, who), since: options.since ?? '2026-01-01T00:00:00Z', skip: new Set(options.skip ?? []),
      log: line => logs.push(line), retryDelaysMs: [], schedule: () => undefined });
    // The form never waits for the copy; the test does, to look at the result.
    const project = leads.project.bind(leads);
    leads.project = (...args) => { const run = project(...args); pending.push(run.catch(() => undefined)); return run; };
    return leads;
  };
  const settle = async () => { while (pending.length) await pending.shift(); };
  // A real MHP owner session, so the owner's list (mhp_list_applications) and the HQ page run for real.
  const token = randomUUID().replace(/-/g, '') + 'abcdefghijk';
  await ownerQuery(admin, `INSERT INTO app.user_sessions(token_hash,csrf_secret_hash,user_id,selected_workspace_id,expires_at,product_audience)
    VALUES($1,$2,$3,$4,now()+interval '2 hours','martin_howard_property')`,
  [createHash('sha256').update(token).digest(), createHash('sha256').update(`csrf${token}`).digest(), OWNER, WS]);
  const identity = { sessionToken: token, userId: OWNER, workspaceId: WS, userEmail: OWNER_EMAIL };
  const portal = { kind: 'postgres', secure: true, sessionSecret: 'mhp-application-crm-synthetic-secret-32', abuseHashSecret: 'mhp-application-crm-abuse-secret-32',
    auth: { resolve: async (value: string) => (value === token ? identity : null) },
    requestContext: () => ({ requestId: randomUUID(), sourceHash: Buffer.alloc(32, 7), requestHash: Buffer.alloc(32, 8) }),
    abuse: { admit: async () => ({ allowed: true }), complete: async () => undefined } } as unknown as PostgresPortalDeps;
  /** The real form route and HQ page, through handleMhpGrowth. */
  const request = async (leads: MhpApplicationLeadService | undefined, method: string, path: string, fields: Record<string, string> = {}) => {
    const result = { status: 0, headers: {} as Record<string, string>, body: '' };
    const req = Object.assign(Readable.from([Buffer.from(new URLSearchParams(fields).toString())]), { method, url: path,
      headers: { origin: SITE, 'content-type': 'application/x-www-form-urlencoded', cookie: `__Host-mhp_session=${token}` } }) as unknown as IncomingMessage;
    const res = { writeHead(status: number, headers = {}) { result.status = status; Object.assign(result.headers, headers); }, end(body = '') { result.body = String(body); } } as unknown as ServerResponse;
    await handleMhpGrowth(req, res, new URL(path, APP), { portal, growth, learning: {} as never, unsubscribeSecret: 's'.repeat(48), marketingMode: 'test',
      ...(leads ? { applicationLeads: leads } : {}) });
    return result;
  };
  const apply = async (leads: MhpApplicationLeadService | undefined, fields: Record<string, string>) => {
    const response = await request(leads, 'POST', '/api/mhp/apply', fields);
    await settle();
    return response;
  };
  const applicationOf = async (email: string) => (await admin.query<{ id: string; createdAt: Date }>(`SELECT a.id, a.created_at AS "createdAt"
    FROM app_private.mhp_applications a JOIN app_private.mhp_prospects p ON p.id=a.prospect_id WHERE p.email=$1 ORDER BY a.created_at`, [email])).rows;
  /** Everything in Leads for one email address, read as the migrator (no RLS). */
  const leadsFor = async (email: string) => {
    const contacts = (await admin.query<{ id: string; source: string | null; displayName: string }>(`SELECT DISTINCT c.id, c.source, c.display_name AS "displayName"
      FROM app.contacts c JOIN app.contact_points p ON p.workspace_id=c.workspace_id AND p.contact_id=c.id
      WHERE c.workspace_id=$1 AND p.kind='email' AND p.normalized_value=$2`, [WS, email.toLowerCase()])).rows;
    const ids = contacts.map(c => c.id);
    const q = async <T extends pg.QueryResultRow>(sql: string) => (await admin.query<T>(sql, [WS, ids])).rows;
    return {
      contacts,
      points: await q<{ kind: string; value: string; normalized: string; consent: string; label: string | null; contactId: string }>(`SELECT kind, value,
        normalized_value AS normalized, consent_status AS consent, label, contact_id AS "contactId" FROM app.contact_points
        WHERE workspace_id=$1 AND contact_id=ANY($2::uuid[]) AND deleted_at IS NULL ORDER BY kind, created_at`),
      opportunities: await q<{ id: string; name: string; stage: string; owner: string }>(`SELECT o.id, o.name, s.slug::text AS stage, o.owner_user_id AS owner
        FROM app.opportunities o JOIN app.pipeline_stages s ON s.id=o.stage_id WHERE o.workspace_id=$1 AND o.contact_id=ANY($2::uuid[]) ORDER BY o.created_at`),
      tasks: await q<{ id: string; title: string; description: string; assignee: string; dueAt: Date; opportunityId: string }>(`SELECT id, title, description,
        assignee_user_id AS assignee, due_at AS "dueAt", opportunity_id AS "opportunityId" FROM app.tasks WHERE workspace_id=$1 AND contact_id=ANY($2::uuid[]) ORDER BY created_at`),
      activities: await q<{ type: string; metadata: Record<string, unknown>; opportunityId: string | null; taskId: string | null; body: string | null }>(`SELECT activity_type AS type,
        metadata, opportunity_id AS "opportunityId", task_id AS "taskId", body FROM app.activities WHERE workspace_id=$1 AND contact_id=ANY($2::uuid[]) ORDER BY occurred_at, id`),
    };
  };
  const receipts = async (applicationId: string) => (await admin.query<{ actor: string; status: string }>(`SELECT actor_user_id AS actor, status FROM app.command_receipts
    WHERE workspace_id=$1 AND command_name='crm.createLead' AND idempotency_key=$2`, [WS, applicationLeadKey(applicationId)])).rows;
  const sends = async (email: string) => Number((await admin.query<{ n: string }>(`SELECT count(*) AS n FROM app_private.mhp_marketing_sends s
    JOIN app_private.mhp_prospects p ON p.id=s.prospect_id WHERE p.email=$1`, [email])).rows[0]!.n);
  const commands = new CrmCommandService({ transactionRunner: base });
  const ownerContext = () => requestDatabaseContext({ workspaceId: WS, userId: OWNER, requestId: `owner-${randomUUID()}` });
  const close = async () => { await Promise.all([web.end(), identityPool.end(), crm.end()]); };
  return { growth, service, settle, request, apply, applicationOf, leadsFor, receipts, sends, commands, ownerContext, identity, logs, close,
    setFault: (value: string | null) => { fault = value; } };
}

async function stage(admin: Admin) {
  return (await admin.query<{ pipelineId: string; stageId: string }>(`SELECT p.id AS "pipelineId", s.id AS "stageId" FROM app.pipelines p
    JOIN app.pipeline_stages s ON s.pipeline_id=p.id WHERE p.workspace_id=$1 AND s.slug='contacted'`, [WS])).rows[0]!;
}

test('a new applicant: the confirmation, a new contact, one enquiry and one follow-up linked to the saved application, and only the permissions given', { skip, timeout: 120_000 }, async () => {
  const admin = await openTestDatabase();
  let opened: Awaited<ReturnType<typeof world>> | undefined;
  try {
    const w = opened = await world(admin);
    const email = unique('new-applicant');
    const typed = email.replace('new-applicant', 'New-Applicant');
    const leads = w.service();
    const number = mobile();
    const response = await w.apply(leads, form(typed, { PHONE: number.typed }));
    assert.equal(response.status, 303);
    assert.equal(response.headers.location, `${SITE}/webinar/application-received/`, 'the applicant sees the usual confirmation');
    const [saved] = await w.applicationOf(email);
    assert.ok(saved, 'the application was saved first');
    assert.equal(await w.sends(email), 2, 'the usual applicant and owner notices were queued by the form, nothing more');

    const crm = await w.leadsFor(email);
    assert.equal(crm.contacts.length, 1);
    assert.equal(crm.contacts[0]!.source, MHP_APPLICATION_SOURCE);
    assert.equal(crm.contacts[0]!.displayName, 'Synthetic Applicant');
    const emailPoint = crm.points.find(p => p.kind === 'email')!;
    assert.equal(emailPoint.normalized, email, 'matched and stored by the normalised email');
    assert.equal(emailPoint.consent, 'unknown', 'no marketing tick: left unknown, never opted out (replies about the application stay possible)');
    const phone = crm.points.find(p => p.kind === 'phone')!;
    assert.deepEqual([phone.value, phone.normalized, phone.consent, phone.label], [number.typed, number.national, 'unknown', 'Phone (unverified)']);
    assert.equal(crm.opportunities.length, 1);
    assert.deepEqual([crm.opportunities[0]!.name, crm.opportunities[0]!.stage, crm.opportunities[0]!.owner], ['MHP Mentoring Application · Synthetic Applicant', 'new', OWNER]);
    assert.equal(crm.tasks.length, 1, 'one staff follow-up');
    const task = crm.tasks[0]!;
    assert.equal(task.title, MHP_APPLICATION_TASK_TITLE);
    assert.equal(task.assignee, OWNER);
    assert.equal(task.opportunityId, crm.opportunities[0]!.id);
    assert.equal(task.dueAt.toISOString(), applicationTaskDue(saved.createdAt.toISOString()));
    assert.match(task.description, new RegExp(`Application ID: ${saved.id}`));
    assert.match(task.description, new RegExp(`/hq/applications#app-${saved.id}`));
    for (const detail of [`Phone: ${number.typed}`, 'Town or area: Test Town', 'Door: Source', 'Experience: Some reading or courses', 'Hours a week: 5 to 10',
      '90-day objective: Complete my first sourcing deal in ninety days', 'Biggest obstacle: Direction', 'Support wanted: Group mentoring',
      'Happy to discuss the application: Yes', 'Marketing emails: not given', '(replay)']) assert.ok(task.description.includes(detail), detail);
    const evidence = crm.activities.filter(a => a.type === MHP_APPLICATION_ACTIVITY);
    assert.equal(evidence.length, 1);
    assert.equal(evidence[0]!.metadata.applicationId, saved.id);
    assert.equal(evidence[0]!.metadata.source, MHP_APPLICATION_SOURCE);
    assert.equal(evidence[0]!.metadata.marketingEmails, false);
    assert.equal(evidence[0]!.opportunityId, crm.opportunities[0]!.id);
    assert.equal(evidence[0]!.taskId, task.id);
    assert.ok(crm.activities.some(a => a.type === 'crm.lead.created' && a.body === `Source: ${MHP_APPLICATION_SOURCE}`), 'the enquiry records its source');
    assert.deepEqual((await w.receipts(saved.id)).map(r => r.status), ['succeeded']);

    // Ticked: marketing emails "opted in" on the new contact, and nothing else is granted.
    const ticked = unique('ticked');
    assert.equal((await w.apply(leads, form(ticked, { OPT_IN: '1', DISCUSS: 'no', PHONE: '' }))).status, 303);
    const tickedCrm = await w.leadsFor(ticked);
    assert.deepEqual(tickedCrm.points.map(p => [p.kind, p.consent]), [['email', 'opted_in']], 'no phone given, no phone point');
    assert.ok(tickedCrm.tasks[0]!.description.includes('Marketing emails: yes'));
    assert.ok(tickedCrm.tasks[0]!.description.includes('Happy to discuss the application: No'));
    assert.ok(tickedCrm.tasks[0]!.description.includes('Phone: none given.'));
    assert.deepEqual(w.logs, [], 'nothing went wrong, nothing logged');
  } finally { await opened?.close(); await admin.end(); }
});

test('an applicant already in Leads keeps one record: their own enquiry and follow-up, an unknown email upgraded only when ticked, an opt-out and another person\'s phone left alone', { skip, timeout: 120_000 }, async () => {
  const admin = await openTestDatabase();
  let opened: Awaited<ReturnType<typeof world>> | undefined;
  try {
    const w = opened = await world(admin);
    const { pipelineId, stageId } = await stage(admin);
    const email = unique('existing');
    const someoneElse = unique('phone-holder');
    const number = mobile();
    // Already in Leads from another source, with an earlier enquiry; another record already holds the mobile they will type.
    const earlier = await w.commands.createLead(w.ownerContext(), { commandKey: `seed.${randomUUID()}`, displayName: 'Existing Person', source: 'Website enquiry',
      contactPoints: [{ kind: 'email', value: email.toUpperCase(), consentStatus: 'unknown' }], pipelineId, stageId, opportunityName: 'Earlier enquiry' });
    const holder = await w.commands.createLead(w.ownerContext(), { commandKey: `seed.${randomUUID()}`, displayName: 'Phone Holder',
      contactPoints: [{ kind: 'email', value: someoneElse }, { kind: 'phone', value: number.international }], pipelineId, stageId });

    assert.equal((await w.apply(w.service(), form(email, { OPT_IN: '1', PHONE: number.typed }))).status, 303);
    const [saved] = await w.applicationOf(email);
    const crm = await w.leadsFor(email);
    assert.deepEqual(crm.contacts.map(c => [c.id, c.source, c.displayName]), [[earlier.contactId, 'Website enquiry', 'Existing Person']],
      'matched by normalised email: no second contact, the record\'s own name and source kept');
    assert.deepEqual(crm.opportunities.map(o => [o.name, o.stage]), [['Earlier enquiry', 'contacted'], ['MHP Mentoring Application · Synthetic Applicant', 'new']],
      'a new enquiry for the application; the earlier one is untouched');
    assert.equal(crm.tasks.length, 1);
    assert.match(crm.tasks[0]!.description, new RegExp(saved!.id));
    assert.deepEqual(crm.points.map(p => [p.kind, p.consent]), [['email', 'opted_in']], 'ticked: unknown became opted in; the mobile belongs to someone else and was not attached');
    const evidence = crm.activities.find(a => a.type === MHP_APPLICATION_ACTIVITY)!;
    assert.equal(evidence.metadata.createdContact, false);
    assert.equal(evidence.metadata.phone, 'other_contact');
    assert.match(evidence.body!, /already belongs to another record/);
    const holderPoints = (await w.leadsFor(someoneElse)).points;
    assert.deepEqual(holderPoints.map(p => [p.kind, p.contactId]), [['email', holder.contactId], ['phone', holder.contactId]], 'the other record is unchanged');

    // An earlier opt-out recorded in Leads always wins over a later tick; a second application is its own enquiry and follow-up.
    await ownerQuery(admin, `UPDATE app.contact_points SET consent_status='opted_out', row_version=row_version+1 WHERE workspace_id=$1 AND contact_id=$2 AND kind='email'`,
      [WS, earlier.contactId]);
    assert.equal((await w.apply(w.service(), form(email, { OPT_IN: '1', PHONE: '' }))).status, 303);
    const again = await w.leadsFor(email);
    assert.equal(again.contacts.length, 1);
    assert.equal(again.tasks.length, 2, 'each application has its own follow-up');
    assert.equal(again.points.find(p => p.kind === 'email')!.consent, 'opted_out');
    assert.equal(again.activities.filter(a => a.type === MHP_APPLICATION_ACTIVITY).at(-1)!.metadata.emailPermission, 'kept');

    // Not ticked on an existing unknown email: nothing is granted.
    const quiet = unique('existing-quiet');
    const quietLead = await w.commands.createLead(w.ownerContext(), { commandKey: `seed.${randomUUID()}`, displayName: 'Quiet Person',
      contactPoints: [{ kind: 'email', value: quiet }], pipelineId, stageId });
    assert.equal((await w.apply(w.service(), form(quiet))).status, 303);
    const quietCrm = await w.leadsFor(quiet);
    assert.deepEqual(quietCrm.contacts.map(c => c.id), [quietLead.contactId]);
    assert.deepEqual(quietCrm.points.map(p => [p.kind, p.consent, p.label]), [['email', 'unknown', null], ['phone', 'unknown', 'Phone (unverified)']]);
  } finally { await opened?.close(); await admin.end(); }
});

test('duplicate delivery: the form\'s copy, the owner\'s catch-up and two at once all end in one enquiry and one follow-up', { skip, timeout: 120_000 }, async () => {
  const admin = await openTestDatabase();
  let opened: Awaited<ReturnType<typeof world>> | undefined;
  try {
    const w = opened = await world(admin);
    const email = unique('duplicate');
    const leads = w.service();
    assert.equal((await w.apply(leads, form(email))).status, 303);
    const [saved] = await w.applicationOf(email);
    const listed = (await w.growth.listApplications(w.identity.sessionToken)).find(a => a.id === saved!.id)!;
    assert.ok(listed);
    const { applicationCandidateFromRecord } = await import('../../src/mhp/application-leads-service.js');
    const { applicationCandidateFromForm } = await import('../../src/mhp/application-leads-service.js');
    const { parseMhpApplication } = await import('../../src/mhp/growth-service.js');
    const parsed = parseMhpApplication(new URLSearchParams(form(email)));
    assert.notEqual(parsed, 'honeypot');
    const results = await Promise.all([
      // The form's own copy delivered again (a retry after a timeout), the saved application twice, and the owner's visit.
      leads.project(OWNER, applicationCandidateFromForm(parsed as Exclude<typeof parsed, 'honeypot'>, { applicationId: saved!.id, prospectId: randomUUID() }, Date.now())),
      leads.project(OWNER, applicationCandidateFromRecord(listed)),
      w.service().project(OWNER, applicationCandidateFromRecord(listed)),
      leads.catchUp(w.identity, [listed]),
    ]);
    for (const result of results.slice(0, 3)) assert.equal((result as { outcome: string }).outcome, 'present');
    assert.deepEqual(results[3], { processed: 0, failed: 0 }, 'the catch-up finds nothing waiting');
    // Even with its receipt gone (another actor would have none), the timeline entry alone proves it is in Leads.
    await ownerQuery(admin, `DELETE FROM app.command_receipts WHERE workspace_id=$1 AND idempotency_key=$2`, [WS, applicationLeadKey(saved!.id)]);
    assert.equal((await leads.project(OWNER, applicationCandidateFromRecord(listed))).outcome, 'present');
    const crm = await w.leadsFor(email);
    assert.equal(crm.contacts.length, 1);
    assert.equal(crm.opportunities.length, 1);
    assert.equal(crm.tasks.length, 1);
    assert.equal(crm.activities.filter(a => a.type === MHP_APPLICATION_ACTIVITY).length, 1);


    // Two first deliveries of one application at the same moment (no copy yet): exactly one wins, the other replays.
    const racing = unique('racing');
    assert.equal((await w.request(undefined, 'POST', '/api/mhp/apply', form(racing))).status, 303, 'saved with the handoff off');
    const [raced] = await w.applicationOf(racing);
    const record = (await w.growth.listApplications(w.identity.sessionToken)).find(a => a.id === raced!.id)!;
    const both = await Promise.all([leads.project(OWNER, applicationCandidateFromRecord(record)), leads.project(OWNER, applicationCandidateFromRecord(record))]);
    assert.deepEqual(both.map(r => r.outcome).sort(), ['created', 'present']);
    const racedCrm = await w.leadsFor(racing);
    assert.deepEqual([racedCrm.contacts.length, racedCrm.opportunities.length, racedCrm.tasks.length], [1, 1, 1]);
  } finally { await opened?.close(); await admin.end(); }
});

test('a CRM failure never changes the applicant\'s confirmation or leaves half a lead, and the saved application is brought in at the owner\'s next visit', { skip, timeout: 120_000 }, async () => {
  const admin = await openTestDatabase();
  let opened: Awaited<ReturnType<typeof world>> | undefined;
  try {
    const w = opened = await world(admin);
    const leads = w.service();
    const failures: string[] = [];
    for (const fault of ['mhp.application-lead-classify', 'crm.insert-task', 'crm.insert-activity', 'crm.find-contact-point']) {
      const email = unique('fails');
      failures.push(email);
      w.setFault(fault);
      const response = await w.apply(leads, form(email, { OPT_IN: fault === 'crm.find-contact-point' ? '1' : '' }));
      assert.equal(response.status, 303, `${fault}: same answer`);
      assert.equal(response.headers.location, `${SITE}/webinar/application-received/`);
      assert.equal((await w.applicationOf(email)).length, 1, `${fault}: the application is saved`);
      const crm = await w.leadsFor(email);
      assert.equal(crm.contacts.length, 0, `${fault}: nothing half-written`);
    }
    // A form route whose handoff throws synchronously still confirms (the router guards it).
    const throwing = { afterApply: () => { throw new Error('boom'); }, statuses: leads.statuses.bind(leads), catchUp: leads.catchUp.bind(leads) } as unknown as MhpApplicationLeadService;
    const sync = unique('sync-throw');
    assert.equal((await w.apply(throwing, form(sync))).status, 303);
    failures.push(sync);
    assert.ok(w.logs.length >= 4);
    for (const line of w.logs) for (const email of failures) assert.ok(!line.includes(email) && !line.includes('Synthetic Applicant'), 'logs carry no personal data');
    w.setFault(null);

    // The owner opens HQ › Applications: the waiting applications are brought in, and the page says so.
    const page = await w.request(leads, 'GET', '/hq/applications');
    assert.equal(page.status, 200);
    for (const email of failures) {
      const crm = await w.leadsFor(email);
      assert.deepEqual([crm.contacts.length, crm.opportunities.length, crm.tasks.length], [1, 1, 1], `${email} recovered from the saved application`);
      const [saved] = await w.applicationOf(email);
      const row = page.body.slice(page.body.indexOf(`id="app-${saved!.id}"`)).split('</tr>')[0]!;
      assert.match(row, /Yes, open lead<\/a> · New enquiry/, 'the page shows it in Leads');
    }
    const recovered = (await w.leadsFor(failures[3]!)).points.find(p => p.kind === 'email')!;
    assert.equal(recovered.consent, 'opted_in', 'the tick saved on the application is carried across on recovery');
    const visitAgain = await w.request(leads, 'GET', '/hq/applications');
    assert.equal(visitAgain.status, 200);
    for (const email of failures) assert.equal((await w.leadsFor(email)).tasks.length, 1, 'a second visit adds nothing');

    // No lead owner configured: the form still confirms, and the owner's visit uses the workspace's one active owner.
    const unowned = w.service({ ownerUserId: null });
    const later = unique('unowned');
    assert.equal((await w.apply(unowned, form(later))).status, 303);
    assert.equal((await w.leadsFor(later)).contacts.length, 0);
    assert.equal((await w.request(unowned, 'GET', '/hq/applications')).status, 200);
    assert.deepEqual((await w.leadsFor(later)).tasks.map(t => t.assignee), [OWNER]);

    // A configured lead owner who cannot manage the workspace: refused, the form still confirms, the owner's visit recovers it.
    const refused = w.service({ ownerUserId: MANAGER });
    const blocked = unique('refused-owner');
    assert.equal((await w.apply(refused, form(blocked))).status, 303);
    assert.equal((await w.leadsFor(blocked)).contacts.length, 0);
    assert.ok(w.logs.some(line => line.includes('cannot manage the MHP marketing workspace')));
    assert.equal((await w.request(refused, 'GET', '/hq/applications')).status, 200);
    assert.deepEqual((await w.leadsFor(blocked)).tasks.map(t => t.assignee), [OWNER], 'brought in as the workspace owner');
  } finally { await opened?.close(); await admin.end(); }
});

test('applications before the start time, held-back test records, test addresses and archived records are left alone and shown to the owner', { skip, timeout: 120_000 }, async () => {
  const admin = await openTestDatabase();
  let opened: Awaited<ReturnType<typeof world>> | undefined;
  try {
    const w = opened = await world(admin);
    const { pipelineId, stageId } = await stage(admin);
    const before = unique('before-start');
    assert.equal((await w.apply(w.service({ since: '2099-01-01T00:00:00Z' }), form(before))).status, 303);
    assert.equal((await w.leadsFor(before)).contacts.length, 0, 'received before the start: not copied by the form');
    const held = unique('held-back');
    assert.equal((await w.request(undefined, 'POST', '/api/mhp/apply', form(held))).status, 303);
    const [heldApp] = await w.applicationOf(held);
    const invalid = `test-${randomUUID().slice(0, 8)}@example.invalid`;
    assert.equal((await w.apply(w.service(), form(invalid))).status, 303);
    const archived = unique('archived');
    const lead = await w.commands.createLead(w.ownerContext(), { commandKey: `seed.${randomUUID()}`, displayName: 'Archived Person',
      contactPoints: [{ kind: 'email', value: archived }], pipelineId, stageId });
    await ownerQuery(admin, `UPDATE app.contacts SET lifecycle_status='archived', row_version=row_version+1 WHERE workspace_id=$1 AND id=$2`, [WS, lead.contactId]);
    assert.equal((await w.apply(w.service(), form(archived))).status, 303);
    assert.equal((await w.leadsFor(archived)).opportunities.length, 1, 'no new enquiry on an archived record');
    assert.ok(w.logs.some(line => line.includes('(archived_contact)')));

    // The owner's page: the start time and the hold-back list are honoured on recovery too.
    const service = w.service({ since: new Date(Date.now() - 60 * 60_000).toISOString(), skip: [heldApp!.id] });
    const [beforeApp] = await w.applicationOf(before);
    await admin.query(`UPDATE app_private.mhp_applications SET created_at=created_at-interval '1 day' WHERE id=$1`, [beforeApp!.id]);
    const page = await w.request(service, 'GET', '/hq/applications');
    assert.equal(page.status, 200);
    assert.equal((await w.leadsFor(before)).contacts.length, 0);
    assert.equal((await w.leadsFor(held)).contacts.length, 0);
    assert.equal((await w.leadsFor(invalid)).contacts.length, 0);
    assert.match(page.body, /Received before Leads were connected/);
    assert.match(page.body, /Held back \(test record\)/);
    assert.match(page.body, /Needs you: a test address/);
    assert.match(page.body, /Needs you: the person&#39;s record in Leads is archived|Needs you: the person's record in Leads is archived/);
  } finally { await opened?.close(); await admin.end(); }
});
