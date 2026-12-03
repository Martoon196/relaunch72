/**
 * Customer email replies to KPUK staff email (0164) on a disposable PostgreSQL with the real roles and the real Postmark
 * webhook handler.
 *
 * Synthetic KPUK staff email synthetic leads through the stub provider (nothing reaches anyone). Each send carries its own
 * Message-ID header. Synthetic Postmark inbound payloads then arrive on KPUK's own authenticated connection webhook.
 * Proves: a reply naming that Message-ID, addressed to the business sender and from the lead's address, lands once on that
 * lead's staff timeline as a received message from the same sender (so a staff reply leaves from it); a retried or
 * concurrent delivery of the same reply writes nothing more; a reply without a trustworthy reference, or one whose
 * reference, sender address or recipient does not fit, is kept unattached with its reason in the owner's inbox list and
 * never reaches a timeline; and a reply from or to another brand never reaches KPUK's leads or KPUK's list.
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
import { StaffEmailTransport, StubStaffEmailProvider, staffEmailMessageId } from '../../src/integrations/group-hq-crm/staff-email.js';
import { databaseEligibility, EMAIL_TERMS_VERSION, EmailConnectionVault, PgEmailConnectAllowlist, PgEmailConnectionStore } from '../../src/email-connections/index.js';
import { PgEmailProtectionStore } from '../../src/email-protection/index.js';
import { connectionSourceKey } from '../../src/email-connections/config.js';
import { createPostmarkBounceWebhook, EmailBounceService } from '../../src/email-bounces/index.js';
import { withTransaction } from '../../src/db/transaction.js';
import { requestDatabaseContext, workerDatabaseContext } from '../../src/db/rls.js';

const DOMAIN = 'kpuk-proof.example.com';
const PIUK_DOMAIN = 'piuk-proof.example.com';
const hash = (token: string) => createHash('sha256').update(token).digest();

test('KPUK email replies: matched by Message-ID onto the right lead once; unmatched kept for review; other brands kept apart',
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
      const l1 = await lead(kp, 'rep1'), l2 = await lead(kp, 'rep2'), l3 = await lead(kp, 'rep3'), p1 = await lead(piuk, 'rep4');
      const aliceId = (await as(founder, 'kp', 'staffGrant', { email: alice, displayName: 'Alice Staff' })).userId as string;
      const bobId = (await as(founder, 'kp', 'staffGrant', { email: bob, displayName: 'Bob Staff' })).userId as string;
      const hello = (await as(founder, 'kp', 'senderSave', { channel: 'email', label: 'Key Properties UK', address: `hello@${DOMAIN}` })).senderId as string;
      assert.equal((await as(founder, 'kp', 'senderBind', { senderId: hello, transport: 'postmark_connection' })).transport, 'postmark_connection');
      const dana = `dana-${suffix}@example.test`, danaId = randomUUID();
      await ownerQuery(admin, "INSERT INTO app.users(id,email,display_name,status) VALUES($1,$2,'Dana PIUK','active')", [danaId, dana]);
      await ownerQuery(admin, "INSERT INTO app.workspace_memberships(workspace_id,organization_id,user_id,role,status) VALUES($1,$2,$3,'admin','active')", [piuk, org, danaId]);
      const pHello = (await as(founder, 'piuk', 'senderSave', { channel: 'email', label: 'Prop Invest UK', address: `hello@${PIUK_DOMAIN}` })).senderId as string;

      // The real webhook, with KPUK's and Prop Invest UK's own connection sources (each its own secret), wired as production does.
      const secrets = { [kp]: `whsec-${kp.slice(0, 8)}-0123456789-abcdef`, [piuk]: `whsec-${piuk.slice(0, 8)}-0123456789-abcdef` };
      const bounces = new EmailBounceService({ config: { sources: [], blockers: [] } });
      for (const ws of [kp, piuk]) bounces.upsertSource({ key: connectionSourceKey(ws), workspaceId: ws, token: null, webhookSecret: secrets[ws]!,
        serverId: ws === kp ? '9100' : '9200', streams: new Map([['broadcast', 'marketing']]), connection: true });
      bounces.setStaffBounces({ stream: 'outbound', record: input => email.recordBounce(input) });
      bounces.setStaffInbound({ record: input => email.receive(input.workspaceId, input.payload, input.rawBody) });
      const webhook = createPostmarkBounceWebhook({ service: bounces });
      const post = async (body: unknown, ws = kp, secret = secrets[ws]!) => {
        const sourceKey = connectionSourceKey(ws), captured = { status: 0, body: {} as Record<string, any> };
        const req = Object.assign(Readable.from([Buffer.from(JSON.stringify(body))]), { method: 'POST', url: `/api/provider-webhooks/postmark/${sourceKey}`,
          headers: { 'content-type': 'application/json', authorization: `Basic ${Buffer.from(`${sourceKey}:${secret}`).toString('base64')}` },
          socket: { remoteAddress: '10.0.0.9' } }) as unknown as IncomingMessage;
        const res = { writeHead(status: number) { captured.status = status; }, end(text = '') { captured.body = text ? JSON.parse(text) : {}; } } as unknown as ServerResponse;
        await webhook.handle(req, res, new URL(req.url!, 'https://app.example.test'));
        return captured;
      };
      // A synthetic Postmark inbound payload (the documented shape: no RecordType, MessageStream 'inbound').
      const reply = (o: { from: string; to?: string; inReplyTo?: string; refs?: string[]; id?: string; rfc?: string; text?: string; subject?: string }) => {
        const to = o.to ?? `hello@${DOMAIN}`;
        const headers = [{ Name: 'Message-ID', Value: o.rfc ?? `<${randomUUID()}@mail.example.test>` }, { Name: 'X-Spam-Status', Value: 'No' }];
        if (o.inReplyTo) headers.push({ Name: 'In-Reply-To', Value: o.inReplyTo });
        if (o.refs) headers.push({ Name: 'References', Value: o.refs.join(' ') });
        return { MessageStream: 'inbound', MessageID: o.id ?? randomUUID(), From: `Synthetic Lead <${o.from}>`, FromName: 'Synthetic Lead',
          FromFull: { Email: o.from, Name: 'Synthetic Lead', MailboxHash: '' }, To: to, ToFull: [{ Email: to, Name: '', MailboxHash: '' }],
          Cc: '', CcFull: [], OriginalRecipient: 'abc123@inbound.postmarkapp.com', Subject: o.subject ?? 'Re: Viewing', Date: new Date().toUTCString(),
          TextBody: `${o.text ?? 'Thursday at 10 works for me.'}\n\nOn Tuesday someone wrote:\n> Viewing times`, HtmlBody: '<p>html</p>',
          StrippedTextReply: o.text ?? 'Thursday at 10 works for me.', Tag: '', Headers: headers, Attachments: [] };
      };
      const ref = (messageId: string, domain = DOMAIN) => `<ghq-${messageId}@${domain}>`;
      const received = async (contactId: string) => (await ownerQuery<{ n: number }>(admin,
        "SELECT count(*)::int AS n FROM app.activities WHERE contact_id=$1 AND activity_type='crm.message.received'", [contactId]))[0]!.n;
      const inboundRows = async (ws: string) => ownerQuery<Record<string, any>>(admin,
        'SELECT * FROM app_private.ghq_crm_inbound_emails WHERE workspace_id=$1 ORDER BY created_at', [ws]);

      // Alice emails two leads from KPUK's business sender. Each carries its own Message-ID on the sender's domain.
      const send = async (by: string, to: { id: string; point: string }, subject: string) => {
        const sent = await as(by, 'kp', 'staffSend', { contactId: to.id, pointId: to.point, senderId: hello, subject, body: 'Viewing times attached.', commandKey: key() });
        assert.equal(sent.status, 'provider_accepted');
        return sent.messageId as string;
      };
      const m1 = await send(alice, l1, 'Viewing on Thursday'), m2 = await send(bob, l2, 'Your valuation');
      assert.equal(stub.accepted.find(m => m.messageId === m1)!.rfcMessageId, `<ghq-${m1}@${DOMAIN}>`);
      assert.equal(staffEmailMessageId(m1, `hello@${DOMAIN}`), ref(m1));
      // A KPUK email still queued (sending off for it): it was never handed over, so nobody can be replying to it.
      const queued = (await call(offService, alice, 'kp', 'staffSend', { contactId: l3.id, pointId: l3.point, senderId: hello, subject: 'Queued',
        body: 'Not handed over.', commandKey: key() })).messageId as string;
      assert.equal((await row(queued)).status, 'queued');
      // A Prop Invest UK email (its own brand and domain), marked as handed to its provider.
      const pm = (await as(founder, 'piuk', 'staffSend', { contactId: p1.id, pointId: p1.point, senderId: pHello, subject: 'PIUK', body: 'PIUK email.',
        commandKey: key() })).messageId as string;
      await ownerQuery(admin, "UPDATE app_private.ghq_crm_messages SET provider_message_id='pm-piuk-proof-1' WHERE id=$1", [pm]);

      // ---- correct matching --------------------------------------------------------------------------------------------
      const good = reply({ from: l1.address.toUpperCase(), inReplyTo: ref(m1), refs: [`<older-thread@mail.example.test>`, ref(m1)] });
      let r = await post(good);
      assert.deepEqual([r.status, r.body.outcome, r.body.inbound, r.body.replayed], [200, 'inbound', 'matched', false]);
      assert.equal(await received(l1.id), 1);
      const leadView = await as(bob, 'kp', 'staffLead', { contactId: l1.id });
      const item = leadView.timeline.find((t: any) => t.type === 'crm.message.received');
      assert.equal(item.actor.name, 'Customer (inbound)');
      assert.equal(item.body, 'Thursday at 10 works for me.', 'the reply text without the quoted email');
      assert.deepEqual([item.sender.id, item.sender.address, item.delivery.status], [hello, `hello@${DOMAIN}`, 'received']);
      assert.deepEqual([item.replyTo.messageId, item.replyTo.subject, item.replyTo.sentBy.name], [m1, 'Viewing on Thursday', 'Alice Staff']);
      const inbound = leadView.messages.find((m: any) => m.direction === 'inbound');
      assert.deepEqual([inbound.subject, inbound.sender.id, inbound.pointId, inbound.status], ['Re: Viewing', hello, l1.point, 'received']);
      // Staff answer it from the desk: the reply leaves from the sender the customer wrote to (0160), once.
      const answered = await as(bob, 'kp', 'staffSend', { contactId: l1.id, inReplyToMessageId: inbound.id, body: 'See you Thursday.', commandKey: key() });
      assert.deepEqual([answered.senderId, answered.status], [hello, 'provider_accepted']);

      // ---- duplicate delivery -------------------------------------------------------------------------------------------
      r = await post(good);
      assert.deepEqual([r.status, r.body.inbound, r.body.replayed], [200, 'matched', true]);
      // Postmark re-processing the same email under a new inbound id: the same Message-ID header, still once.
      r = await post({ ...good, MessageID: randomUUID() });
      assert.deepEqual([r.status, r.body.inbound, r.body.replayed], [200, 'matched', true]);
      // Two deliveries of another reply at the same moment: one record, one timeline entry.
      const twice = reply({ from: l2.address, inReplyTo: ref(m2), text: 'Please call me.' });
      const both = await Promise.all([post(twice), post(twice)]);
      assert.deepEqual(both.map(b => b.status), [200, 200]);
      assert.deepEqual(both.map(b => b.body.replayed).sort(), [false, true]);
      assert.equal(await received(l1.id), 1);
      assert.equal(await received(l2.id), 1);
      assert.equal((await ownerQuery<{ n: number }>(admin, "SELECT count(*)::int AS n FROM app_private.ghq_crm_messages WHERE workspace_id=$1 AND direction='inbound'", [kp]))[0]!.n, 2);

      // ---- unmatched replies are kept for review, never attached by a guess ----------------------------------------------
      const unmatched: [string, unknown][] = [
        ['no_reference', reply({ from: l1.address, subject: 'New question' })],                                  // the lead's own address, no reference
        ['unknown_reference', reply({ from: l1.address, inReplyTo: ref(randomUUID()) })],                         // a made-up staff email id
        ['unknown_reference', reply({ from: l1.address, inReplyTo: ref(m1, 'elsewhere.example.test') })],         // our id on another domain
        ['unknown_reference', reply({ from: l3.address, inReplyTo: ref(queued) })],                                // an email never handed over
        ['unknown_reference', reply({ from: p1.address, inReplyTo: ref(pm, PIUK_DOMAIN) })],                       // another brand's email
        ['sender_mismatch', reply({ from: `forwarded-${suffix}@example.test`, inReplyTo: ref(m1) })],             // someone else replying
        ['recipient_mismatch', reply({ from: l1.address, to: `sales@${DOMAIN}`, inReplyTo: ref(m1) })],           // not to the sender it came from
        ['ambiguous', reply({ from: l1.address, refs: [ref(m1), ref(m2)] })],                                       // names two leads' emails
      ];
      for (const [reason, payload] of unmatched) {
        r = await post(payload);
        assert.deepEqual([r.status, r.body.inbound, r.body.replayed], [200, 'unmatched', false], reason);
      }
      assert.equal(await received(l1.id), 1, 'nothing unmatched reaches a timeline');
      assert.equal(await received(l2.id), 1);
      assert.equal(await received(l3.id), 0);
      assert.equal(await received(p1.id), 0);
      // A retried unmatched reply is also recorded once.
      r = await post(unmatched[0]![1]);
      assert.deepEqual([r.body.inbound, r.body.replayed], ['unmatched', true]);
      const kpRows = await inboundRows(kp);
      assert.deepEqual(kpRows.filter(x => x.outcome === 'unmatched').map(x => x.reason), unmatched.map(([reason]) => reason));
      assert.ok(kpRows.every(x => x.outcome === 'unmatched' ? x.message_id === null && x.contact_id === null : x.message_id !== null));

      // The owner's list: unmatched replies with who wrote, to whom, what, why, and which staff email they named.
      const list = await as(founder, 'kp', 'staffEmailInbound', { outcome: 'unmatched' });
      assert.equal(list.replies.length, unmatched.length);
      const forwarded = list.replies.find((x: any) => x.reason === 'sender_mismatch');
      assert.deepEqual([forwarded.from.address, [...forwarded.to].sort(), forwarded.repliedTo.messageId, forwarded.repliedTo.contact.name, forwarded.repliedTo.sentBy.name,
        forwarded.repliedTo.sender.address, forwarded.contact], [`forwarded-${suffix}@example.test`, ['abc123@inbound.postmarkapp.com', `hello@${DOMAIN}`],
        m1, 'Synthetic rep1', 'Alice Staff', `hello@${DOMAIN}`, null]);
      const fresh = list.replies.find((x: any) => x.reason === 'no_reference');
      assert.deepEqual([fresh.subject, fresh.body, fresh.repliedTo], ['New question', 'Thursday at 10 works for me.', null]);
      const matched = await as(founder, 'kp', 'staffEmailInbound', { outcome: 'matched' });
      assert.deepEqual(matched.replies.map((x: any) => x.contact.name).sort(), ['Synthetic rep1', 'Synthetic rep2']);

      // ---- another brand ------------------------------------------------------------------------------------------------
      // A reply to a KPUK email that reaches Prop Invest UK's own webhook stays there, unattached; KPUK never sees it.
      r = await post(reply({ from: l1.address, inReplyTo: ref(m1), text: 'Wrong inbox.' }), piuk);
      assert.deepEqual([r.status, r.body.inbound], [200, 'unmatched']);
      assert.equal(await received(l1.id), 1);
      assert.deepEqual((await inboundRows(piuk)).map(x => [x.outcome, x.reason, x.replied_message_id]), [['unmatched', 'unknown_reference', null]]);
      assert.equal((await as(founder, 'kp', 'staffEmailInbound', { outcome: 'unmatched' })).replies.length, unmatched.length);
      assert.equal((await call(service, dana, 'piuk', 'staffEmailInbound', {})).replies.length, 1, 'Prop Invest UK\'s own owner sees its own');
      // KPUK's secret on Prop Invest UK's address, and a wrong secret: refused, nothing read or recorded.
      r = await post(reply({ from: l1.address, inReplyTo: ref(m1) }), piuk, secrets[kp]);
      assert.equal(r.status, 401);
      r = await post(reply({ from: l1.address, inReplyTo: ref(m1) }), kp, 'wrong-secret-0123456789');
      assert.equal(r.status, 401);
      assert.equal((await inboundRows(piuk)).length, 1);

      // ---- who may read replies ----------------------------------------------------------------------------------------
      await refused(as(alice, 'kp', 'staffEmailInbound', {}), 403, 'owner_only');
      await refused(call(service, dana, 'kp', 'staffEmailInbound', {}), 403, 'forbidden_scope');
      await refused(as(founder, 'kp', 'staffEmailInbound', { outcome: 'everything' }), 400, 'invalid_request');
      // A person can never record a reply (only the webhook's worker context can), and a worker cannot list them.
      await assert.rejects(withTransaction(command, requestDatabaseContext({ workspaceId: kp, userId: owner, requestId: randomUUID() }), tx =>
        tx.query("SELECT * FROM app_private.ghq_email_inbound_record('x',$1,null,'a@example.test',null,'{}','s','b',0,'{}',now())", [hash('x')])), /ghq:forbidden/);
      await assert.rejects(withTransaction(command, workerDatabaseContext({ workspaceId: kp, requestId: randomUUID() }), tx =>
        tx.query("SELECT * FROM app_private.ghq_email_inbound('unmatched', 10)")), /ghq:forbidden/);

      // A payload that is not a readable inbound email (no provider id) is answered and records nothing.
      const unreadable: Record<string, unknown> = { ...reply({ from: l1.address, inReplyTo: ref(m1) }) }; delete unreadable.MessageID;
      r = await post(unreadable);
      assert.deepEqual([r.status, r.body.inbound], [200, 'ignored']);
      assert.equal((await inboundRows(kp)).length, kpRows.length);
      // Nothing about a reply ever sent anything: three staff sends reached the stub, the desk reply being the third.
      assert.equal(stub.calls.length, 3);
      assert.ok(lines.some(line => line.includes('inbound_matched')));
    } finally {
      await ownerQuery(admin, 'DELETE FROM app_private.ghq_crm_inbound_emails WHERE workspace_id = ANY($1::uuid[])', [[piuk, kp]]).catch(() => undefined);
      await ownerQuery(admin, 'DELETE FROM app_private.ghq_crm_message_events WHERE workspace_id = ANY($1::uuid[])', [[piuk, kp]]).catch(() => undefined);
      for (const table of ['email_send_events', 'email_protection_alerts', 'email_sending_controls', 'email_protection_events', 'email_connection_events', 'email_connections',
        'email_connect_allowlist_events', 'email_connect_allowlist']) {
        await ownerQuery(admin, `DELETE FROM app_private.${table} WHERE workspace_id=$1`, [kp]).catch(() => undefined);
      }
      await Promise.all(pools.map(pool => pool.end().catch(() => undefined)));
      await admin.end();
    }
  });
