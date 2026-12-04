import assert from 'node:assert/strict';
import { createHmac, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import test from 'node:test';
import { Client, type Pool } from 'pg';
import { createPgCrmTransactionRunner } from '../../src/crm-pg/repository.js';
import { loadInboxCrmConfig } from '../../src/integrations/group-hq-crm/inbox.js';
import { createHtoIntake, HTO_INTAKE_PATH, loadHtoIntakeConfig } from '../../src/integrations/hto/intake.js';
import { createApp, type AppDeps } from '../../src/server/app.js';
import { assertDisposableTestDatabase, testDatabaseSkipReason } from './database-helper.js';

test('Help the Orphans intake isolates its CRM, separates permission and records a paid checkout once', { skip: testDatabaseSkipReason() }, async () => {
  const url = process.env.TEST_DATABASE_URL!;
  assertDisposableTestDatabase(url);
  const [organizationId, workspaceId, ownerUserId, actorUserId, pipelineId, stageId, donationStageId] =
    Array.from({ length: 7 }, () => randomUUID()) as [string, string, string, string, string, string, string];
  const hto = { label: 'Help the Orphans', organizationId, workspaceId, ownerUserId, pipelineId, stageId,
    actorEmails: ['owner@example.test'] };
  const secret = 'hto-site-test-' + 'a'.repeat(32);
  const inboxSecret = 'group-hq-test-' + 'b'.repeat(32);
  const env = { R72_HTO_INTAKE_SECRET: secret, R72_HTO_INTAKE_ACTOR_USER_ID: actorUserId,
    R72_HTO_DONATION_STAGE_ID: donationStageId, R72_GROUP_HQ_INBOX_SECRET: inboxSecret,
    R72_GROUP_HQ_HTO_INBOX_SCOPE: JSON.stringify(hto),
    R72_GROUP_HQ_INBOX_SCOPES: JSON.stringify({ pp: { ...hto, workspaceId: randomUUID() } }) };
  const inbox = loadInboxCrmConfig(env)!;
  assert.deepEqual(inbox.scopes.hto, hto);
  assert.notEqual(inbox.scopes.pp?.workspaceId, hto.workspaceId);
  assert.throws(() => loadHtoIntakeConfig({ ...env, R72_HTO_INTAKE_SECRET: inboxSecret }, inbox));

  const seed = new Client({ connectionString: url });
  await seed.connect();
  const commandPool = { async connect() {
    const client = new Client({ connectionString: url });
    await client.connect();
    await client.query('SET ROLE r72_crm_command');
    return { query: client.query.bind(client), release() { void client.end(); } };
  } } as unknown as Pick<Pool, 'connect'>;
  const htoIntake = createHtoIntake(loadHtoIntakeConfig(env, inbox)!, createPgCrmTransactionRunner(commandPool));
  const server = createServer(createApp({ htoIntake, cfg: { dataDir: '/tmp/unused' } as AppDeps['cfg'],
    stripe: {} as AppDeps['stripe'], orders: {} as AppDeps['orders'], now: () => new Date().toISOString(), kickPipeline: () => 'unused' }));
  try {
    await seed.query('SET ROLE r72_owner');
    await seed.query("INSERT INTO app.organizations(id,name,slug,kind) VALUES($1,'Help the Orphans test',$2,'direct_customer')", [organizationId, `hto-${organizationId}`]);
    await seed.query("INSERT INTO app.workspaces(id,organization_id,name,slug) VALUES($1,$2,'Help the Orphans test','hto')", [workspaceId, organizationId]);
    await seed.query("INSERT INTO app.users(id,email,status) VALUES($1,$2,'active'),($3,$4,'active')",
      [ownerUserId, `owner-${ownerUserId}@example.test`, actorUserId, `actor-${actorUserId}@example.test`]);
    await seed.query("INSERT INTO app.workspace_memberships(workspace_id,organization_id,user_id,role,status) VALUES($1,$2,$3,'owner','active'),($1,$2,$4,'sales','active')",
      [workspaceId, organizationId, ownerUserId, actorUserId]);
    await seed.query("INSERT INTO app.pipelines(id,workspace_id,name,slug,is_default) VALUES($1,$2,'Fundraising','fundraising',true)", [pipelineId, workspaceId]);
    await seed.query(`INSERT INTO app.pipeline_stages(id,workspace_id,pipeline_id,name,slug,position,stage_type)
      VALUES($1,$2,$3,'New supporter','new',1,'open'),($4,$2,$3,'Donation received','received',2,'open')`,
    [stageId, workspaceId, pipelineId, donationStageId]);
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');

    const supporter = { type: 'supporter', email: 'Donor@Example.test', consentVersion: 'hto-website-v1' };
    const donation = { type: 'donation', email: 'Donor@Example.test', name: 'Example Donor', frequency: 'monthly',
      checkoutId: 'cs_live_Synthetic1', amountPence: 1000, receivedAt: '2026-11-20T09:15:00.000Z' };
    const post = (event: object, key = secret, delay = 0) => {
      const body = JSON.stringify(event);
      const stamp = String(Math.floor(Date.now() / 1000) - delay);
      const signature = createHmac('sha256', key).update(`${stamp}\nPOST\n${HTO_INTAKE_PATH}\n${body}`).digest('hex');
      return fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}${HTO_INTAKE_PATH}`, { method: 'POST', body,
        headers: { 'X-HTO-Timestamp': stamp, 'X-HTO-Signature': signature } });
    };
    assert.equal((await post(supporter, inboxSecret)).status, 401);
    assert.equal((await post(supporter, secret, 301)).status, 401);
    assert.equal((await post({ ...supporter, consentVersion: 'unknown' })).status, 400);
    assert.equal((await post({ ...donation, checkoutId: 'cs_test_Synthetic1' })).status, 400);
    for (const event of [supporter, { ...supporter, type: 'fundraising' }, donation]) {
      assert.deepEqual(await (await post(event)).json(), { status: 'accepted', disposition: 'applied' });
      assert.deepEqual(await (await post(event)).json(), { status: 'accepted', disposition: 'replayed' });
    }
    assert.equal((await post({ ...donation, amountPence: 2500 })).status, 409);

    const points = await seed.query('SELECT normalized_value, consent_status FROM app.contact_points WHERE workspace_id=$1', [workspaceId]);
    assert.deepEqual(points.rows, [{ normalized_value: 'donor@example.test', consent_status: 'unknown' }]);
    const records = (await seed.query(`SELECT a.actor_user_id, t.title, t.description, o.stage_id, o.value_minor
      FROM app.opportunities o JOIN app.activities a ON a.opportunity_id=o.id AND a.activity_type='crm.lead.created'
      LEFT JOIN app.tasks t ON t.opportunity_id=o.id WHERE o.workspace_id=$1`, [workspaceId])).rows;
    assert.equal(records.length, 3);
    assert.ok(records.every(row => row.actor_user_id === actorUserId));
    assert.equal(records.filter(row => row.stage_id === stageId).length, 2);
    assert.ok(records.some(row => row.title === 'Follow up donation enquiry' && row.description.includes('hto-website-v1')));
    const gift = records.find(row => row.stage_id === donationStageId);
    assert.equal(gift.title, 'Thank donor for their gift');
    assert.equal(Number(gift.value_minor), 1000);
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
