import assert from 'node:assert/strict';
import test from 'node:test';
import { randomUUID } from 'node:crypto';
import { Client, type Pool } from 'pg';
import { assertDisposableTestDatabase, testDatabaseSkipReason } from './database-helper.js';
import { GroupHqInboxCrmService, InboxCrmError, createInboxCrmRunner, type InboxCrmConfig } from '../../src/integrations/group-hq-crm/inbox.js';
import { RecordingTestTransport, createStaffCrmRunner } from '../../src/integrations/group-hq-crm/staff.js';
import { requestDatabaseContext } from '../../src/db/rls.js';

/*
 * Two synthetic staff members work the same synthetic Prop Invest UK lead through the signed Group HQ CRM bridge, under
 * the real r72_web and r72_crm_command roles. Proves: each action is written under the person who did it; the lead owner
 * and the business sender the customer sees are separate fields; reassignment keeps earlier attribution; a brand the
 * person was not given is refused; revocation blocks new work at once while past work stays visible under their name;
 * opt-outs stay in force; a reply goes out from the business address the customer wrote to. Test transport only.
 */
test('named staff: attribution, reassignment, brand scope, revocation, opt-outs and reply sender under real roles',
  { skip: testDatabaseSkipReason() }, async () => {
    const url = process.env.TEST_DATABASE_URL!;
    assertDisposableTestDatabase(url);
    const seed = new Client({ connectionString: url }); await seed.connect();
    const suffix = randomUUID().slice(0, 8);
    const org = randomUUID(), piuk = randomUUID(), kp = randomUUID(), owner = randomUUID();
    const pipeline = { piuk: randomUUID(), kp: randomUUID() };
    const stage = { newP: randomUUID(), qualified: randomUUID(), won: randomUUID(), lost: randomUUID(), kpNew: randomUUID() };
    const founder = `founder-${suffix}@example.test`, alice = `alice-${suffix}@example.test`, bob = `bob-${suffix}@example.test`;
    const rolePool = (role: 'r72_web' | 'r72_crm_command') => ({ async connect() {
      const c = new Client({ connectionString: url }); await c.connect(); await c.query(`SET ROLE ${role}`);
      return { query: c.query.bind(c), release() { void c.end(); } };
    } }) as unknown as Pick<Pool, 'connect'>;
    const created: string[] = [];
    try {
      await seed.query('SET ROLE r72_owner');
      await seed.query("INSERT INTO app.organizations(id,name,slug,kind) VALUES($1,'Staff proof',$2,'direct_customer')", [org, `staff-${suffix}`]);
      await seed.query("INSERT INTO app.users(id,email,display_name,status) VALUES($1,$2,'Founder','active')", [owner, founder]);
      await seed.query("INSERT INTO app.workspaces(id,organization_id,name,slug) VALUES($1,$3,'Prop Invest UK proof','piuk-proof'),($2,$3,'KPUK proof','kp-proof')", [piuk, kp, org]);
      await seed.query("INSERT INTO app.organization_memberships(organization_id,user_id,role,status) VALUES($1,$2,'owner','active')", [org, owner]);
      await seed.query("INSERT INTO app.workspace_memberships(workspace_id,organization_id,user_id,role,status) VALUES($1,$3,$4,'owner','active'),($2,$3,$4,'owner','active')", [piuk, kp, org, owner]);
      await seed.query("INSERT INTO app.pipelines(id,workspace_id,name,slug,is_default) VALUES($1,$2,'Sales','sales',true),($3,$4,'Sales','sales',true)", [pipeline.piuk, piuk, pipeline.kp, kp]);
      await seed.query(`INSERT INTO app.pipeline_stages(id,workspace_id,pipeline_id,name,slug,position,stage_type,is_terminal) VALUES
        ($1,$5,$6,'New','new',1,'open',false),($2,$5,$6,'Qualified','qualified',2,'open',false),($3,$5,$6,'Won','won',3,'won',true),
        ($4,$5,$6,'Lost','lost',4,'lost',true),($7,$8,$9,'New','new',1,'open',false)`,
      [stage.newP, stage.qualified, stage.won, stage.lost, piuk, pipeline.piuk, stage.kpNew, kp, pipeline.kp]);
      // A synthetic lead in the shared queue (no owner), with an email and a mobile.
      const lead = randomUUID(), email = randomUUID(), phone = randomUUID(), deal = randomUUID(), kpLead = randomUUID();
      await seed.query("INSERT INTO app.contacts(id,workspace_id,display_name,source) VALUES($1,$2,'Synthetic Investor','proof')", [lead, piuk]);
      await seed.query(`INSERT INTO app.contact_points(id,workspace_id,contact_id,kind,value,normalized_value,is_primary) VALUES
        ($1,$3,$4,'email','investor-${suffix}@example.test','investor-${suffix}@example.test',true),($2,$3,$4,'phone','+447700900123','+447700900123',true)`,
      [email, phone, piuk, lead]);
      await seed.query("INSERT INTO app.opportunities(id,workspace_id,contact_id,pipeline_id,stage_id,name,status) VALUES($1,$2,$3,$4,$5,'Investor brief','open')",
        [deal, piuk, lead, pipeline.piuk, stage.newP]);
      await seed.query("INSERT INTO app.contacts(id,workspace_id,display_name) VALUES($1,$2,'KPUK synthetic lead')", [kpLead, kp]);

      const scope = (workspaceId: string, label: string, pipelineId: string, stageId: string) => ({ label, workspaceId, organizationId: org,
        ownerUserId: owner, pipelineId, stageId, actorEmails: [founder] });
      const config: InboxCrmConfig = { secret: 'test-only-secret-' + 'x'.repeat(32), scopes: {
        piuk: scope(piuk, 'Prop Invest UK', pipeline.piuk, stage.newP), kp: scope(kp, 'Key Properties UK', pipeline.kp, stage.kpNew) } };
      const transport = new RecordingTestTransport();
      const service = new GroupHqInboxCrmService(rolePool('r72_web'), createInboxCrmRunner(rolePool('r72_crm_command')), config,
        { staffRunner: createStaffCrmRunner(rolePool('r72_crm_command')), staffTransport: transport });
      const call = (actorEmail: string, brand: string, action: string, extra: Record<string, unknown> = {}) =>
        service.execute({ requestId: randomUUID(), actorEmail, brand, action, ...extra }) as Promise<Record<string, any>>;
      const refused = (promise: Promise<unknown>, status: number, code?: string) => assert.rejects(promise,
        e => e instanceof InboxCrmError && e.status === status && (code === undefined || e.code === code));
      const key = () => `k-${randomUUID()}`;

      // Before access is given, neither member of staff can read anything.
      await refused(call(alice, 'piuk', 'staffQueue'), 403, 'forbidden_scope');
      // The founder gives access and sets up the brand's business senders (owner controls).
      const a = await call(founder, 'piuk', 'staffGrant', { email: alice, displayName: 'Alice Staff' });
      const b = await call(founder, 'piuk', 'staffGrant', { email: bob, displayName: 'Bob Staff' });
      const aliceId = a.userId as string, bobId = b.userId as string;
      created.push(aliceId, bobId);
      await call(founder, 'kp', 'staffGrant', { email: alice, displayName: 'Alice Staff' });
      const hello = (await call(founder, 'piuk', 'senderSave', { channel: 'email', label: 'Prop Invest UK', address: 'hello@propinvest.example' })).senderId;
      const deals = (await call(founder, 'piuk', 'senderSave', { channel: 'email', label: 'Prop Invest UK Deals', address: 'deals@propinvest.example' })).senderId;
      const me = await call(alice, 'piuk', 'staffWhoAmI');
      assert.deepEqual({ id: me.actor.userId, role: me.actor.role, manage: me.actor.canManage, via: me.actor.via },
        { id: aliceId, role: 'sales', manage: false, via: 'membership' });
      // Staff cannot use owner controls, and cannot claim another person's id.
      await refused(call(bob, 'piuk', 'staffGrant', { email: `x-${suffix}@example.test` }), 403, 'owner_only');
      await refused(call(bob, 'piuk', 'senderSave', { channel: 'email', label: 'Mine', address: 'me@example.test' }), 403, 'owner_only');
      await refused(call(alice, 'piuk', 'staffNote', { actorUserId: bobId, contactId: lead, body: 'x', commandKey: key() }), 409, 'actor_mismatch');
      // Founder-only owner paths stay closed to staff.
      await refused(call(bob, 'piuk', 'leadrelayFeedStatus'), 403, 'owner_only');

      // The shared queue shows the unassigned lead to both.
      const queue = await call(bob, 'piuk', 'staffQueue', { view: 'unassigned' });
      assert.ok(queue.leads.some((l: any) => l.id === lead && l.owner === null));

      // Alice works the lead first: note (replay-safe), call, takes ownership, sends an email from the main sender.
      const noteKey = key();
      const note = await call(alice, 'piuk', 'staffNote', { contactId: lead, body: 'Interested in HMOs in Leeds', commandKey: noteKey });
      const noteAgain = await call(alice, 'piuk', 'staffNote', { contactId: lead, body: 'Interested in HMOs in Leeds', commandKey: noteKey });
      assert.equal(noteAgain.activityId, note.activityId); assert.equal(noteAgain.disposition, 'replayed');
      await call(alice, 'piuk', 'staffCall', { contactId: lead, outcome: 'connected', notes: 'Booked a follow-up', durationMinutes: 6, commandKey: key() });
      await call(alice, 'piuk', 'staffAssign', { contactId: lead, ownerUserId: aliceId, commandKey: key() });
      const sent = await call(alice, 'piuk', 'staffSend', { contactId: lead, pointId: email, senderId: hello, subject: 'Your brief',
        body: 'Here is the investor brief we discussed.', commandKey: key() });
      assert.equal(sent.status, 'test_delivered'); assert.equal(sent.senderAddress, 'hello@propinvest.example');
      assert.deepEqual(transport.delivered.map(m => [m.from, m.to]), [['hello@propinvest.example', `investor-${suffix}@example.test`]]);

      // The customer writes back to the deals address (test inbound rail).
      const inbound = await (createStaffCrmRunner(rolePool('r72_crm_command'))).run(
        requestDatabaseContext({ workspaceId: piuk, userId: bobId, requestId: randomUUID() }), async tx =>
          (await tx.query<{ message_id: string }>('SELECT * FROM app_private.ghq_message_test_inbound($1,$2,$3,$4)',
            [deals, email, 'Yes please, can we talk Thursday?', 'test-inbound-1'])).rows[0]!.message_id);

      // Bob takes over: reassigns to himself, replies (the reply must leave from the deals address), moves the deal,
      // books the appointment, and closes the sale.
      await call(bob, 'piuk', 'staffAssign', { contactId: lead, ownerUserId: bobId, commandKey: key() });
      await refused(call(bob, 'piuk', 'staffSend', { contactId: lead, senderId: hello, inReplyToMessageId: inbound, body: 'x', commandKey: key() }),
        409, 'sender_mismatch');
      const reply = await call(bob, 'piuk', 'staffSend', { contactId: lead, inReplyToMessageId: inbound, body: 'Thursday 10am works.', commandKey: key() });
      assert.equal(reply.senderId, deals); assert.equal(reply.senderAddress, 'deals@propinvest.example'); assert.equal(reply.status, 'test_delivered');
      assert.equal(transport.delivered.at(-1)!.from, 'deals@propinvest.example');
      let view = await call(bob, 'piuk', 'staffLead', { contactId: lead });
      const opp = view.opportunities[0];
      const moved = await call(bob, 'piuk', 'staffMoveStage', { opportunityId: opp.id, stageId: stage.qualified,
        expectedRowVersion: opp.rowVersion, note: 'Qualified on call', commandKey: key() });
      await call(bob, 'piuk', 'staffAppointment', { contactId: lead, opportunityId: opp.id, startsAt: '2026-12-10T10:00:00Z',
        durationMinutes: 45, location: 'Video call', commandKey: key() });
      await call(bob, 'piuk', 'staffMoveStage', { opportunityId: opp.id, stageId: stage.won, expectedRowVersion: moved.rowVersion, commandKey: key() });
      await call(bob, 'piuk', 'staffUpdateContact', { contactId: lead, companyName: 'Synthetic Holdings Ltd', commandKey: key() });

      // The timeline names each person, keeps owner and sender apart, and keeps Alice's work after the reassignment.
      view = await call(alice, 'piuk', 'staffLead', { contactId: lead });
      assert.equal(view.contact.owner.userId, bobId); assert.equal(view.contact.owner.name, 'Bob Staff');
      const by = (type: string) => view.timeline.filter((t: any) => t.type === type);
      assert.equal(by('crm.note.added')[0].actor.name, 'Alice Staff');
      assert.equal(by('crm.call.logged')[0].actor.name, 'Alice Staff');
      const assigned = by('crm.contact.assigned');
      assert.deepEqual(assigned.map((t: any) => [t.actor.name, t.owner.from?.name ?? null, t.owner.to.name]),
        [['Bob Staff', 'Alice Staff', 'Bob Staff'], ['Alice Staff', null, 'Alice Staff']]);
      const queued = by('crm.message.queued');
      assert.deepEqual(queued.map((t: any) => [t.actor.name, t.sender.address, t.delivery.status]),
        [['Bob Staff', 'deals@propinvest.example', 'test_delivered'], ['Alice Staff', 'hello@propinvest.example', 'test_delivered']]);
      assert.equal(by('crm.message.received')[0].actor.kind, 'webhook');
      assert.equal(by('crm.message.received')[0].sender.address, 'deals@propinvest.example');
      assert.deepEqual(by('crm.opportunity.stage_changed').map((t: any) => [t.actor.name, t.details.status]),
        [['Bob Staff', 'won'], ['Bob Staff', 'open']]);
      assert.equal(by('crm.appointment.booked')[0].actor.name, 'Bob Staff');
      assert.equal(view.tasks.find((t: any) => t.title.startsWith('Appointment'))?.assignee.name, 'Bob Staff');
      // The database rows agree: actor, owner and sender are three different facts.
      const rows = await seed.query(`SELECT activity_type, actor_user_id FROM app.activities WHERE workspace_id=$1 AND contact_id=$2 AND actor_kind='user'`, [piuk, lead]);
      assert.ok(rows.rows.every(r => r.actor_user_id === aliceId || r.actor_user_id === bobId), 'no staff work is written under the owner');
      assert.ok(!rows.rows.some(r => r.actor_user_id === owner));
      const messages = await seed.query('SELECT queued_by_user_id, sender_id, direction FROM app_private.ghq_crm_messages WHERE workspace_id=$1 ORDER BY created_at', [piuk]);
      assert.deepEqual(messages.rows.map(r => [r.direction, r.queued_by_user_id, r.sender_id]),
        [['outbound', aliceId, hello], ['inbound', null, deals], ['outbound', bobId, deals]]);

      // Brand scope: Bob was never given KPUK; Alice was.
      await refused(call(bob, 'kp', 'staffQueue'), 403, 'forbidden_scope');
      await refused(call(bob, 'kp', 'staffNote', { contactId: kpLead, body: 'x', commandKey: key() }), 403, 'forbidden_scope');
      assert.ok((await call(alice, 'kp', 'staffQueue')).leads.some((l: any) => l.id === kpLead));
      // A contact from another brand cannot be reached through this brand.
      await refused(call(alice, 'piuk', 'staffNote', { contactId: kpLead, body: 'x', commandKey: key() }), 404, 'contact_not_found');

      // Opt-outs stay in force: an opted-out email and an SMS suppression both refuse a send.
      await seed.query("UPDATE app.contact_points SET consent_status='opted_out' WHERE id=$1", [email]);
      await refused(call(bob, 'piuk', 'staffSend', { contactId: lead, pointId: email, senderId: hello, body: 'x', commandKey: key() }), 409, 'opted_out');
      await refused(call(bob, 'piuk', 'staffSend', { contactId: lead, inReplyToMessageId: inbound, body: 'again', commandKey: key() }), 409, 'opted_out');
      const smsSender = (await call(founder, 'piuk', 'senderSave', { channel: 'sms', label: 'PIUK SMS', address: '+447700900999' })).senderId;
      await seed.query(`INSERT INTO app.communication_suppression_events(workspace_id,contact_id,contact_point_id,channel,state,reason,source,actor_kind,occurred_at)
        VALUES($1,$2,$3,'sms','suppressed','recipient_stop','proof','system',clock_timestamp())`, [piuk, lead, phone]);
      await refused(call(bob, 'piuk', 'staffSend', { contactId: lead, pointId: phone, senderId: smsSender, body: 'x', commandKey: key() }), 409, 'opted_out');
      // A disabled sender cannot be used.
      await call(founder, 'piuk', 'senderSetStatus', { senderId: deals, status: 'disabled' });
      assert.ok(!(await call(bob, 'piuk', 'staffSenders')).senders.some((s: any) => s.id === deals));
      assert.equal(transport.delivered.length, 2, 'nothing refused reached the transport');

      // Revocation: Alice loses Prop Invest UK. New work and reads are refused at once; her history stays, named.
      const revoked = await call(founder, 'piuk', 'staffRevoke', { email: alice });
      assert.equal(revoked.status, 'revoked');
      await refused(call(alice, 'piuk', 'staffNote', { contactId: lead, body: 'after revocation', commandKey: key() }), 403, 'forbidden_scope');
      await refused(call(alice, 'piuk', 'staffLead', { contactId: lead }), 403, 'forbidden_scope');
      assert.ok((await call(alice, 'kp', 'staffQueue')).leads.length >= 1, 'her other brand is unaffected');
      const after = await call(founder, 'piuk', 'staffLead', { contactId: lead });
      const aliceNote = after.timeline.find((t: any) => t.type === 'crm.note.added');
      assert.deepEqual([aliceNote.actor.name, aliceNote.actor.status], ['Alice Staff', 'revoked']);
      assert.ok(!after.members.some((m: any) => m.userId === aliceId), 'a revoked person is not offered as an assignee');
      await refused(call(bob, 'piuk', 'staffAssign', { contactId: lead, ownerUserId: aliceId, commandKey: key() }), 409, 'assignee_unavailable');
      const team = await call(founder, 'piuk', 'staffTeam');
      assert.deepEqual(team.members.filter((m: any) => m.userId === aliceId).map((m: any) => [m.status, m.email]), [['revoked', alice]]);

      // The founder's activity view: by person, brand and date.
      const since = new Date(Date.now() - 86_400_000).toISOString(), until = new Date(Date.now() + 86_400_000).toISOString();
      const report = await call(founder, 'piuk', 'staffActivity', { from: since, to: until });
      const total = (id: string) => report.totals.find((t: any) => t.actor.userId === id);
      assert.deepEqual({ outreach: total(aliceId).outreach, calls: total(aliceId).calls, messages: total(aliceId).messages, notes: total(aliceId).notes },
        { outreach: 2, calls: 1, messages: 1, notes: 1 });
      assert.deepEqual({ messages: total(bobId).messages, appointments: total(bobId).appointments, progressed: total(bobId).dealsProgressed,
        closed: total(bobId).salesClosed, assignments: total(bobId).assignments }, { messages: 1, appointments: 1, progressed: 1, closed: 1, assignments: 1 });
      assert.equal(total(aliceId).actor.status, 'revoked');
      const onlyBob = await call(founder, 'piuk', 'staffActivity', { from: since, to: until, staffUserId: bobId });
      assert.ok(onlyBob.items.length > 0 && onlyBob.items.every((i: any) => i.actor.userId === bobId));
      const empty = await call(founder, 'piuk', 'staffActivity', { from: '2020-01-01T00:00:00Z', to: '2020-02-01T00:00:00Z' });
      assert.equal(empty.items.length, 0);
      // Staff see only their own activity, whatever they ask for.
      const bobsOwn = await call(bob, 'piuk', 'staffActivity', { from: since, to: until, staffUserId: aliceId });
      assert.ok(bobsOwn.items.every((i: any) => i.actor.userId === bobId));
    } finally {
      try {
        await seed.query('SET ROLE r72_owner');
        await seed.query('DELETE FROM app_private.ghq_crm_messages WHERE workspace_id=ANY($1::uuid[])', [[piuk, kp]]);
        await seed.query('DELETE FROM app_private.ghq_crm_senders WHERE workspace_id=ANY($1::uuid[])', [[piuk, kp]]);
        for (const table of ['communication_suppression_events', 'activities', 'opportunity_stage_history', 'tasks', 'opportunities', 'contact_points',
          'contacts', 'command_receipts', 'outbox_events', 'pipeline_stages', 'pipelines', 'workspace_memberships'])
          await seed.query(`DELETE FROM app.${table} WHERE workspace_id=ANY($1::uuid[])`, [[piuk, kp]]);
        await seed.query('DELETE FROM app.organization_memberships WHERE organization_id=$1', [org]);
        await seed.query('DELETE FROM app.workspaces WHERE organization_id=$1', [org]);
        await seed.query('DELETE FROM app.organizations WHERE id=$1', [org]);
        await seed.query('DELETE FROM app.users WHERE id=ANY($1::uuid[])', [[owner, ...created]]);
      } finally { await seed.end(); }
    }
  });
