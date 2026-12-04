import assert from 'node:assert/strict';
import test from 'node:test';
import { randomUUID } from 'node:crypto';
import { Client, type Pool } from 'pg';
import { assertDisposableTestDatabase, testDatabaseSkipReason } from './database-helper.js';
import { GroupHqInboxCrmService, InboxCrmError, createInboxCrmRunner, type InboxCrmConfig } from '../../src/integrations/group-hq-crm/inbox.js';
import { RecordingTestTransport, createStaffCrmRunner } from '../../src/integrations/group-hq-crm/staff.js';
import { requestDatabaseContext } from '../../src/db/rls.js';
import { CrmCommandService, createPgCrmReadService, createPgCrmTransactionRunner } from '../../src/crm-pg/index.js';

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

      const crm = new CrmCommandService({ transactionRunner: createPgCrmTransactionRunner(rolePool('r72_crm_command')) });
      const read = createPgCrmReadService(rolePool('r72_web'));
      const context = requestDatabaseContext({ workspaceId: piuk, userId: bobId, requestId: key() });
      const card = { contactId: lead, opportunityId: deal, commandKey: key() };
      const conversation = { ...card, channel: 'phone', notes: 'Agreed the next step on the phone' };
      assert.equal((await crm.logContactActivity(context, conversation)).disposition, 'applied');
      assert.equal((await crm.logContactActivity(context, conversation)).disposition, 'replayed');
      await crm.createTask(context, { ...card, title: 'Review the brief', assigneeUserId: owner });
      await assert.rejects(crm.createTask(context, { ...card, commandKey: key(), title: 'Cannot assign', assigneeUserId: aliceId }));
      const history = await read.loadContactActivity(context, lead);
      assert.equal(history.filter(entry => entry.notes === conversation.notes && entry.actorName === 'Bob Staff').length, 1);
      assert.ok(history.some(entry => entry.subject === 'Task added · Review the brief' && entry.actorName === 'Bob Staff' && entry.assigneeName === 'Founder'));
      assert.ok(history.some(entry => entry.notes === 'Here is the investor brief we discussed.' && entry.actorName === 'Alice Staff'));
      assert.deepEqual(await read.loadContactActivity(context, kpLead), []);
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

/*
 * KPUK staff desk with outbound messaging off: the brand's EXISTING CRM contacts (made before any staff login, with the
 * founder's own note, deal and task already on them) are worked by two synthetic staff members through the signed bridge
 * under the real roles, with no staff transport and no sender, so nothing can leave. Proves brand access, assignment,
 * stage moves, notes and logged calls, each named; that revocation blocks every new action at once while the revoked
 * person's history stays visible and named to the founder and to the colleague who carries on.
 */
