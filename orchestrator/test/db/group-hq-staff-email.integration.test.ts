/**
 * One-to-one staff email for Key Properties UK (0161, 0162) on a disposable PostgreSQL with the real roles.
 *
 * Two synthetic members of staff email synthetic KPUK leads through the signed Group HQ CRM bridge. The KPUK workspace
 * gets a synthetic "Connect email" connection made by the real 0155-0157 functions (allowed by the founder, verified,
 * test passed, approved for live), so every send is reserved against its real caps and holds. The provider is the stub
 * (StubStaffEmailProvider): nothing reaches anyone. Proves: the staff member, the lead owner and the business sender are
 * kept apart; the sender must be on the connection's domain; brand scope; opt-outs at queue time and again at dispatch;
 * revocation and disabled senders re-checked at dispatch; owner pause holds; retries and concurrent dispatch never send
 * twice; a message the provider may already have is only ever looked up (a lagging search, a lost answer held for review,
 * a crash after the handover) and never sent again; rejected and bounced email shows as failed on the timeline; sending
 * off leaves the message visibly queued; and an outbound bounce, through the real webhook, authenticated by KPUK's own
 * connection, suppresses KPUK's contact so the next send is refused, while an unknown, mismatched or other-brand event
 * suppresses nothing.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { createHash, randomUUID } from 'node:crypto';
import type pg from 'pg';
import { Readable } from 'node:stream';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { openTestDatabase, ownerQuery, testDatabaseSkipReason } from './database-helper.js';
import { loginRole } from './webinar-harness.js';
import { GroupHqInboxCrmService, InboxCrmError, createInboxCrmRunner, type InboxCrmConfig } from '../../src/integrations/group-hq-crm/inbox.js';
import { createStaffCrmRunner } from '../../src/integrations/group-hq-crm/staff.js';
import { StaffEmailTransport, StubStaffEmailProvider } from '../../src/integrations/group-hq-crm/staff-email.js';
import { databaseEligibility, EMAIL_TERMS_VERSION, EmailConnectionVault, PgEmailConnectAllowlist, PgEmailConnectionStore } from '../../src/email-connections/index.js';
import { PgEmailProtectionStore } from '../../src/email-protection/index.js';
import { connectionSourceKey } from '../../src/email-connections/config.js';
import { createPostmarkBounceWebhook, EmailBounceService } from '../../src/email-bounces/index.js';
import { withTransaction } from '../../src/db/transaction.js';
import { workerDatabaseContext } from '../../src/db/rls.js';

const hash = (token: string) => createHash('sha256').update(token).digest();
const DOMAIN = 'kpuk-proof.example.com';

test('KPUK staff email: attribution, approved sender, brand scope, opt-outs, retries without double sends, failures on the timeline',
  { skip: testDatabaseSkipReason(), timeout: 240_000 }, async () => {
    const admin = await openTestDatabase();
    const pools: pg.Pool[] = [];
    const suffix = randomUUID().slice(0, 8);
    const org = randomUUID(), piuk = randomUUID(), kp = randomUUID(), owner = randomUUID();
    const pipeline = { piuk: randomUUID(), kp: randomUUID() }, stage = { piuk: randomUUID(), kp: randomUUID() };
    const founder = `founder-${suffix}@example.test`, alice = `alice-${suffix}@example.test`, bob = `bob-${suffix}@example.test`;
    try {
      const identity = await loginRole(admin, 'r72_identity_command'), web = await loginRole(admin, 'r72_web'), command = await loginRole(admin, 'r72_crm_command');
      pools.push(identity, web, command);
      // The founder owns both brands and is the operator who approves email (seo_limit_operators).
      await ownerQuery(admin, "INSERT INTO app.organizations(id,name,slug,kind) VALUES($1,'Staff email proof',$2,'direct_customer')", [org, `se-${suffix}`]);
      await ownerQuery(admin, "INSERT INTO app.users(id,email,display_name,status,email_verified_at) VALUES($1,$2,'Founder','active',clock_timestamp())", [owner, founder]);
      await ownerQuery(admin, "INSERT INTO app.workspaces(id,organization_id,name,slug,timezone) VALUES($1,$3,'Prop Invest UK proof',$4,'Europe/London'),($2,$3,'Key Properties UK proof',$5,'Europe/London')",
        [piuk, kp, org, `piuk-se-${suffix}`, `kp-se-${suffix}`]);
      await ownerQuery(admin, "INSERT INTO app.organization_memberships(organization_id,user_id,role,status) VALUES($1,$2,'owner','active')", [org, owner]);
      await ownerQuery(admin, "INSERT INTO app.workspace_memberships(workspace_id,organization_id,user_id,role,status) VALUES($1,$3,$4,'owner','active'),($2,$3,$4,'owner','active')", [piuk, kp, org, owner]);
      await ownerQuery(admin, 'INSERT INTO app_private.seo_limit_operators(user_id) VALUES($1) ON CONFLICT DO NOTHING', [owner]);
      await ownerQuery(admin, "INSERT INTO app.pipelines(id,workspace_id,name,slug,is_default) VALUES($1,$2,'Sales','sales',true),($3,$4,'Sales','sales',true)", [pipeline.piuk, piuk, pipeline.kp, kp]);
      await ownerQuery(admin, `INSERT INTO app.pipeline_stages(id,workspace_id,pipeline_id,name,slug,position,stage_type,is_terminal) VALUES
        ($1,$2,$3,'New','new',1,'open',false),($4,$5,$6,'New','new',1,'open',false)`, [stage.piuk, piuk, pipeline.piuk, stage.kp, kp, pipeline.kp]);
      const session = async (workspace: string) => {
        const token = `staff-email-${randomUUID()}${randomUUID()}`;
        await ownerQuery(admin, `INSERT INTO app.user_sessions(token_hash,csrf_secret_hash,user_id,selected_workspace_id,expires_at) VALUES($1,$2,$3,$4,now()+interval '2 hours')`,
          [hash(token), hash(`csrf${token}`), owner, workspace]);
        return token;
      };
      const ownerToken = await session(kp);

      // KPUK's own connection, made by the real functions: allowed, verified, test passed, approved for live.
      const allowlist = new PgEmailConnectAllowlist(identity);
      assert.equal(await allowlist.allow(ownerToken, kp, 'Key Properties UK (proof)'), 'allowed');
      const eligibility = await databaseEligibility(allowlist);
      const vault = new EmailConnectionVault(Buffer.alloc(32, 21));
      const connections = new PgEmailConnectionStore(identity, { eligibility }), protection = new PgEmailProtectionStore(identity);
      assert.equal(await connections.acceptTerms(ownerToken, kp, EMAIL_TERMS_VERSION), 'accepted');
      assert.equal(await connections.begin(ownerToken, kp, { domain: DOMAIN, fromName: 'Key Properties UK', fromAddress: `hello@${DOMAIN}`, replyTo: null }, EMAIL_TERMS_VERSION), 'started');
      await connections.intend(ownerToken, kp, 'server');
      await connections.saveSealed(ownerToken, kp, 'server_token', vault.seal(kp, 'server_token', `srv-token-${kp.slice(0, 8)}-0123456789`));
      await connections.record(ownerToken, kp, 'server', 'created', { serverId: 9100 });
      await connections.intend(ownerToken, kp, 'stream'); await connections.record(ownerToken, kp, 'stream', 'created', { stream: 'broadcast' });
      await connections.intend(ownerToken, kp, 'secret'); await connections.saveSealed(ownerToken, kp, 'webhook_secret', vault.seal(kp, 'webhook_secret', `whsec-${kp.slice(0, 8)}-0123456789-abcdef`));
      await connections.intend(ownerToken, kp, 'webhook'); await connections.record(ownerToken, kp, 'webhook', 'created', { webhookId: 9101 });
      await connections.intend(ownerToken, kp, 'domain');
      const dns = { dkim: { host: `x._domainkey.${DOMAIN}`, value: 'k=rsa; p=X', verified: true }, returnPath: { host: `pm.${DOMAIN}`, value: 'pm.mtasv.net', verified: true } };
      await connections.record(ownerToken, kp, 'domain', 'created', { domainId: 9102, dns });
      assert.equal(await connections.checked(ownerToken, kp, dns, true, true), 'verified');
      await protection.details(ownerToken, kp, { businessName: 'Key Properties UK Ltd', postalAddress: '1 Proof Street, Leeds LS1 1AA', testRecipients: [`tester@${DOMAIN}`] });
      assert.equal(await protection.testReserve(ownerToken, kp, `test:${kp.slice(0, 8)}`), 'ok');
      await protection.testResult(ownerToken, kp, `test:${kp.slice(0, 8)}`, true);
      assert.equal(await protection.command(ownerToken, kp, 'live', EMAIL_TERMS_VERSION, true), 'requested');
      const business = (await protection.founderView(ownerToken)).businesses.find(b => b.workspaceId === kp)!;
      assert.equal(await protection.founderAct(ownerToken, kp, 'approve', business.rowVersion), 'done');
      assert.equal((await protection.sendingConfig(kp))!.mode, 'live');

      const scope = (workspaceId: string, label: string, pipelineId: string, stageId: string) => ({ label, workspaceId, organizationId: org,
        ownerUserId: owner, pipelineId, stageId, actorEmails: [founder] });
      const config: InboxCrmConfig = { secret: 'test-only-secret-' + 'x'.repeat(32), scopes: {
        piuk: scope(piuk, 'Prop Invest UK', pipeline.piuk, stage.piuk), kp: scope(kp, 'Key Properties UK', pipeline.kp, stage.kp) } };
      const stub = new StubStaffEmailProvider();
      const lines: string[] = [];
      const transport = (provider: StubStaffEmailProvider | null) => new StaffEmailTransport({ pool: command, protection, vault, provider,
        brands: ['kp'], workspaces: { piuk, kp }, allowed: true, eligible: ws => eligibility.allowed(ws), log: line => lines.push(line) });
      const email = transport(stub), off = transport(null);
      const bridge = (t: StaffEmailTransport) => new GroupHqInboxCrmService(web, createInboxCrmRunner(command), config,
        { staffRunner: createStaffCrmRunner(command), staffTransport: [t] });
      const service = bridge(email), offService = bridge(off);
      const call = (s: GroupHqInboxCrmService, actorEmail: string, brand: string, action: string, extra: Record<string, unknown> = {}) =>
        s.execute({ requestId: randomUUID(), actorEmail, brand, action, ...extra }) as Promise<Record<string, any>>;
      const as = (actorEmail: string, brand: string, action: string, extra: Record<string, unknown> = {}) => call(service, actorEmail, brand, action, extra);
      const refused = (promise: Promise<unknown>, status: number, code?: string) => assert.rejects(promise,
        e => e instanceof InboxCrmError && e.status === status && (code === undefined || e.code === code));
      const key = () => `k-${randomUUID()}`;
      const row = async (id: string) => (await ownerQuery<Record<string, any>>(admin, 'SELECT * FROM app_private.ghq_crm_messages WHERE id=$1', [id]))[0]!;
      const makeDue = (id: string) => ownerQuery(admin, `UPDATE app_private.ghq_crm_messages SET next_attempt_at=CASE WHEN status IN ('queued','unconfirmed') THEN clock_timestamp()-interval '1 second' END,
        lease_expires_at=CASE WHEN status='dispatching' THEN clock_timestamp()-interval '1 second' END,
        accepted_at=CASE WHEN status='provider_accepted' THEN clock_timestamp()-interval '5 minutes' ELSE accepted_at END WHERE id=$1`, [id]);
      const sentTo = (address: string) => stub.calls.filter(c => c.to === address).length;

      // Synthetic KPUK leads, each with an email point; one PIUK lead.
      const lead = async (workspace: string, name: string) => {
        const id = randomUUID(), point = randomUUID(), address = `${name}-${suffix}@example.test`;
        await ownerQuery(admin, "INSERT INTO app.contacts(id,workspace_id,display_name,source) VALUES($1,$2,$3,'proof')", [id, workspace, `Synthetic ${name}`]);
        await ownerQuery(admin, "INSERT INTO app.contact_points(id,workspace_id,contact_id,kind,value,normalized_value,is_primary) VALUES($1,$2,$3,'email',$4,$4,true)",
          [point, workspace, id, address]);
        return { id, point, address };
      };
      const l1 = await lead(kp, 'lead1'), l2 = await lead(kp, 'lead2'), l3 = await lead(kp, 'lead3'), l4 = await lead(kp, 'lead4'),
        l5 = await lead(kp, 'lead5'), l6 = await lead(kp, 'lead6'), l7 = await lead(kp, 'lead7'), l8 = await lead(kp, 'lead8'),
        l9 = await lead(kp, 'lead9'), l10 = await lead(kp, 'lead10'), l11 = await lead(kp, 'lead11'), l12 = await lead(kp, 'lead12'),
        l13 = await lead(kp, 'lead13');
      const pLead = await lead(piuk, 'piuk-lead');

      // Access: Alice and Bob on KPUK; only Alice on Prop Invest UK.
      const aliceId = (await as(founder, 'kp', 'staffGrant', { email: alice, displayName: 'Alice Staff' })).userId as string;
      const bobId = (await as(founder, 'kp', 'staffGrant', { email: bob, displayName: 'Bob Staff' })).userId as string;
      await as(founder, 'piuk', 'staffGrant', { email: alice, displayName: 'Alice Staff' });

      // Business senders. hello@ is on the approved connection's domain; sales@ is not. Only the owner binds a sender.
      const hello = (await as(founder, 'kp', 'senderSave', { channel: 'email', label: 'Key Properties UK', address: `hello@${DOMAIN}` })).senderId as string;
      const offDomain = (await as(founder, 'kp', 'senderSave', { channel: 'email', label: 'KPUK Sales', address: 'sales@kpuk-other.example.net' })).senderId as string;
      const sms = (await as(founder, 'kp', 'senderSave', { channel: 'sms', label: 'KPUK SMS', address: '+447700900555' })).senderId as string;
      const piukSender = (await as(founder, 'piuk', 'senderSave', { channel: 'email', label: 'Prop Invest UK', address: 'hello@propinvest-proof.example.com' })).senderId as string;
      await refused(as(alice, 'kp', 'senderBind', { senderId: hello, transport: 'postmark_connection' }), 403, 'owner_only');
      await refused(as(founder, 'kp', 'senderBind', { senderId: sms, transport: 'postmark_connection' }), 400, 'invalid_sender');
      await refused(as(founder, 'kp', 'senderBind', { senderId: hello, transport: 'smtp' }), 400, 'invalid_request');
      // A sender of another brand cannot be bound from this one.
      await refused(as(founder, 'kp', 'senderBind', { senderId: piukSender, transport: 'postmark_connection' }), 404, 'not_found');
      assert.equal((await as(founder, 'kp', 'senderBind', { senderId: hello, transport: 'postmark_connection' })).transport, 'postmark_connection');
      await as(founder, 'kp', 'senderBind', { senderId: offDomain, transport: 'postmark_connection' });
      await as(founder, 'piuk', 'senderBind', { senderId: piukSender, transport: 'postmark_connection' });

      // What the owner sees: the KPUK connection is verified and sending live; which senders are on its domain.
      const ready = await as(founder, 'kp', 'staffEmailStatus');
      assert.deepEqual({ mode: ready.mode, brand: ready.brandEnabled, status: ready.connection.status, sending: ready.connection.sending, domain: ready.connection.domain },
        { mode: 'stub', brand: true, status: 'verified', sending: 'live', domain: DOMAIN });
      assert.deepEqual(ready.senders.map((s: any) => [s.address, s.transport, s.onConnectionDomain]).sort(),
        [[`hello@${DOMAIN}`, 'postmark_connection', true], ['sales@kpuk-other.example.net', 'postmark_connection', false]]);
      await refused(as(bob, 'kp', 'staffEmailStatus'), 403, 'owner_only');
      const piukReady = await as(founder, 'piuk', 'staffEmailStatus');
      assert.deepEqual([piukReady.brandEnabled, piukReady.connection.status, piukReady.connection.sending], [false, 'none', 'held']);

      // 1. Attribution: Bob owns lead1; Alice emails it from hello@. Staff member, owner and sender stay apart.
      await as(bob, 'kp', 'staffAssign', { contactId: l1.id, ownerUserId: bobId, commandKey: key() });
      const sendKey = key();
      const first = await as(alice, 'kp', 'staffSend', { contactId: l1.id, pointId: l1.point, senderId: hello, subject: 'Your viewing',
        body: 'Thanks for your enquiry. Here are the viewing times.', commandKey: sendKey });
      assert.deepEqual([first.status, first.senderAddress, first.senderTransport, first.disposition], ['provider_accepted', `hello@${DOMAIN}`, 'postmark_connection', 'applied']);
      assert.equal(stub.accepted.length, 1);
      assert.deepEqual({ from: stub.accepted[0]!.from, name: stub.accepted[0]!.fromName, replyTo: stub.accepted[0]!.replyTo, to: stub.accepted[0]!.to,
        stream: stub.accepted[0]!.stream, id: stub.accepted[0]!.messageId },
      { from: `hello@${DOMAIN}`, name: 'Key Properties UK', replyTo: `hello@${DOMAIN}`, to: l1.address, stream: 'outbound', id: first.messageId });
      // The same form submitted again: replayed, and nothing is handed over a second time.
      const again = await as(alice, 'kp', 'staffSend', { contactId: l1.id, pointId: l1.point, senderId: hello, subject: 'Your viewing',
        body: 'Thanks for your enquiry. Here are the viewing times.', commandKey: sendKey });
      assert.deepEqual([again.messageId, again.disposition, again.status], [first.messageId, 'replayed', 'provider_accepted']);
      assert.equal(sentTo(l1.address), 1);
      const stored = await row(first.messageId);
      const contact = (await ownerQuery<{ owner_user_id: string }>(admin, 'SELECT owner_user_id FROM app.contacts WHERE id=$1', [l1.id]))[0]!;
      const activity = (await ownerQuery<{ actor_user_id: string; actor_kind: string }>(admin, 'SELECT actor_user_id, actor_kind FROM app.activities WHERE id=$1', [stored.activity_id]))[0]!;
      assert.deepEqual({ queuedBy: stored.queued_by_user_id, actor: activity.actor_user_id, kind: activity.actor_kind, owner: contact.owner_user_id, sender: stored.sender_id },
        { queuedBy: aliceId, actor: aliceId, kind: 'user', owner: bobId, sender: hello });
      assert.equal(stored.provider_message_id, stub.accepted[0]!.providerMessageId);
      // Delivered, from the provider's report on the next sweep.
      stub.deliveries.set(stored.provider_message_id, { state: 'delivered' });
      await makeDue(first.messageId);
      assert.deepEqual(await email.sweep(kp), { dispatched: 0, polled: 1 });
      let view = await as(bob, 'kp', 'staffLead', { contactId: l1.id });
      const item = view.timeline.find((t: any) => t.type === 'crm.message.queued');
      assert.deepEqual({ actor: item.actor.name, sender: item.sender.address, transport: item.sender.transport, status: item.delivery.status, owner: view.contact.owner.name },
        { actor: 'Alice Staff', sender: `hello@${DOMAIN}`, transport: 'postmark_connection', status: 'delivered', owner: 'Bob Staff' });
      assert.deepEqual(item.delivery.events.map((e: any) => e.kind), ['provider_accepted', 'delivered']);
      assert.ok(item.delivery.acceptedAt && item.delivery.deliveredAt && item.delivery.attempts === 1);

      // 2. Sender selection: a sender that is not on the approved connection's domain is held, never sent.
      const wrong = await as(bob, 'kp', 'staffSend', { contactId: l2.id, pointId: l2.point, senderId: offDomain, subject: 'Hello', body: 'From the wrong domain', commandKey: key() });
      assert.deepEqual([wrong.status, wrong.code], ['queued', 'sender_not_on_connection']);
      assert.equal(sentTo(l2.address), 0);
      assert.equal((await row(wrong.messageId)).hold_reason, 'sender_not_on_connection');
      // A message queued on a sender before it was bound is never sent through the connection.
      const testSender = (await as(founder, 'kp', 'senderSave', { channel: 'email', label: 'KPUK Info', address: `info@${DOMAIN}` })).senderId as string;
      const early = await call(offService, alice, 'kp', 'staffSend', { contactId: l2.id, pointId: l2.point, senderId: testSender, body: 'Queued on test', commandKey: key() });
      assert.equal(early.status, 'queued');
      await as(founder, 'kp', 'senderBind', { senderId: testSender, transport: 'postmark_connection' });
      assert.deepEqual(await email.dispatch(kp, early.messageId), { status: 'failed', code: 'sender_changed' });
      assert.equal(sentTo(l2.address), 0);

      // 3. Brand scope: Bob has no Prop Invest UK access; a KPUK sender cannot send to a Prop Invest UK lead; Prop Invest
      // UK staff email is not switched on here (only kp), so even a bound PIUK sender is held.
      await refused(as(bob, 'piuk', 'staffSend', { contactId: pLead.id, pointId: pLead.point, senderId: piukSender, body: 'x', commandKey: key() }), 403, 'forbidden_scope');
      await refused(as(alice, 'piuk', 'staffSend', { contactId: pLead.id, pointId: pLead.point, senderId: hello, body: 'x', commandKey: key() }), 409, 'sender_unavailable');
      await refused(as(alice, 'kp', 'staffSend', { contactId: pLead.id, pointId: pLead.point, senderId: hello, body: 'x', commandKey: key() }), 409, 'point_mismatch');
      const piukSend = await as(alice, 'piuk', 'staffSend', { contactId: pLead.id, pointId: pLead.point, senderId: piukSender, body: 'Not switched on', commandKey: key() });
      assert.deepEqual([piukSend.status, piukSend.code], ['queued', 'brand_not_enabled']);
      assert.equal(sentTo(pLead.address), 0);

      // 4. Opt-outs: refused when queueing, and again at dispatch for an opt-out recorded after queueing.
      await ownerQuery(admin, "UPDATE app.contact_points SET consent_status='opted_out' WHERE id=$1", [l3.point]);
      await refused(as(alice, 'kp', 'staffSend', { contactId: l3.id, pointId: l3.point, senderId: hello, body: 'x', commandKey: key() }), 409, 'opted_out');
      const waiting = await call(offService, alice, 'kp', 'staffSend', { contactId: l4.id, pointId: l4.point, senderId: hello, body: 'Queued while sending is off', commandKey: key() });
      assert.deepEqual([waiting.status, waiting.code], ['queued', 'sending_off']);
      assert.equal(await off.sweep(kp).then(r => r.dispatched), 0, 'sending off: the sweeper hands nothing over');
      // The customer unsubscribes after the message was queued (a suppression for the email channel).
      await ownerQuery(admin, `INSERT INTO app.communication_suppression_events(workspace_id,contact_id,contact_point_id,channel,state,reason,source,
          actor_kind,endpoint_identity_sha256,occurred_at) VALUES($1,$2,$3,'email','suppressed','unsubscribe','proof','webhook',$4,clock_timestamp())`,
        [kp, l4.id, l4.point, createHash('sha256').update(l4.address).digest()]);
      await email.sweep(kp);
      assert.deepEqual([(await row(waiting.messageId)).status, (await row(waiting.messageId)).failure_code], ['failed', 'opted_out']);
      assert.equal(sentTo(l4.address), 0);

      // 5. Revocation and a disabled sender are re-checked at dispatch.
      const bobQueued = await call(offService, bob, 'kp', 'staffSend', { contactId: l5.id, pointId: l5.point, senderId: hello, body: 'Queued by Bob', commandKey: key() });
      await as(founder, 'kp', 'staffRevoke', { email: bob });
      assert.deepEqual(await email.dispatch(kp, bobQueued.messageId), { status: 'failed', code: 'staff_access_revoked' });
      await as(founder, 'kp', 'staffGrant', { email: bob, displayName: 'Bob Staff' });
      const second = (await as(founder, 'kp', 'senderSave', { channel: 'email', label: 'KPUK Lettings', address: `lettings@${DOMAIN}` })).senderId as string;
      await as(founder, 'kp', 'senderBind', { senderId: second, transport: 'postmark_connection' });
      const disabledLater = await call(offService, bob, 'kp', 'staffSend', { contactId: l5.id, pointId: l5.point, senderId: second, body: 'Queued, then the sender is switched off', commandKey: key() });
      await as(founder, 'kp', 'senderSetStatus', { senderId: second, status: 'disabled' });
      assert.deepEqual(await email.dispatch(kp, disabledLater.messageId), { status: 'failed', code: 'sender_unavailable' });
      assert.equal(sentTo(l5.address), 0);

      // 6. The brand's own sending rules hold: the owner pauses KPUK email, a send waits (queued), and goes after resume.
      assert.equal(await protection.command(ownerToken, kp, 'pause', EMAIL_TERMS_VERSION, true), 'paused');
      const paused = await as(bob, 'kp', 'staffSend', { contactId: l6.id, pointId: l6.point, senderId: hello, body: 'Sent while paused', commandKey: key() });
      assert.deepEqual([paused.status, paused.code], ['queued', 'owner_paused']);
      assert.equal(sentTo(l6.address), 0);
      assert.equal(await protection.command(ownerToken, kp, 'resume', EMAIL_TERMS_VERSION, true), 'resumed');
      await makeDue(paused.messageId);
      await email.sweep(kp);
      assert.equal((await row(paused.messageId)).status, 'provider_accepted');
      assert.equal(sentTo(l6.address), 1);

      // 7. Retries: a busy provider, then accepted on the next sweep. Exactly one accepted copy.
      stub.script.push('transient');
      const retried = await as(alice, 'kp', 'staffSend', { contactId: l7.id, pointId: l7.point, senderId: hello, body: 'Retried', commandKey: key() });
      assert.deepEqual([retried.status, retried.code], ['queued', 'retry_scheduled']);
      assert.ok(new Date((await row(retried.messageId)).next_attempt_at).getTime() > Date.now() + 30_000, 'backs off before retrying');
      assert.equal((await email.sweep(kp)).dispatched, 0, 'not retried before its time');
      await makeDue(retried.messageId);
      await email.sweep(kp);
      assert.deepEqual([(await row(retried.messageId)).status, (await row(retried.messageId)).attempts], ['provider_accepted', 2]);
      assert.equal(stub.accepted.filter(m => m.to === l7.address).length, 1);

      // 8. The provider may already have it: looked up, never sent again.
      // 8a. No answer after the provider took it, and its search lags: two empty searches, then found. One provider call.
      stub.script.push('unknown_sent');
      stub.indexDelay = 2;
      const unknown = await as(alice, 'kp', 'staffSend', { contactId: l8.id, pointId: l8.point, senderId: hello, body: 'Timed out', commandKey: key() });
      assert.deepEqual([unknown.status, unknown.code], ['unconfirmed', 'outcome_unknown']);
      assert.equal((await row(unknown.messageId)).hold_reason, 'confirming');
      assert.equal((await email.sweep(kp)).dispatched, 0, 'not looked up before its time');
      for (const look of [1, 2]) {
        await makeDue(unknown.messageId);
        await email.sweep(kp);
        const waitingRow = await row(unknown.messageId);
        assert.deepEqual([waitingRow.status, waitingRow.hold_reason, waitingRow.lookups], ['unconfirmed', 'confirming', look], `empty search ${look}: still unconfirmed`);
        assert.ok(new Date(waitingRow.next_attempt_at).getTime() > Date.now() + 60_000, 'looked up again later, not straight away');
      }
      await makeDue(unknown.messageId);
      await email.sweep(kp);
      assert.equal((await row(unknown.messageId)).status, 'provider_accepted');
      assert.equal(sentTo(l8.address), 1, 'found after the search caught up: one provider call in all');
      stub.indexDelay = 0;
      // 8b. No answer and the provider never took it: still never sent again. After 24 hours it is held for review,
      // shown to staff, and still looked up.
      stub.script.push('unknown_lost');
      const lost = await as(alice, 'kp', 'staffSend', { contactId: l9.id, pointId: l9.point, senderId: hello, body: 'Lost', commandKey: key() });
      assert.equal(lost.status, 'unconfirmed');
      for (let look = 0; look < 3; look += 1) { await makeDue(lost.messageId); await email.sweep(kp); }
      assert.deepEqual([(await row(lost.messageId)).status, (await row(lost.messageId)).hold_reason], ['unconfirmed', 'confirming']);
      await ownerQuery(admin, "UPDATE app_private.ghq_crm_messages SET unconfirmed_since=clock_timestamp()-interval '25 hours' WHERE id=$1", [lost.messageId]);
      await makeDue(lost.messageId);
      await email.sweep(kp);
      const review = await row(lost.messageId);
      assert.deepEqual([review.status, review.hold_reason], ['unconfirmed', 'needs_review']);
      assert.ok(new Date(review.next_attempt_at).getTime() > Date.now() + 5 * 3_600_000, 'still looked up, every 6 hours');
      assert.deepEqual([sentTo(l9.address), stub.accepted.filter(m => m.to === l9.address).length], [1, 0], 'one provider call, never a second');
      const lostView = (await as(alice, 'kp', 'staffLead', { contactId: l9.id })).timeline.find((t: any) => t.type === 'crm.message.queued');
      assert.deepEqual([lostView.delivery.status, lostView.delivery.holdReason], ['unconfirmed', 'needs_review']);
      assert.deepEqual(lostView.delivery.events.map((e: any) => [e.kind, e.code]), [['outcome_unknown', null], ['looked_up', 'not_found'], ['review_needed', 'not_found']]);
      // 8c. A dispatcher that stops after recording the handover (the provider may have been called): when its lease runs
      // out the message is only looked up. One that stops BEFORE the handover never reached the provider: sent once.
      const claimAs = async (messageId: string, handover: boolean) => withTransaction(command, workerDatabaseContext({ workspaceId: kp, requestId: randomUUID() }), async tx => {
        const claimed = (await tx.query("SELECT * FROM app_private.ghq_email_dispatch_claim($1::uuid, 60)", [messageId])).rows[0];
        assert.equal(claimed.outcome, 'send');
        if (handover) assert.equal((await tx.query('SELECT app_private.ghq_email_dispatch_handover($1::uuid,$2::uuid) AS v', [messageId, claimed.lease])).rows[0].v, 'ok');
      });
      const crashedAfter = await call(offService, alice, 'kp', 'staffSend', { contactId: l12.id, pointId: l12.point, senderId: hello, body: 'Crash after handover', commandKey: key() });
      await claimAs(crashedAfter.messageId, true);
      await makeDue(crashedAfter.messageId);
      await email.sweep(kp);
      assert.deepEqual([(await row(crashedAfter.messageId)).status, sentTo(l12.address)], ['unconfirmed', 0], 'never sent after a handover without an answer');
      const crashedBefore = await call(offService, alice, 'kp', 'staffSend', { contactId: l13.id, pointId: l13.point, senderId: hello, body: 'Crash before handover', commandKey: key() });
      await claimAs(crashedBefore.messageId, false);
      await makeDue(crashedBefore.messageId);
      await email.sweep(kp);
      assert.deepEqual([(await row(crashedBefore.messageId)).status, (await row(crashedBefore.messageId)).attempts, sentTo(l13.address)], ['provider_accepted', 2, 1]);
      // Two dispatchers at once on one queued message: one hand-over.
      const raced = await call(offService, bob, 'kp', 'staffSend', { contactId: l9.id, pointId: l9.point, senderId: hello, body: 'Raced', commandKey: key() });
      const before = stub.calls.length;
      const outcomes = await Promise.all([email.dispatch(kp, raced.messageId), email.dispatch(kp, raced.messageId), email.sweep(kp)]);
      assert.equal(stub.calls.length - before, 1, `exactly one provider call (${JSON.stringify(outcomes)})`);

      // 9. Failed delivery on the timeline: refused by the provider, and a bounce after acceptance.
      stub.script.push('reject');
      const rejected = await as(bob, 'kp', 'staffSend', { contactId: l10.id, pointId: l10.point, senderId: hello, subject: 'Offer', body: 'Rejected', commandKey: key() });
      assert.deepEqual([rejected.status, rejected.code], ['failed', 'inactive_recipient']);
      const bounced = await as(bob, 'kp', 'staffSend', { contactId: l10.id, pointId: l10.point, senderId: hello, subject: 'Offer', body: 'Bounces later', commandKey: key() });
      stub.deliveries.set((await row(bounced.messageId)).provider_message_id, { state: 'bounced', code: 'hard_bounce', detail: 'Mailbox does not exist.' });
      await makeDue(bounced.messageId);
      await email.sweep(kp);
      view = await as(alice, 'kp', 'staffLead', { contactId: l10.id });
      const items = view.timeline.filter((t: any) => t.type === 'crm.message.queued');
      assert.deepEqual(items.map((t: any) => [t.actor.name, t.sender.address, t.delivery.status, t.delivery.failureCode]),
        [['Bob Staff', `hello@${DOMAIN}`, 'failed', 'hard_bounce'], ['Bob Staff', `hello@${DOMAIN}`, 'failed', 'inactive_recipient']]);
      assert.deepEqual(items[0].delivery.events.map((e: any) => e.kind), ['provider_accepted', 'bounced']);
      assert.deepEqual(items[1].delivery.events.map((e: any) => [e.kind, e.code]), [['failed', 'inactive_recipient']]);
      const retriedView = (await as(alice, 'kp', 'staffLead', { contactId: l7.id })).timeline.find((t: any) => t.type === 'crm.message.queued');
      assert.deepEqual(retriedView.delivery.events.map((e: any) => [e.kind, e.attempt]), [['retry_scheduled', 1], ['provider_accepted', 2]]);
      const unknownView = (await as(alice, 'kp', 'staffLead', { contactId: l8.id })).timeline.find((t: any) => t.type === 'crm.message.queued');
      assert.deepEqual(unknownView.delivery.events.map((e: any) => [e.kind, e.code]), [['outcome_unknown', null], ['looked_up', 'not_found'], ['reconciled', null]]);

      // 10. Outbound bounces through the real Postmark webhook. Each brand's stored connection is its own source: its own
      // address, secret and server. KPUK's source decides the workspace; the event's ghq_message_id only names a message.
      const kpSecret = `whsec-${kp.slice(0, 8)}-0123456789-abcdef`, piukSecret = `whsec-${piuk.slice(0, 8)}-other-brand-0123456789`;
      const bounces = new EmailBounceService({ config: { sources: [], blockers: [] } });
      bounces.upsertSource({ key: connectionSourceKey(kp), workspaceId: kp, token: null, webhookSecret: kpSecret, serverId: '9100', streams: new Map([['broadcast', 'marketing']]), connection: true });
      bounces.upsertSource({ key: connectionSourceKey(piuk), workspaceId: piuk, token: null, webhookSecret: piukSecret, serverId: '9200', streams: new Map([['broadcast', 'marketing']]), connection: true });
      const counted: string[] = [];
      bounces.setCounter(async input => { counted.push(`${input.workspaceId}:${input.kind}:${input.key}`); });
      bounces.setStaffBounces({ stream: 'outbound', record: input => email.recordBounce(input) });
      const webhook = createPostmarkBounceWebhook({ service: bounces });
      const post = async (workspace: string, secret: string, body: Record<string, unknown>) => {
        const sourceKey = connectionSourceKey(workspace), captured = { status: 0, body: {} as Record<string, any> };
        const req = Object.assign(Readable.from([Buffer.from(JSON.stringify(body))]), { method: 'POST', url: `/api/provider-webhooks/postmark/${sourceKey}`,
          headers: { 'content-type': 'application/json', authorization: `Basic ${Buffer.from(`${sourceKey}:${secret}`).toString('base64')}` },
          socket: { remoteAddress: '10.0.0.9' } }) as unknown as IncomingMessage;
        const res = { writeHead(status: number) { captured.status = status; }, end(text = '') { captured.body = text ? JSON.parse(text) : {}; } } as unknown as ServerResponse;
        await webhook.handle(req, res, new URL(req.url!, 'https://app.example.test'));
        return captured;
      };
      let bounceId = 7000;
      const bounceEvent = (over: Record<string, unknown>) => ({ RecordType: 'Bounce', MessageStream: 'outbound', ID: ++bounceId, Type: 'HardBounce', Inactive: true,
        BouncedAt: new Date().toISOString(), ServerID: 9100, ...over });
      const suppressions = async (workspace: string, address: string) => (await ownerQuery<{ n: number }>(admin, `SELECT count(*)::int AS n
        FROM app.communication_suppression_events s JOIN app.contact_points p ON p.workspace_id=s.workspace_id AND p.id=s.contact_point_id
        WHERE s.workspace_id=$1 AND lower(p.value)=lower($2) AND s.channel='email' AND s.state='suppressed'`, [workspace, address]))[0]!.n;
      // The same address as a Prop Invest UK contact (one workspace holds an address once).
      const piukTwin = randomUUID(), piukTwinPoint = randomUUID();
      await ownerQuery(admin, "INSERT INTO app.contacts(id,workspace_id,display_name,source) VALUES($1,$2,'Synthetic other brand','proof')", [piukTwin, piuk]);
      await ownerQuery(admin, "INSERT INTO app.contact_points(id,workspace_id,contact_id,kind,value,normalized_value,is_primary) VALUES($1,$2,$3,'email',$4,$4,true)",
        [piukTwinPoint, piuk, piukTwin, l11.address]);

      const toBounce = await as(alice, 'kp', 'staffSend', { contactId: l11.id, pointId: l11.point, senderId: hello, subject: 'Viewing', body: 'Will bounce', commandKey: key() });
      assert.equal(toBounce.status, 'provider_accepted');
      const providerId = (await row(toBounce.messageId)).provider_message_id as string;
      // Queued before the bounce arrives (sending off), to be re-checked at dispatch.
      const queuedBefore = await call(offService, bob, 'kp', 'staffSend', { contactId: l11.id, pointId: l11.point, senderId: hello, body: 'Queued before the bounce', commandKey: key() });
      const genuine = { Email: l11.address, MessageID: providerId, Metadata: { ghq_message_id: toBounce.messageId } };

      // Not trusted: a wrong secret, another server, another brand's connection naming KPUK's message, an unknown message,
      // no message id, a message id with another provider id or another recipient. None of them suppresses anyone.
      assert.equal((await post(kp, piukSecret, bounceEvent(genuine))).status, 401);
      assert.equal((await post(kp, kpSecret, bounceEvent({ ...genuine, ServerID: 1 }))).body.outcome, 'ignored');
      const crossEvent = bounceEvent({ ...genuine, ServerID: 9200 });
      const crossBrand = await post(piuk, piukSecret, crossEvent);
      assert.deepEqual([crossBrand.status, crossBrand.body.staff], [200, 'not_found'], 'PIUK\'s connection cannot reach a KPUK message');
      assert.equal((await post(kp, kpSecret, bounceEvent({ ...genuine, Metadata: { ghq_message_id: randomUUID() } }))).body.staff, 'not_found');
      assert.equal((await post(kp, kpSecret, bounceEvent({ ...genuine, Metadata: { ghq_message_id: piukSend.messageId } }))).body.staff, 'not_found',
        'a Prop Invest UK message id on KPUK\'s connection');
      assert.equal((await post(kp, kpSecret, bounceEvent({ ...genuine, Metadata: {} }))).body.outcome, 'ignored');
      assert.equal((await post(kp, kpSecret, bounceEvent({ ...genuine, MessageID: 'other-provider-id' }))).body.staff, 'mismatch');
      assert.equal((await post(kp, kpSecret, bounceEvent({ ...genuine, Email: l10.address }))).body.staff, 'mismatch');
      // A message that never reached the provider (refused at dispatch) cannot bounce.
      assert.equal((await post(kp, kpSecret, bounceEvent({ ...genuine, Email: l4.address, Metadata: { ghq_message_id: waiting.messageId } }))).body.staff, 'not_found');
      assert.deepEqual([await suppressions(kp, l11.address), await suppressions(piuk, l11.address), (await row(toBounce.messageId)).status],
        [0, 0, 'provider_accepted'], 'nothing was suppressed by an untrusted event');

      // The verified bounce: KPUK's own connection, KPUK's message, its provider id and recipient.
      const verified = bounceEvent(genuine);
      const applied = await post(kp, kpSecret, verified);
      assert.deepEqual([applied.status, applied.body.outcome, applied.body.staff], [200, 'hard_bounce', 'recorded']);
      assert.equal((await post(kp, kpSecret, verified)).body.staff, 'replayed', 'Postmark\'s retry changes nothing');
      assert.deepEqual([(await row(toBounce.messageId)).status, (await row(toBounce.messageId)).failure_code], ['failed', 'hard_bounce']);
      assert.deepEqual([await suppressions(kp, l11.address), await suppressions(piuk, l11.address)], [1, 0],
        'the KPUK contact is stopped; the other brand\'s contact with the same address is not');
      assert.ok(counted.includes(`${kp}:hard_bounce:bounce:${verified.ID}`), 'counted for KPUK\'s sender protection');
      // PIUK's own server reporting a bounce counts for PIUK's own sender protection only, never for KPUK's.
      assert.ok(!counted.includes(`${kp}:hard_bounce:bounce:${crossEvent.ID}`) && counted.includes(`${piuk}:hard_bounce:bounce:${crossEvent.ID}`));
      // The next send respects the bounce: refused when queueing, and a message queued before it fails at dispatch.
      await refused(as(alice, 'kp', 'staffSend', { contactId: l11.id, pointId: l11.point, senderId: hello, body: 'Again', commandKey: key() }), 409, 'email_bounced');
      assert.deepEqual(await email.dispatch(kp, queuedBefore.messageId), { status: 'failed', code: 'email_bounced' });
      assert.equal(sentTo(l11.address), 1, 'one send before the bounce, none after');
      // The other brand's contact with the same address can still be written to (Prop Invest UK is held only because its
      // staff email is not switched on here, never because of KPUK's bounce).
      const otherBrand = await as(alice, 'piuk', 'staffSend', { contactId: piukTwin, pointId: piukTwinPoint, senderId: piukSender, body: 'Other brand', commandKey: key() });
      assert.deepEqual([otherBrand.status, otherBrand.code], ['queued', 'brand_not_enabled']);
      // On the timeline: who sent it, from which sender, and that it bounced.
      const l11Items = (await as(bob, 'kp', 'staffLead', { contactId: l11.id })).timeline.filter((t: any) => t.type === 'crm.message.queued');
      const bouncedItem = l11Items.find((t: any) => t.delivery?.messageId === toBounce.messageId);
      assert.deepEqual([bouncedItem.actor.name, bouncedItem.sender.address, bouncedItem.delivery.status, bouncedItem.delivery.failureCode],
        ['Alice Staff', `hello@${DOMAIN}`, 'failed', 'hard_bounce']);
      const refusedItem = l11Items.find((t: any) => t.delivery?.messageId === queuedBefore.messageId);
      assert.deepEqual([refusedItem.actor.name, refusedItem.delivery.status, refusedItem.delivery.failureCode], ['Bob Staff', 'failed', 'email_bounced']);
      assert.deepEqual(bouncedItem.delivery.events.map((e: any) => e.kind), ['provider_accepted', 'bounced']);
      // A spam complaint on a delivered message stops that contact too (as an opt-out), without failing the message.
      const complained = await as(bob, 'kp', 'staffSend', { contactId: l13.id, pointId: l13.point, senderId: hello, body: 'Complained about', commandKey: key() });
      const complaint = await post(kp, kpSecret, { RecordType: 'SpamComplaint', MessageStream: 'outbound', ID: ++bounceId, Type: 'SpamComplaint',
        Email: l13.address, BouncedAt: new Date().toISOString(), ServerID: 9100, MessageID: (await row(complained.messageId)).provider_message_id,
        Metadata: { ghq_message_id: complained.messageId } });
      assert.equal(complaint.body.staff, 'recorded');
      assert.equal((await row(complained.messageId)).status, 'provider_accepted');
      await refused(as(alice, 'kp', 'staffSend', { contactId: l13.id, pointId: l13.point, senderId: hello, body: 'After complaint', commandKey: key() }), 409, 'opted_out');

      // Every hand-over was reserved against KPUK's caps: accepted ones count, refused ones are released.
      const reservations = await ownerQuery<{ state: string; n: number }>(admin, `SELECT state, count(*)::int AS n FROM app_private.email_send_events
        WHERE workspace_id=$1 AND kind='send' AND event_key LIKE 'ghq:%' GROUP BY state ORDER BY state`, [kp]);
      const byState = Object.fromEntries(reservations.map(r => [r.state, r.n]));
      assert.equal(byState.accepted, stub.accepted.length, 'one accepted reservation per accepted email');
      assert.ok((byState.released ?? 0) >= 2, 'the busy and the rejected attempts were released');
      assert.ok(lines.some(line => line.includes('"outcome":"held"')));
      // Nothing was ever handed to a real provider: the stub took every call, and only the stub.
      assert.ok(stub.calls.every(c => c.token.startsWith('srv-token-')));
    } finally {
      await ownerQuery(admin, 'DELETE FROM app_private.ghq_crm_message_events WHERE workspace_id = ANY($1::uuid[])', [[piuk, kp]]).catch(() => undefined);
      for (const table of ['email_send_events', 'email_protection_alerts', 'email_sending_controls', 'email_protection_events', 'email_connection_events', 'email_connections',
        'email_connect_allowlist_events', 'email_connect_allowlist']) {
        await ownerQuery(admin, `DELETE FROM app_private.${table} WHERE workspace_id=$1`, [kp]).catch(() => undefined);
      }
      await Promise.all(pools.map(pool => pool.end().catch(() => undefined)));
      await admin.end();
    }
  });
