// KPUK deal-portal unsubscribes and pauses into Growth HQ (0161, src/integrations/kpuk-preferences/intake.ts), on a
// disposable database with synthetic .test addresses. Two tests:
//  1. the receiver's rules over real HTTP and the real roles: signature, idempotency, per-investor order, a pause never
//     lowering an unsubscribe, unknown addresses never creating a lead, and a marketing unsubscribe leaving staff
//     one-to-one email (send and reply) and transactional eligibility exactly as they were;
//  2. a rehearsal of the ACTUAL portal sender (kpuk-deal-portal src/r72-preference-sync.js: restrictInvestor and
//     processR72PreferenceOutbox, on the portal's own scratch database) against this receiver. It runs only when
//     KPUK_PORTAL_DIR (a checkout of the portal branch) and KPUK_PORTAL_TEST_DATABASE_URL (a disposable portal database
//     whose name contains a standalone "test" segment) are set; otherwise it is skipped.
import assert from 'node:assert/strict';
import { createHash, createHmac, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';
import { Client, type Pool } from 'pg';
import { evaluateEndpointInTransaction } from '../../src/consent-pg/eligibility.js';
import { createPgCrmTransactionRunner } from '../../src/crm-pg/repository.js';
import type { SqlExecutor } from '../../src/crm-pg/types.js';
import { requestDatabaseContext } from '../../src/db/rls.js';
import type { InboxCrmConfig } from '../../src/integrations/group-hq-crm/inbox.js';
import { createKpukBriefIntake, loadKpukBriefIntakeConfig, KPUK_BRIEF_INTAKE_PATH } from '../../src/integrations/kpuk-brief/intake.js';
import { createKpukPreferenceIntake, loadKpukPreferenceIntakeConfig, KPUK_PREFERENCE_MAX_BYTES,
  KPUK_PREFERENCE_PATH } from '../../src/integrations/kpuk-preferences/intake.js';
import { createApp, type AppDeps } from '../../src/server/app.js';
import { assertDisposableTestDatabase, testDatabaseSkipReason } from './database-helper.js';

const PORTAL_DIR = process.env.KPUK_PORTAL_DIR?.trim();
const PORTAL_DB = process.env.KPUK_PORTAL_TEST_DATABASE_URL?.trim();

function rolePool(url: string, role: 'r72_web' | 'r72_crm_command') {
  return { async connect() {
    const client = new Client({ connectionString: url });
    await client.connect();
    await client.query(`SET ROLE ${role}`);
    return { query: client.query.bind(client), release() { void client.end(); } };
  } } as unknown as Pick<Pool, 'connect'>;
}

/** One Key Properties workspace (plus a second brand), its owner, the integration user and a test sender, served over HTTP. */
async function world(url: string) {
  const seed = new Client({ connectionString: url });
  await seed.connect();
  await seed.query('SET ROLE r72_owner');
  const organizationId = randomUUID(), workspaceId = randomUUID(), otherWorkspaceId = randomUUID();
  const ownerUserId = randomUUID(), actorUserId = randomUUID(), pipelineId = randomUUID(), stageId = randomUUID(), senderId = randomUUID();
  const ownerEmail = `kp-owner-${ownerUserId}@example.test`;
  const briefSecret = 'scratch-kpuk-brief-only-' + 'b'.repeat(24);
  const secret = 'scratch-kpuk-preference-only-' + 'p'.repeat(24);
  const inbox: InboxCrmConfig = { secret: 'scratch-inbox-only-' + 'x'.repeat(24), scopes: {
    kp: { label: 'Key Properties UK', organizationId, workspaceId, ownerUserId, pipelineId, stageId, actorEmails: [ownerEmail] },
  } };
  const env = { R72_KPUK_BRIEF_INTAKE_SECRET: briefSecret, R72_KPUK_BRIEF_INTAKE_ACTOR_USER_ID: actorUserId,
    R72_KPUK_PREFERENCE_SECRET: secret, R72_KPUK_PREFERENCE_ACTOR_USER_ID: actorUserId };
  await seed.query("INSERT INTO app.organizations(id,name,slug,kind) VALUES($1,'KPUK preference test',$2,'direct_customer')", [organizationId, `kpuk-pref-${organizationId}`]);
  await seed.query("INSERT INTO app.workspaces(id,organization_id,name,slug) VALUES($1,$3,'KPUK','kpuk'),($2,$3,'Other brand','other')",
    [workspaceId, otherWorkspaceId, organizationId]);
  await seed.query("INSERT INTO app.users(id,email,display_name,status) VALUES($1,$2,'Test Owner','active'),($3,$4,'KPUK Integration','active')",
    [ownerUserId, ownerEmail, actorUserId, `kp-actor-${actorUserId}@example.test`]);
  await seed.query("INSERT INTO app.organization_memberships(organization_id,user_id,role,status) VALUES($1,$2,'owner','active')", [organizationId, ownerUserId]);
  await seed.query("INSERT INTO app.workspace_memberships(workspace_id,organization_id,user_id,role,status) VALUES($1,$2,$3,'owner','active'),($1,$2,$4,'sales','active')",
    [workspaceId, organizationId, ownerUserId, actorUserId]);
  await seed.query("INSERT INTO app.pipelines(id,workspace_id,name,slug,is_default) VALUES($1,$2,'Enquiries','enquiries',true)", [pipelineId, workspaceId]);
  await seed.query("INSERT INTO app.pipeline_stages(id,workspace_id,pipeline_id,name,slug,position,stage_type) VALUES($1,$2,$3,'New enquiry','new',1,'open')",
    [stageId, workspaceId, pipelineId]);
  await seed.query(`INSERT INTO app_private.ghq_crm_senders(id,workspace_id,channel,label,address,transport,status,created_by_user_id,updated_by_user_id)
    VALUES($1,$2,'email','KP desk',$3,'test','active',$4,$4)`, [senderId, workspaceId, `desk-${senderId}@example.test`, ownerUserId]);

  const commands = rolePool(url, 'r72_crm_command');
  const runner = createPgCrmTransactionRunner(commands);
  const kpukPreferenceIntake = createKpukPreferenceIntake(loadKpukPreferenceIntakeConfig(env, inbox)!, runner);
  const handler = createApp({ kpukPreferenceIntake, kpukBriefIntake: createKpukBriefIntake(loadKpukBriefIntakeConfig(env, inbox)!, runner),
    cfg: { dataDir: '/tmp/unused', production: false } as AppDeps['cfg'],
    stripe: {} as AppDeps['stripe'], orders: {} as AppDeps['orders'], now: () => new Date().toISOString(), kickPipeline: () => 'unused' });
  const server = createServer(handler);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  const post = (pathname: string, body: string, signedWith: string, seconds = Math.floor(Date.now() / 1000)) => fetch(origin + pathname, {
    method: 'POST', body,
    headers: { 'Content-Type': 'application/json', 'X-KPUK-Timestamp': String(seconds),
      'X-KPUK-Signature': createHmac('sha256', signedWith).update(`${seconds}\nPOST\n${pathname}\n${body}`).digest('hex') },
  });
  /** Run SQL as a member of the Key Properties workspace, through the real command role and request context. */
  const as = <T>(userId: string, operation: (sql: SqlExecutor) => Promise<T>) =>
    runner.run(requestDatabaseContext({ workspaceId, userId, requestId: `test.${randomUUID()}` }), operation);
  const counts = async () => (await seed.query(`SELECT
      (SELECT count(*)::int FROM app.contacts WHERE workspace_id=$1) AS contacts,
      (SELECT count(*)::int FROM app.contact_points WHERE workspace_id=$1) AS points,
      (SELECT count(*)::int FROM app.opportunities WHERE workspace_id=$1) AS opportunities,
      (SELECT count(*)::int FROM app.tasks WHERE workspace_id=$1) AS tasks,
      (SELECT count(*)::int FROM app.activities WHERE workspace_id=$1) AS activities,
      (SELECT count(*)::int FROM app.communication_suppression_events WHERE workspace_id=$1) AS suppressions,
      (SELECT count(*)::int FROM app.communication_consent_events WHERE workspace_id=$1) AS consents,
      (SELECT count(*)::int FROM app_private.email_address_blocks WHERE workspace_id=$1) AS email_blocks,
      (SELECT count(*)::int FROM app.contact_points WHERE workspace_id=$1 AND consent_status<>'unknown') AS opted`, [workspaceId])).rows[0];
  const register = async (email: string) => (await seed.query(
    'SELECT state, source, investor_id, contact_point_id FROM app_private.kpuk_marketing_preferences WHERE workspace_id=$1 AND email=$2', [workspaceId, email])).rows[0];

  async function close() {
    if (server.listening) await new Promise<void>(resolve => server.close(() => resolve()));
    try {
      for (const table of ['kpuk_preference_events', 'kpuk_preference_cursors', 'kpuk_marketing_preferences', 'ghq_crm_messages', 'ghq_crm_senders']) {
        await seed.query(`DELETE FROM app_private.${table} WHERE workspace_id=ANY($1::uuid[])`, [[workspaceId, otherWorkspaceId]]);
      }
      for (const table of ['activities', 'opportunity_stage_history', 'tasks', 'opportunities', 'contact_points', 'contacts', 'command_receipts', 'outbox_events']) {
        await seed.query(`DELETE FROM app.${table} WHERE workspace_id = $1`, [workspaceId]);
      }
      await seed.query('DELETE FROM app.pipeline_stages WHERE workspace_id=$1', [workspaceId]);
      await seed.query('DELETE FROM app.pipelines WHERE workspace_id=$1', [workspaceId]);
      await seed.query('DELETE FROM app.workspace_memberships WHERE workspace_id=$1', [workspaceId]);
      await seed.query('DELETE FROM app.workspaces WHERE id=ANY($1::uuid[])', [[workspaceId, otherWorkspaceId]]);
      await seed.query('DELETE FROM app.organization_memberships WHERE organization_id=$1', [organizationId]);
      await seed.query('DELETE FROM app.organizations WHERE id=$1', [organizationId]);
      await seed.query('DELETE FROM app.users WHERE id=ANY($1::uuid[])', [[ownerUserId, actorUserId]]);
    } finally { await seed.end(); }
  }
  return { seed, origin, post, as, counts, register, close, env, inbox, secret, briefSecret, workspaceId, otherWorkspaceId,
    ownerUserId, actorUserId, senderId, kpukPreferenceIntake };
}

const event = (sequence: number, investorId: number, email: string, state: 'unsubscribed' | 'paused', extra: Record<string, unknown> = {}) => ({
  eventId: randomUUID(), type: 'kpuk.contact_preference.changed', occurredAt: new Date().toISOString(), sequence,
  preference: { investorId, email, channel: 'email', purpose: 'marketing', state, previousState: 'active', source: 'unsubscribe_link', ...extra },
});

test('KPUK preference receiver: signed, idempotent, ordered, restrictions only rise, no lead, one-to-one and transactional untouched',
  { skip: testDatabaseSkipReason() }, async () => {
  const url = process.env.TEST_DATABASE_URL!;
  assertDisposableTestDatabase(url);
  const w = await world(url);
  try {
    // Off unless both variables are set; its own secret; never the owner.
    assert.equal(loadKpukPreferenceIntakeConfig({}, w.inbox), undefined);
    assert.throws(() => loadKpukPreferenceIntakeConfig({ R72_KPUK_PREFERENCE_SECRET: w.secret }, w.inbox));
    assert.throws(() => loadKpukPreferenceIntakeConfig(w.env, undefined));
    assert.throws(() => loadKpukPreferenceIntakeConfig({ ...w.env, R72_KPUK_PREFERENCE_SECRET: w.briefSecret }, w.inbox));
    assert.throws(() => loadKpukPreferenceIntakeConfig({ ...w.env, R72_KPUK_PREFERENCE_SECRET: w.inbox.secret }, w.inbox));
    assert.throws(() => loadKpukPreferenceIntakeConfig({ ...w.env, R72_KPUK_PREFERENCE_ACTOR_USER_ID: w.ownerUserId }, w.inbox));
    assert.throws(() => loadKpukPreferenceIntakeConfig({ ...w.env, R72_KPUK_PREFERENCE_SECRET: 'short' }, w.inbox));
    const unconfigured = createServer(createApp({ cfg: { dataDir: '/tmp/unused', production: false } as AppDeps['cfg'],
      stripe: {} as AppDeps['stripe'], orders: {} as AppDeps['orders'], now: () => new Date().toISOString(), kickPipeline: () => 'unused' }));
    unconfigured.listen(0, '127.0.0.1'); await once(unconfigured, 'listening');
    const off = await fetch(`http://127.0.0.1:${(unconfigured.address() as AddressInfo).port}${KPUK_PREFERENCE_PATH}`, { method: 'POST', body: '{}' });
    assert.equal(off.status, 404);
    await new Promise<void>(resolve => unconfigured.close(() => resolve()));

    // A known investor arrives the way they do today: an Investor Brief creates the Key Properties lead.
    const known = `kp-investor-${randomUUID()}@example.test`;
    const brief = JSON.stringify({ eventId: randomUUID(), type: 'kpuk.investor_brief.submitted', occurredAt: new Date().toISOString(),
      lead: { investorId: 42, email: known, name: 'Synthetic Leeds Investor', strategies: ['brr'] } });
    assert.equal((await w.post(KPUK_BRIEF_INTAKE_PATH, brief, w.briefSecret)).status, 200);
    const { rows: [lead] } = await w.seed.query(`SELECT c.id AS contact_id, p.id AS point_id FROM app.contacts c
      JOIN app.contact_points p ON p.contact_id=c.id AND p.kind='email' WHERE c.workspace_id=$1`, [w.workspaceId]);
    assert.ok(lead);
    // Verified, so transactional eligibility is actually evaluated against the evidence ledgers, not refused up front.
    await w.seed.query('UPDATE app.contact_points SET is_verified=true WHERE id=$1', [lead.point_id]);
    const eligibility = () => w.as(w.actorUserId, async sql => Object.fromEntries(await Promise.all(['transactional', 'marketing', 'account_notice']
      .map(async purpose => [purpose, await evaluateEndpointInTransaction(sql, { contactPointId: lead.point_id, channel: 'email', purpose })]))));
    const before = { counts: await w.counts(), eligibility: await eligibility(),
      blocked: await w.as(w.ownerUserId, async sql => (await sql.query<{ b: string | null }>("SELECT app_private.ghq_point_blocked($1,'email') AS b", [lead.point_id])).rows[0]!.b) };
    assert.equal(before.blocked, null);
    // The endpoint is evaluated (no evidence yet), not refused as unavailable: a new suppression would show here.
    assert.deepEqual(Object.values(before.eligibility).map(r => (r as { status: string; reason: string }).reason), ['no_evidence', 'no_evidence', 'no_evidence']);
    assert.equal(before.counts.suppressions + before.counts.consents + before.counts.email_blocks + before.counts.opted, 0);

    // Signature, timestamp, shape and size.
    const unsubscribe = event(10, 42, known.toUpperCase(), 'unsubscribed');
    const json = JSON.stringify(unsubscribe);
    assert.equal((await w.post(KPUK_PREFERENCE_PATH, json, w.briefSecret)).status, 401, 'the brief secret cannot unsubscribe anyone');
    assert.equal((await w.post(KPUK_PREFERENCE_PATH, json, w.secret, Math.floor(Date.now() / 1000) - 301)).status, 401);
    assert.equal((await fetch(w.origin + KPUK_PREFERENCE_PATH, { method: 'POST', body: json,
      headers: { 'X-KPUK-Timestamp': String(Math.floor(Date.now() / 1000)), 'X-KPUK-Signature': 'nope' } })).status, 401);
    assert.equal((await w.post(KPUK_PREFERENCE_PATH, '{invalid', w.secret)).status, 400);
    for (const bad of [{ purpose: 'transactional' }, { channel: 'sms' }, { state: 'active' }, { source: 'elsewhere' }, { email: 'not-an-address' }, { investorId: 0 }]) {
      const body = JSON.stringify({ ...unsubscribe, eventId: randomUUID(), preference: { ...unsubscribe.preference, ...bad } });
      assert.equal((await w.post(KPUK_PREFERENCE_PATH, body, w.secret)).status, 400, JSON.stringify(bad));
    }
    assert.equal((await w.post(KPUK_PREFERENCE_PATH, JSON.stringify({ ...unsubscribe, sequence: 0 }), w.secret)).status, 400);
    assert.equal((await w.post(KPUK_PREFERENCE_PATH, 'a'.repeat(KPUK_PREFERENCE_MAX_BYTES + 1), w.secret)).status, 413);

    // Accepted once, concurrently; the same body again is a no-op; another body under the id is 409.
    const accepted = await Promise.all([w.post(KPUK_PREFERENCE_PATH, json, w.secret), w.post(KPUK_PREFERENCE_PATH, json, w.secret)]);
    const answers = await Promise.all(accepted.map(async response => ({ status: response.status, body: await response.json() as { eventId: string; status: string; outcome: string } })));
    assert.deepEqual(answers.map(a => [a.status, a.body.eventId, a.body.status, a.body.outcome]),
      [[200, unsubscribe.eventId, 'accepted', 'applied'], [200, unsubscribe.eventId, 'accepted', 'applied']]);
    assert.equal((await w.post(KPUK_PREFERENCE_PATH, json, w.secret)).status, 200);
    assert.equal((await w.post(KPUK_PREFERENCE_PATH, JSON.stringify({ ...unsubscribe, preference: { ...unsubscribe.preference, state: 'paused' } }), w.secret)).status, 409);
    assert.deepEqual((await w.seed.query('SELECT count(*)::int AS n FROM app_private.kpuk_preference_events WHERE workspace_id=$1', [w.workspaceId])).rows[0], { n: 1 });
    assert.deepEqual(await w.register(known), { state: 'unsubscribed', source: 'unsubscribe_link', investor_id: 42, contact_point_id: lead.point_id });

    // Marketing is blocked; one-to-one and transactional are not.
    const decide = (purpose: string, email = known) => w.as(w.actorUserId, async sql =>
      (await sql.query<{ d: Record<string, unknown> }>('SELECT app_private.kpuk_marketing_blocked($1,$2) AS d', [email, purpose])).rows[0]!.d);
    assert.equal((await decide('marketing')).blocked, true);
    assert.equal((await decide('marketing')).state, 'unsubscribed');
    assert.deepEqual(await decide('one_to_one'), { blocked: false });
    assert.deepEqual(await decide('transactional'), { blocked: false });
    await assert.rejects(decide('anything'), /kpuk:invalid_purpose/);

    // Nothing shared changed: no consent, suppression, email block or consent_status; the same send gates answer the same.
    assert.deepEqual(await w.counts(), before.counts);
    assert.deepEqual(await eligibility(), before.eligibility);
    assert.equal(await w.as(w.ownerUserId, async sql => (await sql.query<{ b: string | null }>("SELECT app_private.ghq_point_blocked($1,'email') AS b", [lead.point_id])).rows[0]!.b), null);
    // A member of staff can still write to the investor one-to-one, and reply to what the investor sends.
    const queue = (key: string, inReplyTo: string | null) => w.as(w.ownerUserId, async sql => (await sql.query<{ message_id: string; replayed: boolean }>(
      'SELECT * FROM app_private.ghq_message_queue($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)',
      [key, createHash('sha256').update(key).digest(), lead.contact_id, lead.point_id, w.senderId, 'Your enquiry', 'Hello from the KP desk',
        inReplyTo, 'Test Owner', `req.${key}`])).rows[0]!);
    assert.equal((await queue(`staff.${randomUUID()}`, null)).replayed, false);
    const inbound = await w.as(w.ownerUserId, async sql => (await sql.query<{ message_id: string }>(
      'SELECT * FROM app_private.ghq_message_test_inbound($1,$2,$3,$4)', [w.senderId, lead.point_id, 'Can you call me?', `in.${randomUUID()}`])).rows[0]!);
    assert.equal((await queue(`reply.${randomUUID()}`, inbound.message_id)).replayed, false);

    // A pause after the unsubscribe moves the order on and keeps the unsubscribe.
    const pause = event(11, 42, known, 'paused', { previousState: 'unsubscribed', source: 'admin' });
    assert.equal(((await (await w.post(KPUK_PREFERENCE_PATH, JSON.stringify(pause), w.secret)).json()) as { outcome: string }).outcome, 'kept_unsubscribed');
    assert.equal((await w.register(known)).state, 'unsubscribed');
    // A delayed older event (sequence 5) arriving now changes nothing, whatever it says.
    const delayed = event(5, 42, known, 'paused');
    const late = await (await w.post(KPUK_PREFERENCE_PATH, JSON.stringify(delayed), w.secret)).json() as { status: string; outcome: string };
    assert.deepEqual([late.status, late.outcome], ['accepted', 'stale']);
    assert.equal((await w.register(known)).state, 'unsubscribed');

    // Another investor: paused (20), then unsubscribed (22); the pause numbered 21 is delivered last and is stale.
    const other = `kp-other-${randomUUID()}@example.test`;
    const outcomes: string[] = [];
    for (const e of [event(20, 43, other, 'paused'), event(22, 43, other, 'unsubscribed', { previousState: 'paused' }), event(21, 43, other, 'paused')]) {
      outcomes.push(((await (await w.post(KPUK_PREFERENCE_PATH, JSON.stringify(e), w.secret)).json()) as { outcome: string }).outcome);
    }
    assert.deepEqual(outcomes, ['applied', 'applied', 'stale']);
    assert.equal((await w.register(other)).state, 'unsubscribed');

    // An address Growth HQ has never seen is recorded for marketing only: no contact, point, lead, task or activity.
    const unknown = `kp-unknown-${randomUUID()}@example.test`;
    const beforeUnknown = await w.counts();
    const stranger = await (await w.post(KPUK_PREFERENCE_PATH, JSON.stringify(event(30, 99, unknown, 'unsubscribed', { source: 'brevo_blocklist' })), w.secret)).json() as { outcome: string };
    assert.equal(stranger.outcome, 'applied');
    assert.deepEqual(await w.counts(), beforeUnknown);
    assert.deepEqual(await w.register(unknown), { state: 'unsubscribed', source: 'brevo_blocklist', investor_id: 99, contact_point_id: null });
    assert.equal((await w.seed.query('SELECT count(*)::int AS n FROM app.contact_points WHERE normalized_value=$1', [unknown])).rows[0].n, 0);
    assert.equal((await decide('marketing', unknown)).blocked, true);
    // Workspace isolation: the other brand has no preference rows.
    assert.equal((await w.seed.query('SELECT count(*)::int AS n FROM app_private.kpuk_marketing_preferences WHERE workspace_id=$1', [w.otherWorkspaceId])).rows[0].n, 0);

    // A suspended integration user is refused (503: the portal keeps the event and retries it).
    await w.seed.query("UPDATE app.workspace_memberships SET status='suspended',updated_at=clock_timestamp() WHERE workspace_id=$1 AND user_id=$2", [w.workspaceId, w.actorUserId]);
    assert.equal((await w.post(KPUK_PREFERENCE_PATH, JSON.stringify(event(40, 44, `kp-late-${randomUUID()}@example.test`, 'paused')), w.secret)).status, 503);
  } finally {
    await w.close();
  }
});

interface PortalPreferenceModule {
  restrictInvestor(input: { investorId: number; email?: string | null; state: string; source: string },
    options: { db: unknown; env: Record<string, string> }): Promise<{ changed: boolean; queued: boolean }>;
  processR72PreferenceOutbox(options: { env: Record<string, string>; query: unknown; fetchImpl: typeof fetch }): Promise<void>;
}

test('rehearsal: the actual KPUK portal sender delivers to this receiver, in order, and a delayed re-send undoes nothing', {
  skip: testDatabaseSkipReason() || (!PORTAL_DIR || !PORTAL_DB ? 'set KPUK_PORTAL_DIR and KPUK_PORTAL_TEST_DATABASE_URL to rehearse the portal sender' : false),
}, async () => {
  const url = process.env.TEST_DATABASE_URL!;
  assertDisposableTestDatabase(url);
  assert.match(decodeURIComponent(new URL(PORTAL_DB!).pathname.slice(1)), /(?:^|[_-])test(?:$|[_-])/iu, 'the portal database must be a disposable test database');
  assert.ok(['localhost', '127.0.0.1'].includes(new URL(PORTAL_DB!).hostname));
  // The portal's db.js builds its pool from DATABASE_URL on import: point it at the portal's own scratch database.
  process.env.DATABASE_URL = PORTAL_DB;
  const portalDb = await import(pathToFileURL(path.join(PORTAL_DIR!, 'src/db.js')).href) as { migrate(): Promise<void>; pool: { end(): Promise<void> }; q: (sql: string, values?: unknown[]) => Promise<{ rows: Record<string, unknown>[] }> };
  const portal = await import(pathToFileURL(path.join(PORTAL_DIR!, 'src/r72-preference-sync.js')).href) as PortalPreferenceModule;
  await portalDb.migrate();
  const w = await world(url);
  const suffix = `${randomUUID().slice(0, 8)}@example.test`;
  try {
    // The portal posts to an https origin; here every request goes to this receiver on 127.0.0.1, counted and optionally failed.
    const delivered: string[] = [];
    let failNext = 0;
    const portalEnv = { R72_PREFERENCE_SYNC_MODE: 'live', R72_PREFERENCE_SYNC_ORIGIN: 'https://growth-hq.example.test', R72_PREFERENCE_SYNC_SECRET: w.secret };
    const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
      const target = new URL(String(input));
      assert.equal(target.origin, 'https://growth-hq.example.test');
      if (failNext > 0) { failNext -= 1; throw new TypeError('simulated network failure'); }
      const response = await fetch(w.origin + target.pathname, init);
      delivered.push(`${response.status}`);
      return response;
    }) as typeof fetch;
    const flush = () => portal.processR72PreferenceOutbox({ env: portalEnv, query: portalDb.q, fetchImpl });
    const due = () => portalDb.q(`UPDATE r72_preference_outbox SET next_attempt_at = now() WHERE status = 'pending' AND body::jsonb->'preference'->>'email' LIKE $1`, [`%-${suffix}`]);
    // Leave anything an earlier portal test left behind out of this rehearsal.
    await portalDb.q(`UPDATE r72_preference_outbox SET status='needs_review', claim_id=NULL WHERE status='pending'`);

    const investor = async (name: string) => (await portalDb.q(`INSERT INTO investors (email, name, source, status, brief) VALUES ($1, $2, 'portal', 'active', '{}') RETURNING id, email`,
      [`${name}-${suffix}`, name])).rows[0] as { id: number; email: string };
    // A known investor (an Investor Brief created their lead) and one Growth HQ has never seen.
    const known = await investor('rehearsal-known');
    const stranger = await investor('rehearsal-stranger');
    const brief = JSON.stringify({ eventId: randomUUID(), type: 'kpuk.investor_brief.submitted', occurredAt: new Date().toISOString(),
      lead: { investorId: known.id, email: known.email, name: 'Rehearsal Investor', strategies: ['hmo'] } });
    assert.equal((await w.post(KPUK_BRIEF_INTAKE_PATH, brief, w.briefSecret)).status, 200);
    const leadsBefore = await w.counts();

    // The portal unsubscribes, then an admin pauses; the first delivery fails, so both wait and go in order.
    assert.deepEqual(await portal.restrictInvestor({ investorId: known.id, email: known.email, state: 'unsubscribed', source: 'unsubscribe_link' }, { db: portalDb.pool, env: portalEnv }),
      { changed: true, previous: 'active', queued: true });
    await portal.restrictInvestor({ investorId: known.id, state: 'paused', source: 'admin' }, { db: portalDb.pool, env: portalEnv });
    await portal.restrictInvestor({ investorId: stranger.id, state: 'paused', source: 'admin' }, { db: portalDb.pool, env: portalEnv });
    await portal.restrictInvestor({ investorId: stranger.id, state: 'unsubscribed', source: 'admin' }, { db: portalDb.pool, env: portalEnv });
    failNext = 1;
    await flush();
    let rows = (await portalDb.q(`SELECT investor_id, state, status, attempts FROM r72_preference_outbox WHERE investor_id = ANY($1::int[]) ORDER BY seq`, [[known.id, stranger.id]])).rows;
    // The known investor's unsubscribe failed once and waits, with their pause behind it; the stranger's went through.
    assert.deepEqual(rows.map(r => [r.investor_id, r.state, r.status]), [
      [known.id, 'unsubscribed', 'pending'], [known.id, 'paused', 'pending'],
      [stranger.id, 'paused', 'delivered'], [stranger.id, 'unsubscribed', 'delivered']]);
    await due();
    await flush();
    rows = (await portalDb.q(`SELECT id, status, body, attempts FROM r72_preference_outbox WHERE investor_id = ANY($1::int[]) ORDER BY seq`, [[known.id, stranger.id]])).rows;
    assert.ok(rows.every(r => r.status === 'delivered' && r.body === null));
    assert.equal(rows[0]!.attempts, 2, 'the failed unsubscribe was re-sent with the same id');

    // What Growth HQ now holds: both addresses unsubscribed for marketing; no lead made for the stranger, nothing shared touched.
    assert.equal((await w.register(known.email)).state, 'unsubscribed');
    assert.equal((await w.register(known.email)).contact_point_id !== null, true);
    assert.deepEqual(await w.register(stranger.email), { state: 'unsubscribed', source: 'admin', investor_id: stranger.id, contact_point_id: null });
    assert.deepEqual(await w.counts(), leadsBefore);
    const outcomes = (await w.seed.query('SELECT investor_id, sequence, outcome FROM app_private.kpuk_preference_events WHERE workspace_id=$1 ORDER BY sequence', [w.workspaceId])).rows;
    assert.deepEqual(outcomes.map(r => [r.investor_id, r.outcome]), [[known.id, 'applied'], [known.id, 'kept_unsubscribed'], [stranger.id, 'applied'], [stranger.id, 'applied']]);

    // Setting the investor Active in the portal sends nothing and clears nothing in Growth HQ.
    await portalDb.q(`UPDATE investors SET status='active' WHERE id=$1`, [known.id]);
    const queuedBefore = (await portalDb.q('SELECT count(*)::int AS n FROM r72_preference_outbox WHERE investor_id=$1', [known.id])).rows[0]!.n;
    await flush();
    assert.equal((await portalDb.q('SELECT count(*)::int AS n FROM r72_preference_outbox WHERE investor_id=$1', [known.id])).rows[0]!.n, queuedBefore);
    assert.equal((await w.register(known.email)).state, 'unsubscribed');

    // A later pause in the portal is delivered and still cannot lower the unsubscribe.
    await portal.restrictInvestor({ investorId: known.id, state: 'paused', source: 'admin' }, { db: portalDb.pool, env: portalEnv });
    await flush();
    assert.equal((await w.register(known.email)).state, 'unsubscribed');

    // A delayed copy of the investor's first (oldest) event, under a fresh id and claiming to be a pause, arrives last:
    // its sequence is older than the one applied, so it is stale and changes nothing.
    const first = (await portalDb.q(`SELECT id, seq FROM r72_preference_outbox WHERE investor_id=$1 ORDER BY seq LIMIT 1`, [known.id])).rows[0]!;
    const original = (await w.seed.query('SELECT sequence FROM app_private.kpuk_preference_events WHERE workspace_id=$1 AND event_id=$2', [w.workspaceId, first.id])).rows[0];
    assert.equal(Number(original.sequence), Number(first.seq));
    const replayedOld = JSON.stringify({ eventId: randomUUID(), type: 'kpuk.contact_preference.changed', occurredAt: new Date(0).toISOString(), sequence: Number(first.seq),
      preference: { investorId: known.id, email: known.email, channel: 'email', purpose: 'marketing', state: 'paused', previousState: 'active', source: 'admin' } });
    const stale = await (await w.post(KPUK_PREFERENCE_PATH, replayedOld, w.secret)).json() as { status: string; outcome: string };
    assert.deepEqual([stale.status, stale.outcome], ['accepted', 'stale']);
    assert.equal((await w.register(known.email)).state, 'unsubscribed');
    assert.ok(delivered.length >= 5 && delivered.every(status => status === '200'));
  } finally {
    try {
      await portalDb.q(`DELETE FROM r72_preference_outbox WHERE investor_id IN (SELECT id FROM investors WHERE email LIKE $1)`, [`%-${suffix}`]);
      await portalDb.q(`DELETE FROM investors WHERE email LIKE $1`, [`%-${suffix}`]);
    } finally {
      await portalDb.pool.end();
      await w.close();
    }
  }
});
