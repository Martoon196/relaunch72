/**
 * The owner's review of KPUK staff email the provider may have (0163) on a disposable PostgreSQL with the real roles.
 *
 * Synthetic KPUK staff send synthetic leads email through the stub provider (nothing reaches anyone), and the stub loses
 * the answer, so 0162 holds each message unconfirmed and, after 24 hours of empty look-ups, for review. Proves: the owner's
 * list shows who sent each one, when it was handed to the provider and what the provider has confirmed (nothing, until it
 * answers); only the brand's owner can list or close a review, only for a message of that brand held for review now; a
 * close records the owner's name, the time, the reason and the outcome ('unconfirmed') beside the message, in its history
 * and on the lead timeline, and never changes, sends or marks delivered the message; the same form twice is one review, a
 * second or concurrent close is refused; and late provider answers after the close (found, delivered, bounced) still
 * settle the message through 0162's own look-ups and webhook, with the review kept as it was.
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

const DOMAIN = 'kpuk-proof.example.com';
const hash = (token: string) => createHash('sha256').update(token).digest();

test('KPUK staff email review: owner-only close as unconfirmed, audit trail, duplicates, late provider events, never resent',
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
      const lead = async (workspace: string, name: string) => {
        const id = randomUUID(), point = randomUUID(), address = `${name}-${suffix}@example.test`;
        await ownerQuery(admin, "INSERT INTO app.contacts(id,workspace_id,display_name,source) VALUES($1,$2,$3,'proof')", [id, workspace, `Synthetic ${name}`]);
        await ownerQuery(admin, "INSERT INTO app.contact_points(id,workspace_id,contact_id,kind,value,normalized_value,is_primary) VALUES($1,$2,$3,'email',$4,$4,true)",
          [point, workspace, id, address]);
        return { id, point, address };
      };
      const l1 = await lead(kp, 'rev1'), l2 = await lead(kp, 'rev2'), l3 = await lead(kp, 'rev3'), l4 = await lead(kp, 'rev4'),
        l5 = await lead(kp, 'rev5'), l6 = await lead(kp, 'rev6');
      const aliceId = (await as(founder, 'kp', 'staffGrant', { email: alice, displayName: 'Alice Staff' })).userId as string;
      const bobId = (await as(founder, 'kp', 'staffGrant', { email: bob, displayName: 'Bob Staff' })).userId as string;
      const hello = (await as(founder, 'kp', 'senderSave', { channel: 'email', label: 'Key Properties UK', address: `hello@${DOMAIN}` })).senderId as string;
      assert.equal((await as(founder, 'kp', 'senderBind', { senderId: hello, transport: 'postmark_connection' })).transport, 'postmark_connection');
      // A manager of Prop Invest UK only (another brand of the same organisation).
      const dana = `dana-${suffix}@example.test`, danaId = randomUUID();
      await ownerQuery(admin, "INSERT INTO app.users(id,email,display_name,status) VALUES($1,$2,'Dana PIUK','active')", [danaId, dana]);
      await ownerQuery(admin, "INSERT INTO app.workspace_memberships(workspace_id,organization_id,user_id,role,status) VALUES($1,$2,$3,'admin','active')", [piuk, org, danaId]);

      // Held for review: handed to the stub, no answer, nothing found for 24 hours. 'sent': the stub did take it (it can
      // be found or bounce later); 'lost': it never did.
      const hold = async (by: string, to: { id: string; point: string }, body: string, kind: 'unknown_sent' | 'unknown_lost', review = true) => {
        stub.script.push(kind);
        const sent = await as(by, 'kp', 'staffSend', { contactId: to.id, pointId: to.point, senderId: hello, subject: 'Viewing', body, commandKey: key() });
        assert.equal(sent.status, 'unconfirmed');
        await makeDue(sent.messageId); await email.sweep(kp);
        if (review) {
          await ownerQuery(admin, "UPDATE app_private.ghq_crm_messages SET unconfirmed_since=clock_timestamp()-interval '25 hours' WHERE id=$1", [sent.messageId]);
          await makeDue(sent.messageId); await email.sweep(kp);
        }
        const r = await row(sent.messageId);
        assert.deepEqual([r.status, r.hold_reason], ['unconfirmed', review ? 'needs_review' : 'confirming']);
        return sent.messageId as string;
      };
      stub.indexDelay = 1000;                                   // the provider's search finds nothing for now
      const lost = await hold(alice, l1, 'Lost answer', 'unknown_lost');
      const laterFound = await hold(bob, l2, 'Found later', 'unknown_sent');
      const laterBounced = await hold(alice, l3, 'Bounces later', 'unknown_sent');
      const foundFirst = await hold(bob, l4, 'Found before the review', 'unknown_sent');
      const confirming = await hold(alice, l5, 'Under 24 hours', 'unknown_lost', false);
      const accepted = await as(alice, 'kp', 'staffSend', { contactId: l6.id, pointId: l6.point, senderId: hello, body: 'Accepted', commandKey: key() });
      assert.equal(accepted.status, 'provider_accepted');
      const calls = (id: string) => stub.calls.filter(c => c.messageId === id).length;

      // The owner's list: the four held messages, oldest first, with who sent each, when it went to the provider and
      // what the provider has confirmed (nothing yet). Under 24 hours and accepted email are not listed.
      let list = await as(founder, 'kp', 'staffEmailReviews');
      assert.deepEqual(list.open.map((i: any) => i.messageId).sort(), [lost, laterFound, laterBounced, foundFirst].sort());
      assert.deepEqual(list.closed, []);
      const item = list.open.find((i: any) => i.messageId === lost);
      assert.deepEqual([item.sentBy.name, item.sentBy.userId, item.contact.name, item.to, item.sender.address, item.subject, item.status, item.holdReason],
        ['Alice Staff', aliceId, 'Synthetic rev1', l1.address, `hello@${DOMAIN}`, 'Viewing', 'unconfirmed', 'needs_review']);
      assert.ok(item.attemptedAt && item.queuedAt && item.attemptedAt >= item.queuedAt, 'when it was handed to the provider');
      assert.deepEqual([item.provider.confirmed, item.provider.lookups >= 2, item.review], ['none', true, null]);
      assert.ok(item.provider.lastLookedAt && item.provider.nextLookupAt, 'last and next look-up shown');
      assert.equal(list.open.find((i: any) => i.messageId === laterFound).sentBy.name, 'Bob Staff');

      // Brand permissions. Staff cannot list or close; a manager of another brand cannot reach KPUK at all; KPUK's
      // message through Prop Invest UK is not found; no user, no review (the database refuses as well).
      const close = (actor: string, brand: string, messageId: string, extra: Record<string, unknown> = {}) =>
        as(actor, brand, 'staffEmailReviewClose', { messageId, outcome: 'unconfirmed', reason: 'Checked with the contact: not received.', commandKey: key(), ...extra });
      await refused(as(alice, 'kp', 'staffEmailReviews'), 403, 'owner_only');
      await refused(close(alice, 'kp', lost), 403, 'owner_only');
      await refused(as(dana, 'kp', 'staffEmailReviews'), 403, 'forbidden_scope');
      await refused(close(dana, 'kp', lost), 403, 'forbidden_scope');
      assert.deepEqual((await as(dana, 'piuk', 'staffEmailReviews')).open, [], 'Prop Invest UK\'s list has no KPUK email');
      await refused(close(dana, 'piuk', lost), 404, 'not_found');
      await refused(close(founder, 'piuk', lost), 404, 'not_found');
      await assert.rejects(withTransaction(command, workerDatabaseContext({ workspaceId: kp, requestId: randomUUID() }), tx =>
        tx.query("SELECT * FROM app_private.ghq_email_review_close('k-worker',$1,$2::uuid,'unconfirmed','x','Worker',NULL)", [Buffer.alloc(32), lost])),
        /ghq:forbidden/);
      // Only 'unconfirmed', with a reason; only a message held for review now.
      await refused(close(founder, 'kp', lost, { outcome: 'delivered' }), 400, 'invalid_request');
      await refused(close(founder, 'kp', lost, { reason: '   ' }), 400);
      await refused(close(founder, 'kp', confirming), 409, 'review_not_open');
      await refused(close(founder, 'kp', accepted.messageId), 409, 'review_not_open');
      await refused(close(founder, 'kp', randomUUID()), 404, 'not_found');

      // The owner closes the lost one. The same form twice is one review; the same key with another reason, a new form,
      // and two closes at once are refused. Nothing about the message changes.
      const before = await row(lost);
      const closeKey = key(), reason = 'Called the landlord: no email arrived. Will send a fresh one from the desk.';
      const c1 = await as(founder, 'kp', 'staffEmailReviewClose', { messageId: lost, outcome: 'unconfirmed', reason, commandKey: closeKey });
      const c2 = await as(founder, 'kp', 'staffEmailReviewClose', { messageId: lost, outcome: 'unconfirmed', reason, commandKey: closeKey });
      assert.deepEqual([c1.disposition, c2.disposition, c2.reviewId, c2.activityId, c1.messageStatus], ['applied', 'replayed', c1.reviewId, c1.activityId, 'unconfirmed']);
      await refused(as(founder, 'kp', 'staffEmailReviewClose', { messageId: lost, outcome: 'unconfirmed', reason: 'Other', commandKey: closeKey }), 409, 'request_conflict');
      await refused(close(founder, 'kp', lost), 409, 'review_closed');
      const raced = await Promise.allSettled([close(founder, 'kp', laterFound), close(founder, 'kp', laterFound)]);
      assert.deepEqual(raced.map(r => r.status).sort(), ['fulfilled', 'rejected'], 'two closes at once: one review');
      const lostRace = raced.find(r => r.status === 'rejected') as PromiseRejectedResult;
      assert.ok(lostRace.reason instanceof InboxCrmError && lostRace.reason.code === 'review_closed');
      const after = await row(lost);
      for (const column of ['status', 'hold_reason', 'attempts', 'lookups', 'next_attempt_at', 'unconfirmed_since', 'provider_message_id', 'settled_at', 'error'])
        assert.deepEqual(after[column], before[column], `closing a review does not change ${column}`);

      // The audit trail: the review row, one history line and one timeline activity, all naming the owner.
      const rev = (await ownerQuery<Record<string, any>>(admin, 'SELECT * FROM app_private.ghq_crm_message_reviews WHERE message_id=$1', [lost]))[0]!;
      assert.deepEqual([rev.closed_by_user_id, rev.closed_by_name, rev.outcome, rev.reason, rev.message_status, rev.activity_id, rev.workspace_id],
        [owner, 'Founder', 'unconfirmed', reason, 'unconfirmed', c1.activityId, kp]);
      assert.ok(rev.closed_at instanceof Date && rev.lookups === before.lookups && rev.attempted_at instanceof Date);
      const activity = (await ownerQuery<Record<string, any>>(admin, 'SELECT * FROM app.activities WHERE id=$1', [c1.activityId]))[0]!;
      assert.deepEqual([activity.activity_type, activity.actor_kind, activity.actor_user_id, activity.contact_id, activity.body, activity.metadata.outcome,
        activity.metadata.messageId, activity.metadata.actorName], ['crm.message.review_closed', 'user', owner, l1.id, reason, 'unconfirmed', lost, 'Founder']);
      const history = await ownerQuery<Record<string, any>>(admin, "SELECT kind, code FROM app_private.ghq_crm_message_events WHERE message_id=$1 ORDER BY at, id", [lost]);
      assert.deepEqual(history.map(e => e.kind).filter(k => k === 'review_closed'), ['review_closed']);
      assert.equal(history.at(-1)!.code, 'unconfirmed');
      assert.equal((await ownerQuery<{ n: number }>(admin, "SELECT count(*)::int AS n FROM app.activities WHERE workspace_id=$1 AND activity_type='crm.message.review_closed'", [kp]))[0]!.n, 2);

      // On the lead timeline, for staff too: the owner's close with its reason, and the email still not confirmed, never
      // shown as delivered.
      let view = await as(alice, 'kp', 'staffLead', { contactId: l1.id });
      const closedItem = view.timeline.find((t: any) => t.type === 'crm.message.review_closed');
      assert.deepEqual([closedItem.actor.name, closedItem.actor.userId, closedItem.body, closedItem.details.outcome, closedItem.delivery.messageId,
        closedItem.delivery.status, closedItem.sender.address], ['Founder', owner, reason, 'unconfirmed', lost, 'unconfirmed', `hello@${DOMAIN}`]);
      const sentItem = view.timeline.find((t: any) => t.type === 'crm.message.queued');
      assert.deepEqual([sentItem.actor.name, sentItem.delivery.status, sentItem.delivery.review.closedBy.name, sentItem.delivery.review.reason,
        sentItem.delivery.review.outcome], ['Alice Staff', 'unconfirmed', 'Founder', reason, 'unconfirmed']);
      assert.ok(sentItem.delivery.events.some((e: any) => e.kind === 'review_closed'));

      // Still looked up, never sent again, after the close.
      for (let look = 0; look < 2; look += 1) { await makeDue(lost); await email.sweep(kp); }
      assert.deepEqual([(await row(lost)).status, (await row(lost)).lookups > before.lookups, calls(lost)], ['unconfirmed', true, 1]);
      list = await as(founder, 'kp', 'staffEmailReviews');
      assert.ok(!list.open.some((i: any) => i.messageId === lost));
      const closedLost = list.closed.find((i: any) => i.messageId === lost);
      assert.deepEqual([closedLost.review.closedBy.name, closedLost.review.reason, closedLost.review.outcome, closedLost.provider.confirmed, closedLost.status],
        ['Founder', reason, 'unconfirmed', 'none', 'unconfirmed']);

      // Late provider events after the close, through 0162's own paths. Found by a later look-up, then delivered.
      stub.indexDelay = 0;
      await makeDue(laterFound); await email.sweep(kp);
      assert.equal((await row(laterFound)).status, 'provider_accepted');
      stub.deliveries.set((await row(laterFound)).provider_message_id, { state: 'delivered' });
      await makeDue(laterFound); await email.sweep(kp);
      assert.deepEqual([(await row(laterFound)).status, calls(laterFound)], ['delivered', 1], 'delivered on the provider\'s word, sent once');
      // A bounce through KPUK's own webhook for the one closed a moment ago.
      await close(founder, 'kp', laterBounced);
      const kpSecret = `whsec-${kp.slice(0, 8)}-0123456789-abcdef`;
      const bounces = new EmailBounceService({ config: { sources: [], blockers: [] } });
      bounces.upsertSource({ key: connectionSourceKey(kp), workspaceId: kp, token: null, webhookSecret: kpSecret, serverId: '9100', streams: new Map([['broadcast', 'marketing']]), connection: true });
      bounces.setStaffBounces({ stream: 'outbound', record: input => email.recordBounce(input) });
      const webhook = createPostmarkBounceWebhook({ service: bounces });
      const post = async (body: Record<string, unknown>) => {
        const sourceKey = connectionSourceKey(kp), captured = { status: 0, body: {} as Record<string, any> };
        const req = Object.assign(Readable.from([Buffer.from(JSON.stringify(body))]), { method: 'POST', url: `/api/provider-webhooks/postmark/${sourceKey}`,
          headers: { 'content-type': 'application/json', authorization: `Basic ${Buffer.from(`${sourceKey}:${kpSecret}`).toString('base64')}` },
          socket: { remoteAddress: '10.0.0.9' } }) as unknown as IncomingMessage;
        const res = { writeHead(status: number) { captured.status = status; }, end(text = '') { captured.body = text ? JSON.parse(text) : {}; } } as unknown as ServerResponse;
        await webhook.handle(req, res, new URL(req.url!, 'https://app.example.test'));
        return captured;
      };
      const stubId = stub.accepted.find(m => m.messageId === laterBounced)!.providerMessageId;
      const bounce = { RecordType: 'Bounce', MessageStream: 'outbound', ID: 8101, Type: 'HardBounce', Inactive: true, BouncedAt: new Date().toISOString(),
        ServerID: 9100, Email: l3.address, MessageID: stubId, Metadata: { ghq_message_id: laterBounced } };
      assert.equal((await post(bounce)).body.staff, 'recorded');
      assert.equal((await post(bounce)).body.staff, 'replayed', 'Postmark\'s retry changes nothing');
      assert.deepEqual([(await row(laterBounced)).status, (await row(laterBounced)).failure_code, calls(laterBounced)], ['failed', 'hard_bounce', 1]);
      // Found before the owner got to it (the owner's list was read earlier): no longer open, so it cannot be closed.
      await makeDue(foundFirst); await email.sweep(kp);
      assert.equal((await row(foundFirst)).status, 'provider_accepted');
      await refused(close(founder, 'kp', foundFirst), 409, 'review_not_open');

      // The owner's list after the late events: nothing open; each closed review kept as it was, beside what the provider
      // has confirmed since.
      list = await as(founder, 'kp', 'staffEmailReviews');
      assert.deepEqual(list.open, []);
      const closedBy = (id: string) => list.closed.find((i: any) => i.messageId === id);
      assert.deepEqual([closedBy(laterFound).provider.confirmed, closedBy(laterFound).status, closedBy(laterFound).review.outcome,
        closedBy(laterFound).review.messageStatusAtClose], ['delivered', 'delivered', 'unconfirmed', 'unconfirmed']);
      assert.deepEqual([closedBy(laterBounced).provider.confirmed, closedBy(laterBounced).provider.code, closedBy(laterBounced).review.closedBy.name],
        ['bounced', 'hard_bounce', 'Founder']);
      assert.ok(closedBy(laterBounced).attemptedAt, 'the attempt time survives the late answer');
      assert.equal(closedBy(lost).provider.confirmed, 'none');
      assert.equal(closedBy(foundFirst), undefined);
      // The timeline shows the late delivery with the review still beside it.
      view = await as(bob, 'kp', 'staffLead', { contactId: l2.id });
      const found = view.timeline.find((t: any) => t.type === 'crm.message.queued');
      assert.deepEqual([found.delivery.status, found.delivery.review.outcome, found.delivery.events.map((e: any) => e.kind).slice(-3)],
        ['delivered', 'unconfirmed', ['review_closed', 'reconciled', 'delivered']]);
      // Nothing was ever sent twice, and nothing went to a real provider.
      for (const id of [lost, laterFound, laterBounced, foundFirst, confirming]) assert.equal(calls(id), 1, `one provider call for ${id}`);
      assert.ok(stub.calls.every(c => c.token.startsWith('srv-token-')));
      assert.equal(bobId.length, 36);
    } finally {
      await ownerQuery(admin, 'DELETE FROM app_private.ghq_crm_message_reviews WHERE workspace_id = ANY($1::uuid[])', [[piuk, kp]]).catch(() => undefined);
      await ownerQuery(admin, 'DELETE FROM app_private.ghq_crm_message_events WHERE workspace_id = ANY($1::uuid[])', [[piuk, kp]]).catch(() => undefined);
      for (const table of ['email_send_events', 'email_protection_alerts', 'email_sending_controls', 'email_protection_events', 'email_connection_events', 'email_connections',
        'email_connect_allowlist_events', 'email_connect_allowlist']) {
        await ownerQuery(admin, `DELETE FROM app_private.${table} WHERE workspace_id=$1`, [kp]).catch(() => undefined);
      }
      await Promise.all(pools.map(pool => pool.end().catch(() => undefined)));
      await admin.end();
    }
  });
