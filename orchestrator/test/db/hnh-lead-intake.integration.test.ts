import assert from 'node:assert/strict';
import { createHmac, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import test from 'node:test';
import { Client, type Pool } from 'pg';
import { createPgCrmTransactionRunner } from '../../src/crm-pg/repository.js';
import { loadInboxCrmConfig } from '../../src/integrations/group-hq-crm/inbox.js';
import { createHnhLeadIntake, HNH_LEAD_INTAKE_PATH, loadHnhLeadConfig } from '../../src/integrations/hnh-leads/intake.js';
import { createApp, type AppDeps } from '../../src/server/app.js';
import { assertDisposableTestDatabase, testDatabaseSkipReason } from './database-helper.js';

test('Hello New Home intake keeps its CRM scope, writes as the integration user and replays once', { skip: testDatabaseSkipReason() }, async () => {
  const url = process.env.TEST_DATABASE_URL!;
  assertDisposableTestDatabase(url);
  const [organizationId, workspaceId, ownerUserId, actorUserId, pipelineId, stageId] = Array.from({ length: 6 }, () => randomUUID()) as
    [string, string, string, string, string, string];
  const hnh = { label: 'Hello New Home', organizationId, workspaceId, ownerUserId, pipelineId, stageId, actorEmails: ['owner@example.test'] };
  const secret = 'hello-new-home-test-' + 'a'.repeat(32);
  const inboxSecret = 'group-hq-test-' + 'b'.repeat(32);
  const env = { R72_HNH_LEAD_SECRET: secret, R72_HNH_LEAD_ACTOR_USER_ID: actorUserId,
    R72_GROUP_HQ_INBOX_SECRET: inboxSecret, R72_GROUP_HQ_HNH_INBOX_SCOPE: JSON.stringify(hnh),
    R72_GROUP_HQ_INBOX_SCOPES: JSON.stringify({ pp: { ...hnh, workspaceId: randomUUID() } }) };
  const inbox = loadInboxCrmConfig(env)!;
  assert.deepEqual(inbox.scopes.hnh, hnh);
  assert.ok(inbox.scopes.pp);
  assert.throws(() => loadHnhLeadConfig({ ...env, R72_HNH_LEAD_SECRET: inboxSecret }, inbox));

  const seed = new Client({ connectionString: url });
  await seed.connect();
  const commandPool = { async connect() {
    const client = new Client({ connectionString: url });
    await client.connect();
    await client.query('SET ROLE r72_crm_command');
    return { query: client.query.bind(client), release() { void client.end(); } };
  } } as unknown as Pick<Pool, 'connect'>;
  const hnhLeadIntake = createHnhLeadIntake(loadHnhLeadConfig(env, inbox)!, createPgCrmTransactionRunner(commandPool));
  const server = createServer(createApp({ hnhLeadIntake, cfg: { dataDir: '/tmp/unused' } as AppDeps['cfg'],
    stripe: {} as AppDeps['stripe'], orders: {} as AppDeps['orders'], now: () => new Date().toISOString(), kickPipeline: () => 'unused' }));
  try {
    await seed.query('SET ROLE r72_owner');
    await seed.query("INSERT INTO app.organizations(id,name,slug,kind) VALUES($1,'Hello New Home test',$2,'direct_customer')", [organizationId, `hnh-${organizationId}`]);
    await seed.query("INSERT INTO app.workspaces(id,organization_id,name,slug) VALUES($1,$2,'Hello New Home test','hnh')", [workspaceId, organizationId]);
    await seed.query("INSERT INTO app.users(id,email,status) VALUES($1,$2,'active'),($3,$4,'active')",
      [ownerUserId, `owner-${ownerUserId}@example.test`, actorUserId, `actor-${actorUserId}@example.test`]);
    await seed.query("INSERT INTO app.workspace_memberships(workspace_id,organization_id,user_id,role,status) VALUES($1,$2,$3,'owner','active'),($1,$2,$4,'sales','active')",
      [workspaceId, organizationId, ownerUserId, actorUserId]);
    await seed.query("INSERT INTO app.pipelines(id,workspace_id,name,slug,is_default) VALUES($1,$2,'Lettings','lettings',true)", [pipelineId, workspaceId]);
    await seed.query("INSERT INTO app.pipeline_stages(id,workspace_id,pipeline_id,name,slug,position,stage_type) VALUES($1,$2,$3,'New enquiry','new',1,'open')",
      [stageId, workspaceId, pipelineId]);
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');

    const enquiry = { type: 'hnh.enquiry.created', id: 17, createdAt: '2026-11-20T09:15:00.000Z',
      kind: 'rent_review', name: 'Test Enquirer', email: 'Enquirer@Example.test', phone: '07700 900123' };
    const post = (event = enquiry, key = secret) => {
      const body = JSON.stringify(event);
      const stamp = String(Math.floor(Date.now() / 1000));
      const signature = createHmac('sha256', key).update(`${stamp}\nPOST\n${HNH_LEAD_INTAKE_PATH}\n${body}`).digest('hex');
      return fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}${HNH_LEAD_INTAKE_PATH}`, { method: 'POST', body,
        headers: { 'X-HNH-Lead-Timestamp': stamp, 'X-HNH-Lead-Signature': signature } });
    };
    assert.equal((await post(enquiry, inboxSecret)).status, 401);
    for (let attempt = 0; attempt < 2; attempt++) {
      const response = await post();
      assert.equal(response.status, 200);
      assert.deepEqual(await response.json(), { id: 17, status: 'accepted' });
    }
    assert.equal((await post({ ...enquiry, name: 'Different name' })).status, 409);
    const points = await seed.query('SELECT normalized_value, consent_status FROM app.contact_points WHERE workspace_id=$1 ORDER BY kind', [workspaceId]);
    assert.deepEqual(points.rows, ['enquirer@example.test', '+447700900123'].map(normalized_value => ({ normalized_value, consent_status: 'unknown' })));
    const lead = await seed.query(`SELECT c.source, a.actor_user_id, t.description, t.assignee_user_id, o.stage_id FROM app.contacts c
      JOIN app.opportunities o ON o.contact_id=c.id JOIN app.tasks t ON t.opportunity_id=o.id
      JOIN app.activities a ON a.opportunity_id=o.id AND a.activity_type='crm.lead.created' WHERE c.workspace_id=$1`, [workspaceId]);
    assert.equal(lead.rowCount, 1);
    assert.equal(lead.rows[0].source, 'hnh:website');
    assert.equal(lead.rows[0].actor_user_id, actorUserId);
    assert.equal(lead.rows[0].assignee_user_id, ownerUserId);
    assert.equal(lead.rows[0].stage_id, stageId);
    assert.match(lead.rows[0].description, /hellonewhome.co.uk\/admin\/leads\/17/);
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