test('KPUK staff desk on existing CRM contacts with outbound messaging off: access, assignment, stages, notes, calls, revocation',
  { skip: testDatabaseSkipReason() }, async () => {
    const url = process.env.TEST_DATABASE_URL!;
    assertDisposableTestDatabase(url);
    const seed = new Client({ connectionString: url }); await seed.connect();
    const suffix = randomUUID().slice(0, 8);
    const org = randomUUID(), kp = randomUUID(), piuk = randomUUID(), owner = randomUUID();
    const pipeline = { kp: randomUUID(), piuk: randomUUID() };
    const stage = { enquiry: randomUUID(), viewing: randomUUID(), offer: randomUUID(), let: randomUUID(), piukNew: randomUUID() };
    const founder = `founder-${suffix}@example.test`, alice = `alice-${suffix}@example.test`, bob = `bob-${suffix}@example.test`;
    const rolePool = (role: 'r72_web' | 'r72_crm_command') => ({ async connect() {
      const c = new Client({ connectionString: url }); await c.connect(); await c.query(`SET ROLE ${role}`);
      return { query: c.query.bind(c), release() { void c.end(); } };
    } }) as unknown as Pick<Pool, 'connect'>;
    const created: string[] = [];
    try {
      await seed.query('SET ROLE r72_owner');
      await seed.query("INSERT INTO app.organizations(id,name,slug,kind) VALUES($1,'KPUK desk proof',$2,'direct_customer')", [org, `kpdesk-${suffix}`]);
      await seed.query("INSERT INTO app.users(id,email,display_name,status) VALUES($1,$2,'Founder','active')", [owner, founder]);
      await seed.query("INSERT INTO app.workspaces(id,organization_id,name,slug) VALUES($1,$3,'KPUK desk proof','kp-desk-proof'),($2,$3,'PIUK desk proof','piuk-desk-proof')", [kp, piuk, org]);
      await seed.query("INSERT INTO app.organization_memberships(organization_id,user_id,role,status) VALUES($1,$2,'owner','active')", [org, owner]);
      await seed.query("INSERT INTO app.workspace_memberships(workspace_id,organization_id,user_id,role,status) VALUES($1,$3,$4,'owner','active'),($2,$3,$4,'owner','active')", [kp, piuk, org, owner]);
      await seed.query("INSERT INTO app.pipelines(id,workspace_id,name,slug,is_default) VALUES($1,$2,'Lettings','lettings',true),($3,$4,'Sales','sales',true)", [pipeline.kp, kp, pipeline.piuk, piuk]);
      await seed.query(`INSERT INTO app.pipeline_stages(id,workspace_id,pipeline_id,name,slug,position,stage_type,is_terminal) VALUES
        ($1,$5,$6,'Enquiry','enquiry',1,'open',false),($2,$5,$6,'Viewing booked','viewing',2,'open',false),($3,$5,$6,'Offer','offer',3,'open',false),
        ($4,$5,$6,'Let agreed','let',4,'won',true),($7,$8,$9,'New','new',1,'open',false)`,
      [stage.enquiry, stage.viewing, stage.offer, stage.let, kp, pipeline.kp, stage.piukNew, piuk, pipeline.piuk]);

      // KPUK's existing CRM, as it stands before any staff login: a landlord the founder owns (with the founder's note,
      // an open deal and a follow-up task) and an unassigned tenant enquiry. A PIUK contact sits in the other brand.
      const landlord = randomUUID(), tenant = randomUUID(), piukLead = randomUUID(), deal = randomUUID(), task = randomUUID(), oldNote = randomUUID();
      await seed.query(`INSERT INTO app.contacts(id,workspace_id,display_name,owner_user_id,source,created_at,updated_at) VALUES
        ($1,$3,'Synthetic Landlord',$4,'website',now()-interval '30 days',now()-interval '30 days'),($2,$3,'Synthetic Tenant',NULL,'rightmove',now()-interval '2 days',now()-interval '2 days')`,
      [landlord, tenant, kp, owner]);
      await seed.query(`INSERT INTO app.contact_points(id,workspace_id,contact_id,kind,value,normalized_value,is_primary) VALUES
        ($1,$3,$4,'email','landlord-${suffix}@example.test','landlord-${suffix}@example.test',true),($2,$3,$4,'phone','+447700900456','+447700900456',true)`,
      [randomUUID(), randomUUID(), kp, landlord]);
      await seed.query(`INSERT INTO app.opportunities(id,workspace_id,contact_id,pipeline_id,stage_id,name,status,owner_user_id)
        VALUES($1,$2,$3,$4,$5,'2-bed let, Leeds','open',$6)`, [deal, kp, landlord, pipeline.kp, stage.enquiry, owner]);
      await seed.query(`INSERT INTO app.tasks(id,workspace_id,contact_id,opportunity_id,title,assignee_user_id,status,due_at)
        VALUES($1,$2,$3,$4,'Send the landlord pack',$5,'open',now()+interval '1 day')`, [task, kp, landlord, deal, owner]);
      await seed.query(`INSERT INTO app.activities(id,workspace_id,contact_id,activity_type,channel,actor_kind,actor_user_id,subject,body,occurred_at)
        VALUES($1,$2,$3,'crm.note.added','crm','user',$4,'Note','Owns three flats in Leeds',now()-interval '29 days')`, [oldNote, kp, landlord, owner]);
      await seed.query("INSERT INTO app.contacts(id,workspace_id,display_name) VALUES($1,$2,'PIUK synthetic lead')", [piukLead, piuk]);

      const scope = (workspaceId: string, label: string, pipelineId: string, stageId: string) => ({ label, workspaceId, organizationId: org,
        ownerUserId: owner, pipelineId, stageId, actorEmails: [founder] });
      const config: InboxCrmConfig = { secret: 'test-only-secret-' + 'x'.repeat(32), scopes: {
        kp: scope(kp, 'Key Properties UK', pipeline.kp, stage.enquiry), piuk: scope(piuk, 'Prop Invest UK', pipeline.piuk, stage.piukNew) } };
      // Outbound messaging off: no staff transport at all.
      const service = new GroupHqInboxCrmService(rolePool('r72_web'), createInboxCrmRunner(rolePool('r72_crm_command')), config,
        { staffRunner: createStaffCrmRunner(rolePool('r72_crm_command')) });
      const call = (actorEmail: string, brand: string, action: string, extra: Record<string, unknown> = {}) =>
        service.execute({ requestId: randomUUID(), actorEmail, brand, action, ...extra }) as Promise<Record<string, any>>;
      const refused = (promise: Promise<unknown>, status: number, code?: string) => assert.rejects(promise,
        e => e instanceof InboxCrmError && e.status === status && (code === undefined || e.code === code));
      const key = () => `k-${randomUUID()}`;

      // Brand access: nothing before a grant; KPUK only after it.
      await refused(call(alice, 'kp', 'staffQueue'), 403, 'forbidden_scope');
      const a = await call(founder, 'kp', 'staffGrant', { email: alice, displayName: 'Alice Staff' });
      const b = await call(founder, 'kp', 'staffGrant', { email: bob, displayName: 'Bob Staff' });
      const aliceId = a.userId as string, bobId = b.userId as string;
      created.push(aliceId, bobId);
      await refused(call(alice, 'piuk', 'staffQueue'), 403, 'forbidden_scope');
      await refused(call(bob, 'piuk', 'staffLead', { contactId: piukLead }), 403, 'forbidden_scope');
      await refused(call(alice, 'kp', 'staffNote', { contactId: piukLead, body: 'x', commandKey: key() }), 404, 'contact_not_found');
      await refused(call(alice, 'kp', 'staffGrant', { email: `x-${suffix}@example.test` }), 403, 'owner_only');

      // The existing contacts are on the desk as they were: owner, deal, task and the founder's earlier note.
      const all = (await call(alice, 'kp', 'staffQueue')).leads.map((l: any) => l.id);
      assert.ok(all.includes(landlord) && all.includes(tenant) && !all.includes(piukLead));
      assert.deepEqual((await call(bob, 'kp', 'staffQueue', { view: 'unassigned' })).leads.map((l: any) => l.id), [tenant]);
      const board = await call(alice, 'kp', 'staffPipeline');
      assert.equal(board.pipelineId, pipeline.kp);
      assert.deepEqual(board.stages.map((s: any) => s.id), [stage.enquiry, stage.viewing, stage.offer, stage.let]);
      assert.deepEqual(board.cards.map((c: any) => [c.id, c.contactId, c.stageId]), [[deal, landlord, stage.enquiry]]);
      assert.equal(board.cards[0].nextTask.title, 'Send the landlord pack');
      assert.deepEqual((await call(alice, 'kp', 'staffPipeline', { view: 'mine' })).cards, []);
      await refused(call(alice, 'piuk', 'staffPipeline'), 403, 'forbidden_scope');
      await refused(call(alice, 'kp', 'staffPipeline', { pipelineId: pipeline.piuk }), 404, 'not_found');
      let view = await call(alice, 'kp', 'staffLead', { contactId: landlord });
      assert.deepEqual([view.contact.owner.name, view.contact.source], ['Founder', 'website']);
      assert.deepEqual(view.opportunities.map((o: any) => [o.id, o.stageId]), [[deal, stage.enquiry]]);
      assert.deepEqual(view.tasks.map((t: any) => [t.id, t.assignee.name]), [[task, 'Founder']]);
      assert.deepEqual(view.timeline.map((t: any) => [t.id, t.actor.name]), [[oldNote, 'Founder']]);

      // Messaging is off: no business sender, so there is nothing to send from, and a send is refused.
      assert.deepEqual((await call(alice, 'kp', 'staffSenders')).senders, []);
      await refused(call(alice, 'kp', 'staffSend', { contactId: landlord, pointId: view.points[0].id, senderId: randomUUID(), body: 'x', commandKey: key() }), 409, 'sender_unavailable');

      // Alice works the landlord: note (replay-safe), a call with no answer, takes it from the founder, books the viewing stage.
      const noteKey = key();
      const n1 = await call(alice, 'kp', 'staffNote', { contactId: landlord, body: 'Wants a fully managed service', commandKey: noteKey });
      const n2 = await call(alice, 'kp', 'staffNote', { contactId: landlord, body: 'Wants a fully managed service', commandKey: noteKey });
      assert.equal(n2.activityId, n1.activityId);
      await call(alice, 'kp', 'staffCall', { contactId: landlord, outcome: 'no_answer', durationMinutes: 0, commandKey: key() });
      await call(alice, 'kp', 'staffAssign', { contactId: landlord, ownerUserId: aliceId, commandKey: key() });
      view = await call(alice, 'kp', 'staffLead', { contactId: landlord });
      const v1 = await call(alice, 'kp', 'staffMoveStage', { opportunityId: deal, stageId: stage.viewing, expectedRowVersion: view.opportunities[0].rowVersion,
        note: 'Viewing on Friday', commandKey: key() });
      const movedBoard = await call(alice, 'kp', 'staffPipeline', { view: 'mine' });
      assert.deepEqual(movedBoard.cards.map((c: any) => [c.id, c.stageId, c.rowVersion]), [[deal, stage.viewing, v1.rowVersion]]);
      // A stale version (Alice's earlier read) cannot overwrite a newer move.
      await refused(call(bob, 'kp', 'staffMoveStage', { opportunityId: deal, stageId: stage.let, expectedRowVersion: view.opportunities[0].rowVersion, commandKey: key() }),
        409, 'stale_record');
      // Alice also picks up the unassigned tenant enquiry.
      await call(alice, 'kp', 'staffAssign', { contactId: tenant, ownerUserId: aliceId, commandKey: key() });
      await call(alice, 'kp', 'staffNote', { contactId: tenant, body: 'Looking from January', commandKey: key() });
      assert.deepEqual((await call(alice, 'kp', 'staffQueue', { view: 'mine' })).leads.map((l: any) => l.id).sort(), [landlord, tenant].sort());

      // Bob takes the landlord over, calls back, notes and moves the deal to Offer.
      await call(bob, 'kp', 'staffAssign', { contactId: landlord, ownerUserId: bobId, commandKey: key() });
      await call(bob, 'kp', 'staffCall', { contactId: landlord, outcome: 'connected', notes: 'Agreed fees', durationMinutes: 12, commandKey: key() });
      await call(bob, 'kp', 'staffNote', { contactId: landlord, body: 'Offer at asking', commandKey: key() });
      // Taking the contact over also moved the deal's owner, so Bob moves it from a fresh read, not Alice's version.
      await refused(call(bob, 'kp', 'staffMoveStage', { opportunityId: deal, stageId: stage.offer, expectedRowVersion: v1.rowVersion, commandKey: key() }), 409, 'stale_record');
      const fresh = (await call(bob, 'kp', 'staffLead', { contactId: landlord })).opportunities[0];
      await call(bob, 'kp', 'staffMoveStage', { opportunityId: deal, stageId: stage.offer, expectedRowVersion: fresh.rowVersion, commandKey: key() });

      // Each action is named on the timeline; the founder's earlier note stays the founder's.
      view = await call(bob, 'kp', 'staffLead', { contactId: landlord });
      assert.deepEqual([view.contact.owner.name, view.opportunities[0].stageId, view.opportunities[0].owner.name], ['Bob Staff', stage.offer, 'Bob Staff']);
      const by = (type: string) => view.timeline.filter((t: any) => t.type === type);
      assert.deepEqual(by('crm.note.added').map((t: any) => [t.actor.name, t.body]),
        [['Bob Staff', 'Offer at asking'], ['Alice Staff', 'Wants a fully managed service'], ['Founder', 'Owns three flats in Leeds']]);
      assert.deepEqual(by('crm.call.logged').map((t: any) => [t.actor.name, t.details.outcome]), [['Bob Staff', 'connected'], ['Alice Staff', 'no_answer']]);
      assert.deepEqual(by('crm.contact.assigned').map((t: any) => [t.actor.name, t.owner.from?.name ?? null, t.owner.to.name]),
        [['Bob Staff', 'Alice Staff', 'Bob Staff'], ['Alice Staff', 'Founder', 'Alice Staff']]);
      assert.deepEqual(by('crm.opportunity.stage_changed').map((t: any) => [t.actor.name, t.details.toStageId]), [['Bob Staff', stage.offer], ['Alice Staff', stage.viewing]]);
      const rows = await seed.query(`SELECT actor_user_id, count(*)::int AS n FROM app.activities WHERE workspace_id=$1 AND actor_kind='user' GROUP BY 1`, [kp]);
      const count = (id: string) => rows.rows.find(r => r.actor_user_id === id)?.n ?? 0;
      assert.deepEqual([count(owner), count(aliceId), count(bobId)], [1, 6, 4]);
      const history = await seed.query('SELECT changed_by_user_id FROM app.opportunity_stage_history WHERE workspace_id=$1 AND opportunity_id=$2 ORDER BY changed_at', [kp, deal]);
      assert.deepEqual(history.rows.map(r => r.changed_by_user_id), [aliceId, bobId]);

      // Revocation: Alice loses KPUK while she still owns the tenant. Every new action is refused at once.
      assert.equal((await call(founder, 'kp', 'staffRevoke', { email: alice })).status, 'revoked');
      await refused(call(alice, 'kp', 'staffQueue'), 403, 'forbidden_scope');
      await refused(call(alice, 'kp', 'staffLead', { contactId: tenant }), 403, 'forbidden_scope');
      await refused(call(alice, 'kp', 'staffNote', { contactId: tenant, body: 'after revocation', commandKey: key() }), 403, 'forbidden_scope');
      await refused(call(alice, 'kp', 'staffCall', { contactId: tenant, outcome: 'connected', commandKey: key() }), 403, 'forbidden_scope');
      await refused(call(alice, 'kp', 'staffAssign', { contactId: landlord, ownerUserId: aliceId, commandKey: key() }), 403, 'forbidden_scope');
      await refused(call(alice, 'kp', 'staffMoveStage', { opportunityId: deal, stageId: stage.let, expectedRowVersion: 99, commandKey: key() }), 403, 'forbidden_scope');
      await refused(call(bob, 'kp', 'staffAssign', { contactId: landlord, ownerUserId: aliceId, commandKey: key() }), 409, 'assignee_unavailable');
      // Her history stays visible and named, to the founder and to Bob, who carries on with her contact.
      for (const viewer of [founder, bob]) {
        const seen = await call(viewer, 'kp', 'staffLead', { contactId: landlord });
        const hers = seen.timeline.filter((t: any) => t.actor.userId === aliceId);
        assert.equal(hers.length, 4);
        assert.ok(hers.every((t: any) => t.actor.name === 'Alice Staff' && t.actor.status === 'revoked'));
        assert.ok(!seen.members.some((m: any) => m.userId === aliceId), 'a revoked person is not offered as an assignee');
      }
      const tenantView = await call(bob, 'kp', 'staffLead', { contactId: tenant });
      assert.deepEqual([tenantView.contact.owner.name, tenantView.contact.owner.status], ['Alice Staff', 'revoked']);
      await call(bob, 'kp', 'staffAssign', { contactId: tenant, ownerUserId: bobId, commandKey: key() });
      await call(bob, 'kp', 'staffNote', { contactId: tenant, body: 'Taken over from Alice', commandKey: key() });
      const since = new Date(Date.now() - 86_400_000).toISOString(), until = new Date(Date.now() + 86_400_000).toISOString();
      const report = await call(founder, 'kp', 'staffActivity', { from: since, to: until });
      const total = (id: string) => report.totals.find((t: any) => t.actor.userId === id);
      assert.deepEqual([total(aliceId).actor.status, total(aliceId).notes, total(aliceId).calls, total(aliceId).assignments], ['revoked', 2, 1, 2]);
      assert.deepEqual([total(bobId).notes, total(bobId).calls, total(bobId).assignments], [2, 1, 2]);

      // Nothing was queued or sent from KPUK.
      const messages = await seed.query('SELECT count(*)::int AS n FROM app_private.ghq_crm_messages WHERE workspace_id=$1', [kp]);
      assert.equal(messages.rows[0].n, 0);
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

test('KPUK staff follow-up tasks with messaging off: create, assign, complete, named timeline, next task, duplicates, brands, revocation',
  { skip: testDatabaseSkipReason() }, async () => {
    const url = process.env.TEST_DATABASE_URL!;
    assertDisposableTestDatabase(url);
    const seed = new Client({ connectionString: url }); await seed.connect();
    const suffix = randomUUID().slice(0, 8);
    const org = randomUUID(), kp = randomUUID(), piuk = randomUUID(), owner = randomUUID();
    const pipeline = { kp: randomUUID(), piuk: randomUUID() }, stage = { kp: randomUUID(), piuk: randomUUID() };
    const founder = `founder-${suffix}@example.test`, alice = `alice-${suffix}@example.test`, bob = `bob-${suffix}@example.test`,
      carol = `carol-${suffix}@example.test`;
    const rolePool = (role: 'r72_web' | 'r72_crm_command') => ({ async connect() {
      const c = new Client({ connectionString: url }); await c.connect(); await c.query(`SET ROLE ${role}`);
      return { query: c.query.bind(c), release() { void c.end(); } };
    } }) as unknown as Pick<Pool, 'connect'>;
    const created: string[] = [];
    try {
      await seed.query('SET ROLE r72_owner');
      await seed.query("INSERT INTO app.organizations(id,name,slug,kind) VALUES($1,'KPUK task proof',$2,'direct_customer')", [org, `kptask-${suffix}`]);
      await seed.query("INSERT INTO app.users(id,email,display_name,status) VALUES($1,$2,'Founder','active')", [owner, founder]);
      await seed.query("INSERT INTO app.workspaces(id,organization_id,name,slug) VALUES($1,$3,'KPUK task proof','kp-task-proof'),($2,$3,'PIUK task proof','piuk-task-proof')", [kp, piuk, org]);
      await seed.query("INSERT INTO app.organization_memberships(organization_id,user_id,role,status) VALUES($1,$2,'owner','active')", [org, owner]);
      await seed.query("INSERT INTO app.workspace_memberships(workspace_id,organization_id,user_id,role,status) VALUES($1,$3,$4,'owner','active'),($2,$3,$4,'owner','active')", [kp, piuk, org, owner]);
      await seed.query("INSERT INTO app.pipelines(id,workspace_id,name,slug,is_default) VALUES($1,$2,'Lettings','lettings',true),($3,$4,'Sales','sales',true)", [pipeline.kp, kp, pipeline.piuk, piuk]);
      await seed.query(`INSERT INTO app.pipeline_stages(id,workspace_id,pipeline_id,name,slug,position,stage_type,is_terminal) VALUES
        ($1,$2,$3,'Enquiry','enquiry',1,'open',false),($4,$5,$6,'New','new',1,'open',false)`, [stage.kp, kp, pipeline.kp, stage.piuk, piuk, pipeline.piuk]);

      // KPUK's existing CRM: a landlord with an open deal and the founder's existing follow-up (due in two days, written
      // before the desk, so it has no creating activity), a tenant, and in PIUK a lead with its own task.
      const landlord = randomUUID(), tenant = randomUUID(), piukLead = randomUUID(), deal = randomUUID(), founderTask = randomUUID(), piukTask = randomUUID();
      await seed.query(`INSERT INTO app.contacts(id,workspace_id,display_name,owner_user_id,source) VALUES
        ($1,$3,'Synthetic Landlord',$4,'website'),($2,$3,'Synthetic Tenant',NULL,'rightmove')`, [landlord, tenant, kp, owner]);
      await seed.query(`INSERT INTO app.opportunities(id,workspace_id,contact_id,pipeline_id,stage_id,name,status,owner_user_id)
        VALUES($1,$2,$3,$4,$5,'2-bed let, Leeds','open',$6)`, [deal, kp, landlord, pipeline.kp, stage.kp, owner]);
      await seed.query(`INSERT INTO app.tasks(id,workspace_id,contact_id,opportunity_id,title,assignee_user_id,status,due_at)
        VALUES($1,$2,$3,$4,'Send the landlord pack',$5,'open',now()+interval '2 days')`, [founderTask, kp, landlord, deal, owner]);
      await seed.query("INSERT INTO app.contacts(id,workspace_id,display_name) VALUES($1,$2,'PIUK synthetic lead')", [piukLead, piuk]);
      await seed.query(`INSERT INTO app.tasks(id,workspace_id,contact_id,title,assignee_user_id,status,due_at)
        VALUES($1,$2,$3,'PIUK follow-up',$4,'open',now()+interval '1 day')`, [piukTask, piuk, piukLead, owner]);

      const scope = (workspaceId: string, label: string, pipelineId: string, stageId: string) => ({ label, workspaceId, organizationId: org,
        ownerUserId: owner, pipelineId, stageId, actorEmails: [founder] });
      const config: InboxCrmConfig = { secret: 'test-only-secret-' + 'x'.repeat(32), scopes: {
        kp: scope(kp, 'Key Properties UK', pipeline.kp, stage.kp), piuk: scope(piuk, 'Prop Invest UK', pipeline.piuk, stage.piuk) } };
      // Outbound messaging off: no staff transport at all.
      const service = new GroupHqInboxCrmService(rolePool('r72_web'), createInboxCrmRunner(rolePool('r72_crm_command')), config,
        { staffRunner: createStaffCrmRunner(rolePool('r72_crm_command')) });
      const call = (actorEmail: string, brand: string, action: string, extra: Record<string, unknown> = {}) =>
        service.execute({ requestId: randomUUID(), actorEmail, brand, action, ...extra }) as Promise<Record<string, any>>;
      const refused = (promise: Promise<unknown>, status: number, code?: string) => assert.rejects(promise,
        e => e instanceof InboxCrmError && e.status === status && (code === undefined || e.code === code));
      const key = () => `k-${randomUUID()}`;
      const inHours = (h: number) => new Date(Date.now() + h * 3_600_000).toISOString();

      // Alice and Bob on KPUK; Carol on PIUK only.
      const aliceId = (await call(founder, 'kp', 'staffGrant', { email: alice, displayName: 'Alice Staff' })).userId as string;
      const bobId = (await call(founder, 'kp', 'staffGrant', { email: bob, displayName: 'Bob Staff' })).userId as string;
      const carolId = (await call(founder, 'piuk', 'staffGrant', { email: carol, displayName: 'Carol Staff' })).userId as string;
      created.push(aliceId, bobId, carolId);

      // Before any desk task, the landlord's next task is the founder's existing one, with no recorded creator.
      let queue = await call(alice, 'kp', 'staffQueue');
      const queued = (id: string) => queue.leads.find((l: any) => l.id === id);
      assert.deepEqual([queued(landlord).nextTask.id, queued(landlord).nextTask.title, queued(landlord).nextTask.assignee.name],
        [founderTask, 'Send the landlord pack', 'Founder']);
      assert.equal(queued(tenant).nextTask, null);
      let view = await call(alice, 'kp', 'staffLead', { contactId: landlord });
      assert.deepEqual([view.nextTask.id, view.nextTask.createdBy, view.nextTask.status], [founderTask, null, 'open']);

      // Validation: a title, a due date with a timezone, and a real assignee are required before anything is written.
      await refused(call(alice, 'kp', 'staffCreateTask', { contactId: landlord, title: '', dueAt: inHours(2), commandKey: key() }), 400);
      await refused(call(alice, 'kp', 'staffCreateTask', { contactId: landlord, title: 'x', dueAt: '2027-01-01T09:00', commandKey: key() }), 400);
      await refused(call(alice, 'kp', 'staffCreateTask', { contactId: landlord, title: 'x', commandKey: key() }), 400);

      // Cross-brand: Alice has no PIUK grant; PIUK's lead, task and staff are not reachable or assignable from KPUK.
      await refused(call(alice, 'piuk', 'staffCreateTask', { contactId: piukLead, title: 'x', dueAt: inHours(2), commandKey: key() }), 403, 'forbidden_scope');
      await refused(call(carol, 'kp', 'staffCompleteTask', { contactId: landlord, taskId: founderTask, expectedRowVersion: 1, commandKey: key() }), 403, 'forbidden_scope');
      await refused(call(alice, 'kp', 'staffCreateTask', { contactId: piukLead, title: 'x', dueAt: inHours(2), commandKey: key() }), 404, 'contact_not_found');
      await refused(call(alice, 'kp', 'staffCompleteTask', { contactId: landlord, taskId: piukTask, expectedRowVersion: 1, commandKey: key() }), 404, 'task_not_found');
      await refused(call(alice, 'kp', 'staffCompleteTask', { contactId: tenant, taskId: founderTask, expectedRowVersion: 1, commandKey: key() }), 404, 'task_not_found');
      await refused(call(alice, 'kp', 'staffCreateTask', { contactId: landlord, title: 'x', dueAt: inHours(2), assigneeUserId: carolId, commandKey: key() }),
        409, 'assignee_unavailable');
      await refused(call(alice, 'kp', 'staffCreateTask', { contactId: landlord, title: 'x', dueAt: inHours(2), assigneeUserId: randomUUID(), commandKey: key() }),
        409, 'assignee_unavailable');

      // Alice sets a follow-up on the landlord for Bob, due before the founder's. The same form twice is one task; the same
      // key with a different title is refused rather than silently ignored.
      const createKey = key(), due = inHours(3);
      const form = { contactId: landlord, title: 'Call back about the managed service', dueAt: due, assigneeUserId: bobId, opportunityId: deal,
        description: 'Landlord asked for a call after 5pm', commandKey: createKey };
      const t1 = await call(alice, 'kp', 'staffCreateTask', form);
      const t2 = await call(alice, 'kp', 'staffCreateTask', form);
      assert.deepEqual([t1.disposition, t2.disposition, t2.taskId], ['applied', 'replayed', t1.taskId]);
      await refused(call(alice, 'kp', 'staffCreateTask', { ...form, title: 'Something else' }), 409, 'request_conflict');
      const followUp = t1.taskId as string;
      // Alice also gives herself a task on the tenant (default assignee: the person creating it).
      const tenantTask = (await call(alice, 'kp', 'staffCreateTask', { contactId: tenant, title: 'Ask for references', dueAt: inHours(30), commandKey: key() })).taskId as string;
      assert.equal(t1.assigneeUserId, bobId);

      // The desk's next task is now Alice's follow-up for Bob, in the queue and on the lead.
      queue = await call(bob, 'kp', 'staffQueue');
      assert.deepEqual([queued(landlord).nextTask.id, queued(landlord).nextTask.title, queued(landlord).nextTask.assignee.name, queued(landlord).nextTaskAt],
        [followUp, 'Call back about the managed service', 'Bob Staff', due]);
      assert.deepEqual([queued(tenant).nextTask.id, queued(tenant).nextTask.assignee.name], [tenantTask, 'Alice Staff']);
      view = await call(bob, 'kp', 'staffLead', { contactId: landlord });
      assert.deepEqual(view.tasks.map((t: any) => [t.id, t.assignee.name, t.createdBy?.name ?? null]),
        [[followUp, 'Bob Staff', 'Alice Staff'], [founderTask, 'Founder', null]]);
      assert.deepEqual([view.nextTask.id, view.nextTask.rowVersion, view.nextTask.dueAt], [followUp, 1, due]);
      const createdItem = view.timeline.find((t: any) => t.type === 'crm.task.created');
      assert.deepEqual([createdItem.actor.name, createdItem.task.id, createdItem.task.title, createdItem.task.assignee.name, createdItem.details.title, createdItem.body],
        [ 'Alice Staff', followUp, 'Call back about the managed service', 'Bob Staff', 'Call back about the managed service', 'Landlord asked for a call after 5pm']);

      // A stale version is refused while the task is still open.
      await refused(call(alice, 'kp', 'staffCompleteTask', { contactId: landlord, taskId: followUp, expectedRowVersion: 2, commandKey: key() }), 409, 'stale_record');
      // Bob completes it. His double-click replays; Alice's later click on her old copy of the page is 'task_closed'.
      const doneKey = key();
      const d1 = await call(bob, 'kp', 'staffCompleteTask', { contactId: landlord, taskId: followUp, expectedRowVersion: 1, commandKey: doneKey });
      const d2 = await call(bob, 'kp', 'staffCompleteTask', { contactId: landlord, taskId: followUp, expectedRowVersion: 1, commandKey: doneKey });
      assert.deepEqual([d1.disposition, d1.rowVersion, d2.disposition, d2.rowVersion], ['applied', 2, 'replayed', 2]);
      await refused(call(alice, 'kp', 'staffCompleteTask', { contactId: landlord, taskId: followUp, expectedRowVersion: 1, commandKey: key() }), 409, 'task_closed');
      await refused(call(alice, 'kp', 'staffCompleteTask', { contactId: landlord, taskId: followUp, expectedRowVersion: 2, commandKey: key() }), 409, 'task_closed');

      // After completion the desk shows the founder's task as next; the timeline names who created and who completed it.
      queue = await call(alice, 'kp', 'staffQueue');
      assert.deepEqual([queued(landlord).nextTask.id, queued(landlord).nextTask.title], [founderTask, 'Send the landlord pack']);
      view = await call(alice, 'kp', 'staffLead', { contactId: landlord });
      assert.deepEqual(view.tasks.map((t: any) => t.id), [founderTask]);
      assert.equal(view.nextTask.id, founderTask);
      const doneItem = view.timeline.find((t: any) => t.type === 'crm.task.completed');
      assert.deepEqual([doneItem.actor.name, doneItem.task.id, doneItem.task.status, doneItem.task.createdBy.name, doneItem.task.completedBy.name],
        ['Bob Staff', followUp, 'completed', 'Alice Staff', 'Bob Staff']);
      assert.equal(view.timeline.find((t: any) => t.type === 'crm.task.created').task.completedBy.name, 'Bob Staff');
      // Alice completes the founder's older task too; the landlord then has no next task.
      await call(alice, 'kp', 'staffCompleteTask', { contactId: landlord, taskId: founderTask, expectedRowVersion: view.nextTask.rowVersion, commandKey: key() });
      queue = await call(alice, 'kp', 'staffQueue');
      assert.deepEqual([queued(landlord).nextTask, queued(landlord).nextTaskAt], [null, null]);
      view = await call(alice, 'kp', 'staffLead', { contactId: landlord });
      assert.deepEqual([view.tasks, view.nextTask], [[], null]);
      assert.deepEqual(view.timeline.filter((t: any) => t.type === 'crm.task.completed').map((t: any) => [t.actor.name, t.task.title, t.task.createdBy?.name ?? null]),
        [['Alice Staff', 'Send the landlord pack', null], ['Bob Staff', 'Call back about the managed service', 'Alice Staff']]);
      const rows = await seed.query(`SELECT id, status, completed_by_user_id FROM app.tasks WHERE workspace_id=$1 AND contact_id=$2 ORDER BY created_at`, [kp, landlord]);
      assert.deepEqual(rows.rows.map(r => [r.id, r.status, r.completed_by_user_id]).sort(), [[founderTask, 'completed', aliceId], [followUp, 'completed', bobId]].sort());

      // Revocation: Alice loses KPUK. She can no longer create or complete; nobody can give her a new task; Bob finishes hers.
      assert.equal((await call(founder, 'kp', 'staffRevoke', { email: alice })).status, 'revoked');
      await refused(call(alice, 'kp', 'staffCreateTask', { contactId: tenant, title: 'after revocation', dueAt: inHours(2), commandKey: key() }), 403, 'forbidden_scope');
      await refused(call(alice, 'kp', 'staffCompleteTask', { contactId: tenant, taskId: tenantTask, expectedRowVersion: 1, commandKey: key() }), 403, 'forbidden_scope');
      await refused(call(bob, 'kp', 'staffCreateTask', { contactId: tenant, title: 'x', dueAt: inHours(2), assigneeUserId: aliceId, commandKey: key() }), 409, 'assignee_unavailable');
      let tenantView = await call(bob, 'kp', 'staffLead', { contactId: tenant });
      assert.deepEqual([tenantView.nextTask.id, tenantView.nextTask.assignee.name, tenantView.nextTask.assignee.status, tenantView.nextTask.createdBy.status],
        [tenantTask, 'Alice Staff', 'revoked', 'revoked']);
      await call(bob, 'kp', 'staffCompleteTask', { contactId: tenant, taskId: tenantTask, expectedRowVersion: tenantView.nextTask.rowVersion, commandKey: key() });
      tenantView = await call(founder, 'kp', 'staffLead', { contactId: tenant });
      assert.equal(tenantView.nextTask, null);
      const tenantDone = tenantView.timeline.find((t: any) => t.type === 'crm.task.completed');
      assert.deepEqual([tenantDone.actor.name, tenantDone.task.createdBy.name, tenantDone.task.createdBy.status], ['Bob Staff', 'Alice Staff', 'revoked']);
      // Her task history stays visible and named on the landlord too.
      view = await call(founder, 'kp', 'staffLead', { contactId: landlord });
      assert.ok(view.timeline.filter((t: any) => t.actor.userId === aliceId).length === 2);

      // Totals, events, and still nothing queued or sent.
      const report = await call(founder, 'kp', 'staffActivity', { from: inHours(-24), to: inHours(24) });
      const total = (id: string) => report.totals.find((t: any) => t.actor.userId === id);
      assert.deepEqual([total(aliceId).tasksCreated, total(aliceId).tasksCompleted, total(bobId).tasksCreated, total(bobId).tasksCompleted], [2, 1, 0, 2]);
      const events = await seed.query(`SELECT event_type, count(*)::int AS n FROM app.outbox_events WHERE workspace_id=$1 AND event_type LIKE 'crm.task.%' GROUP BY 1 ORDER BY 1`, [kp]);
      assert.deepEqual(events.rows.map(r => [r.event_type, r.n]), [['crm.task.completed', 3], ['crm.task.created', 2]]);
      const piukRows = await seed.query(`SELECT status FROM app.tasks WHERE id=$1`, [piukTask]);
      assert.equal(piukRows.rows[0].status, 'open');
      const messages = await seed.query('SELECT count(*)::int AS n FROM app_private.ghq_crm_messages WHERE workspace_id=ANY($1::uuid[])', [[kp, piuk]]);
      assert.equal(messages.rows[0].n, 0);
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
