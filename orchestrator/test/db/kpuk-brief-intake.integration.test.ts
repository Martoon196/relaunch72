import assert from 'node:assert/strict';
import { createHmac, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import test from 'node:test';
import { Client, type Pool } from 'pg';
import { createPgCrmTransactionRunner } from '../../src/crm-pg/repository.js';
import { createGroupHqInboxCrmMount, GROUP_HQ_INBOX_CRM_PATH, inboxSignature, type InboxCrmConfig } from '../../src/integrations/group-hq-crm/inbox.js';
import { createKpukBriefIntake, loadKpukBriefIntakeConfig, KPUK_BRIEF_INTAKE_PATH, KPUK_BRIEF_MAX_BYTES } from '../../src/integrations/kpuk-brief/intake.js';
import { createApp, type AppDeps } from '../../src/server/app.js';
import { assertDisposableTestDatabase, testDatabaseSkipReason } from './database-helper.js';

test('signed Investor Brief intake commits once and appears in the Growth HQ Key Properties listing', { skip: testDatabaseSkipReason() }, async () => {
  const url = process.env.TEST_DATABASE_URL!;
  assertDisposableTestDatabase(url);
  const seed = new Client({ connectionString: url });
  await seed.connect();
  const organizationId = randomUUID(), workspaceId = randomUUID(), otherWorkspaceId = randomUUID();
  const ownerUserId = randomUUID(), actorUserId = randomUUID(), pipelineId = randomUUID(), stageId = randomUUID();
  const email = `kpuk-${actorUserId}@example.test`;
  const ownerEmail = `kpuk-${ownerUserId}@example.test`;
  const secret = 'scratch-kpuk-intake-only-' + 'x'.repeat(24);
  const inbox: InboxCrmConfig = { secret: 'scratch-inbox-only-' + 'x'.repeat(24), scopes: {
    kp: { label: 'Key Properties UK', organizationId, workspaceId, ownerUserId, pipelineId, stageId, actorEmails: [ownerEmail] },
  } };
  const env = { R72_KPUK_BRIEF_INTAKE_SECRET: secret, R72_KPUK_BRIEF_INTAKE_ACTOR_USER_ID: actorUserId };
  assert.equal(loadKpukBriefIntakeConfig({}, inbox), undefined);
  assert.throws(() => loadKpukBriefIntakeConfig(env, undefined));
  assert.throws(() => loadKpukBriefIntakeConfig({ ...env, R72_KPUK_BRIEF_INTAKE_ACTOR_USER_ID: ownerUserId }, inbox));
  assert.throws(() => loadKpukBriefIntakeConfig({ ...env, R72_KPUK_BRIEF_INTAKE_SECRET: inbox.secret }, inbox));

  function rolePool(role: 'r72_web' | 'r72_crm_command') {
    return { async connect() {
      const client = new Client({ connectionString: url });
      await client.connect();
      await client.query(`SET ROLE ${role}`);
      return { query: client.query.bind(client), release() { void client.end(); } };
    } } as unknown as Pick<Pool, 'connect'>;
  }
  const web = rolePool('r72_web');
  const commands = rolePool('r72_crm_command');
  const kpukBriefIntake = createKpukBriefIntake(loadKpukBriefIntakeConfig(env, inbox)!, createPgCrmTransactionRunner(commands));
  const handler = createApp({ kpukBriefIntake, groupHqInboxCrm: createGroupHqInboxCrmMount(web, commands, inbox),
    cfg: { dataDir: '/tmp/unused', production: false } as AppDeps['cfg'],
    stripe: {} as AppDeps['stripe'], orders: {} as AppDeps['orders'], now: () => new Date().toISOString(), kickPipeline: () => 'unused' });
  const server = createServer(handler);
  try {
    await seed.query('SET ROLE r72_owner');
    await seed.query("INSERT INTO app.organizations(id,name,slug,kind) VALUES($1,'KPUK intake test',$2,'direct_customer')", [organizationId, `kpuk-${organizationId}`]);
    await seed.query("INSERT INTO app.workspaces(id,organization_id,name,slug) VALUES($1,$3,'KPUK','kpuk'),($2,$3,'Other brand','other')",
      [workspaceId, otherWorkspaceId, organizationId]);
    await seed.query("INSERT INTO app.users(id,email,display_name,status) VALUES($1,$2,'Test Owner','active'),($3,$4,'KPUK Intake','active')",
      [ownerUserId, ownerEmail, actorUserId, `actor-${actorUserId}@example.test`]);
    await seed.query("INSERT INTO app.organization_memberships(organization_id,user_id,role,status) VALUES($1,$2,'owner','active')", [organizationId, ownerUserId]);
    await seed.query("INSERT INTO app.workspace_memberships(workspace_id,organization_id,user_id,role,status) VALUES($1,$2,$3,'owner','active'),($1,$2,$4,'sales','active')",
      [workspaceId, organizationId, ownerUserId, actorUserId]);
    await seed.query("INSERT INTO app.pipelines(id,workspace_id,name,slug,is_default) VALUES($1,$2,'Enquiries','enquiries',true)", [pipelineId, workspaceId]);
    await seed.query("INSERT INTO app.pipeline_stages(id,workspace_id,pipeline_id,name,slug,position,stage_type) VALUES($1,$2,$3,'New enquiry','new',1,'open')",
      [stageId, workspaceId, pipelineId]);

    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const endpoint = `${origin}${KPUK_BRIEF_INTAKE_PATH}`;
    const fixture = { eventId: randomUUID(), type: 'kpuk.investor_brief.submitted', occurredAt: new Date().toISOString(),
      lead: { investorId: 42, email, name: 'Synthetic Durham Investor', phone: '+44 (0)7700 900123', strategies: ['hmo'], budgetMin: 60000, areas: 'Durham' } };
    const post = (body: string, { signedWith = secret, seconds = Math.floor(Date.now() / 1000) } = {}) => fetch(endpoint, {
      method: 'POST', body,
      headers: { 'Content-Type': 'application/json', 'X-KPUK-Timestamp': String(seconds),
        'X-KPUK-Signature': createHmac('sha256', signedWith).update(`${seconds}\nPOST\n${KPUK_BRIEF_INTAKE_PATH}\n${body}`).digest('hex') },
    });

    const json = JSON.stringify(fixture);
    assert.equal((await post(json, { signedWith: inbox.secret })).status, 401);
    assert.equal((await post(json, { seconds: Math.floor(Date.now() / 1000) - 301 })).status, 401);
    assert.equal((await post('{invalid')).status, 400);
    assert.equal((await post('a'.repeat(KPUK_BRIEF_MAX_BYTES + 1))).status, 413);
    const accepted = await Promise.all([post(json), post(json)]);
    for (const response of accepted) {
      assert.equal(response.status, 200);
      assert.deepEqual(await response.json(), { eventId: fixture.eventId, status: 'accepted' });
    }
    assert.equal((await post(JSON.stringify({ ...fixture, lead: { ...fixture.lead, name: 'Changed payload' } }))).status, 409);

    const contacts = await seed.query('SELECT id, workspace_id, owner_user_id, source FROM app.contacts WHERE workspace_id = ANY($1::uuid[])', [[workspaceId, otherWorkspaceId]]);
    assert.equal(contacts.rowCount, 1);
    const contact = contacts.rows[0];
    assert.deepEqual({ workspace_id: contact.workspace_id, owner_user_id: contact.owner_user_id, source: contact.source },
      { workspace_id: workspaceId, owner_user_id: ownerUserId, source: 'kpuk:investor_brief' });
    const points = await seed.query('SELECT kind, normalized_value, is_verified, consent_status FROM app.contact_points WHERE contact_id=$1 ORDER BY kind', [contact.id]);
    assert.deepEqual(points.rows, [
      { kind: 'email', normalized_value: email, is_verified: false, consent_status: 'unknown' },
      { kind: 'phone', normalized_value: '+447700900123', is_verified: false, consent_status: 'unknown' },
    ]);
    const tasks = await seed.query('SELECT title, description, assignee_user_id FROM app.tasks WHERE contact_id=$1', [contact.id]);
    assert.equal(tasks.rowCount, 1);
    assert.equal(tasks.rows[0].assignee_user_id, ownerUserId);
    assert.equal(tasks.rows[0].title, 'Follow up KPUK Investor Brief');
    assert.match(tasks.rows[0].description, /Budget: From £60,000/);
    const timeline = await seed.query("SELECT actor_user_id FROM app.activities WHERE contact_id=$1 AND activity_type='crm.lead.created'", [contact.id]);
    assert.deepEqual(timeline.rows, [{ actor_user_id: actorUserId }]);

    const listBody = Buffer.from(JSON.stringify({ requestId: randomUUID(), action: 'leads', actorEmail: ownerEmail, brand: 'kp' }));
    const listTimestamp = String(Math.floor(Date.now() / 1000));
    const listSignature = inboxSignature(inbox.secret, listTimestamp, 'POST', GROUP_HQ_INBOX_CRM_PATH, listBody);
    const listResponse = await fetch(origin + GROUP_HQ_INBOX_CRM_PATH, { method: 'POST', body: listBody,
      headers: { 'X-GHQ-Timestamp': listTimestamp, 'X-GHQ-Signature': listSignature } });
    assert.equal(listResponse.status, 200);
    const listing = await listResponse.json() as { leads: { id: string; opportunity: { stage: string } }[] };
    assert.equal(listing.leads.length, 1);
    assert.equal(listing.leads[0]?.id, contact.id);
    assert.equal(listing.leads[0]?.opportunity.stage, 'New enquiry');

    const unusable = { ...fixture, eventId: randomUUID(), lead: { ...fixture.lead, email: null, phone: 'no phone' } };
    assert.deepEqual(await (await post(JSON.stringify(unusable))).json(), { eventId: unusable.eventId, status: 'needs_review' });
    const emailOnly = { ...fixture, eventId: randomUUID(), lead: { ...fixture.lead, phone: 'call in the evening' } };
    assert.deepEqual(await (await post(JSON.stringify(emailOnly))).json(), { eventId: emailOnly.eventId, status: 'accepted' });
    const checkNumber = await seed.query('SELECT description FROM app.tasks WHERE contact_id=$1 AND description LIKE $2', [contact.id, '%Check number from the form: call in the evening%']);
    assert.equal(checkNumber.rowCount, 1);
    const anotherContact = randomUUID(), anotherPhone = '+447700900234';
    await seed.query("INSERT INTO app.contacts(id,workspace_id,display_name) VALUES($1,$2,'Another investor')", [anotherContact, workspaceId]);
    await seed.query("INSERT INTO app.contact_points(id,workspace_id,contact_id,kind,value,normalized_value) VALUES($1,$2,$3,'phone',$4,$4)",
      [randomUUID(), workspaceId, anotherContact, anotherPhone]);
    const conflict = { ...fixture, eventId: randomUUID(), lead: { ...fixture.lead, phone: anotherPhone } };
    assert.deepEqual(await (await post(JSON.stringify(conflict))).json(), { eventId: conflict.eventId, status: 'needs_review' });
    const dealCheck = { ...fixture, eventId: randomUUID(), type: 'kpuk.deal_check.submitted',
      lead: { ...fixture.lead, email: `deal-check-${email}`, phone: null } };
    const checked = await post(JSON.stringify(dealCheck));
    assert.equal(checked.status, 200);
    assert.deepEqual(await checked.json(), { eventId: dealCheck.eventId, status: 'accepted' });
    const checkRows = await seed.query(`SELECT c.source, t.title FROM app.contacts c JOIN app.tasks t ON t.contact_id=c.id
      WHERE c.workspace_id=$1 AND c.source='kpuk:deal_check'`, [workspaceId]);
    assert.deepEqual(checkRows.rows, [{ source: 'kpuk:deal_check', title: 'Follow up KPUK Deal Check' }]);
    await seed.query("UPDATE app.workspace_memberships SET status='suspended',updated_at=clock_timestamp() WHERE workspace_id=$1 AND user_id=$2", [workspaceId, actorUserId]);
    assert.equal((await post(JSON.stringify({ ...fixture, eventId: randomUUID() }))).status, 503);
  } finally {
    if (server.listening) await new Promise<void>(resolve => server.close(() => resolve()));
    try {
      for (const table of ['activities', 'opportunity_stage_history', 'tasks', 'opportunities', 'contact_points', 'contacts', 'command_receipts', 'outbox_events']) {
        await seed.query(`DELETE FROM app.${table} WHERE workspace_id = $1`, [workspaceId]);
      }
      await seed.query('DELETE FROM app.pipeline_stages WHERE workspace_id=$1', [workspaceId]);
      await seed.query('DELETE FROM app.pipelines WHERE workspace_id=$1', [workspaceId]);
      await seed.query('DELETE FROM app.workspace_memberships WHERE workspace_id=$1', [workspaceId]);
      await seed.query('DELETE FROM app.workspaces WHERE id=ANY($1::uuid[])', [[workspaceId, otherWorkspaceId]]);
      await seed.query('DELETE FROM app.organizations WHERE id=$1', [organizationId]);
      await seed.query('DELETE FROM app.users WHERE id=ANY($1::uuid[])', [[ownerUserId, actorUserId]]);
    } finally { await seed.end(); }
  }
});
