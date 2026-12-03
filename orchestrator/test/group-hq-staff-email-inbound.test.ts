/**
 * Reading a Postmark inbound payload for staff email replies (0164), and the webhook routing it only for a stored
 * connection that takes replies. Synthetic payloads only; the database matching is proven in
 * test/db/group-hq-staff-email-replies.integration.test.ts.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { randomUUID } from 'node:crypto';
import { Readable } from 'node:stream';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { isPostmarkInbound, messageIdsIn, readPostmarkInbound } from '../src/integrations/group-hq-crm/staff-email-inbound.js';
import { staffEmailMessageId } from '../src/integrations/group-hq-crm/staff-email.js';
import { createPostmarkBounceWebhook, EmailBounceService } from '../src/email-bounces/index.js';

const KP = '6f0c6f7e-3a52-4b8e-9d55-1d2f2f0c9a11';
const inbound = (extra: Record<string, unknown> = {}) => ({
  MessageStream: 'inbound', MessageID: 'a8c1f0de-5b1e-4c3e-9a2b-0f6d7e8c9b10', From: 'Lead Person <Lead.Person@Example.TEST>',
  FromName: 'Lead Person', FromFull: { Email: 'Lead.Person@Example.TEST', Name: 'Lead Person', MailboxHash: '' },
  To: 'Key Properties UK <hello@kpuk.example.test>', ToFull: [{ Email: 'hello@kpuk.example.test', Name: 'Key Properties UK', MailboxHash: '' }],
  Cc: 'other@example.test', CcFull: [{ Email: 'Other@Example.test', Name: '', MailboxHash: '' }], OriginalRecipient: 'hash@inbound.postmarkapp.com',
  Subject: 'Re: Viewing', Date: 'Thu, 3 Dec 2026 10:00:00 +0000', TextBody: 'Yes.\n\n> quoted', StrippedTextReply: 'Yes.', Tag: '',
  Headers: [{ Name: 'Message-ID', Value: '<CAF123@mail.example.test>' },
    { Name: 'In-Reply-To', Value: '<ghq-0b6e2d41-55aa-4c11-9d2e-7f00aa11bb22@kpuk.example.test>' },
    { Name: 'References', Value: '<older@mail.example.test>\r\n <GHQ-0B6E2D41-55AA-4C11-9D2E-7F00AA11BB22@KPUK.example.test>' }],
  Attachments: [{ Name: 'a.pdf', Content: '', ContentType: 'application/pdf', ContentLength: 1 }], ...extra });

test('a staff email Message-ID is ghq-<message id> on the sender\'s own domain', () => {
  assert.equal(staffEmailMessageId('0B6E2D41-55AA-4C11-9D2E-7F00AA11BB22', 'Hello@KPUK.example.test'),
    '<ghq-0b6e2d41-55aa-4c11-9d2e-7f00aa11bb22@kpuk.example.test>');
});

test('only a Postmark inbound payload is read as a reply; bounces and other events are not', () => {
  assert.equal(isPostmarkInbound(inbound()), true);
  assert.equal(isPostmarkInbound({ RecordType: 'Bounce', MessageStream: 'outbound', Email: 'x@example.test' }), false);
  assert.equal(isPostmarkInbound(inbound({ RecordType: 'Inbound' })), false);
  assert.equal(isPostmarkInbound(inbound({ MessageStream: 'outbound' })), false);
  assert.equal(isPostmarkInbound([inbound()]), false);
  assert.equal(isPostmarkInbound(null), false);
});

test('a reply: its provider id, sender, every recipient, the reply text and the Message-IDs it names', () => {
  const email = readPostmarkInbound(inbound(), Buffer.from('raw'), () => Date.parse('2026-12-03T12:00:00Z'))!;
  assert.equal(email.providerInboundId, 'a8c1f0de-5b1e-4c3e-9a2b-0f6d7e8c9b10');
  assert.equal(email.rfcMessageId, '<caf123@mail.example.test>');
  assert.equal(email.from, 'lead.person@example.test');
  assert.equal(email.fromName, 'Lead Person');
  assert.deepEqual([...email.recipients].sort(), ['hash@inbound.postmarkapp.com', 'hello@kpuk.example.test', 'other@example.test']);
  assert.equal(email.body, 'Yes.', 'the reply without the quoted email');
  assert.equal(email.subject, 'Re: Viewing');
  assert.equal(email.attachments, 1);
  assert.deepEqual(email.refs, ['ghq-0b6e2d41-55aa-4c11-9d2e-7f00aa11bb22@kpuk.example.test', 'older@mail.example.test']);
  assert.equal(email.receivedAt, '2026-12-03T10:00:00.000Z');
  assert.equal(email.payloadHash.length, 32);
  // No stripped reply: the whole text. A date in the future: now.
  const whole = readPostmarkInbound(inbound({ StrippedTextReply: '', Date: 'Fri, 1 Jan 2100 00:00:00 +0000' }), Buffer.from('raw'),
    () => Date.parse('2026-12-03T12:00:00Z'))!;
  assert.equal(whole.body, 'Yes.\n\n> quoted');
  assert.equal(whole.receivedAt, '2026-12-03T12:00:00.000Z');
  // Not readable: no provider id, an odd provider id, or no sender address.
  assert.equal(readPostmarkInbound(inbound({ MessageID: undefined }), Buffer.from('raw')), null);
  assert.equal(readPostmarkInbound(inbound({ MessageID: 'has spaces' }), Buffer.from('raw')), null);
  assert.equal(readPostmarkInbound(inbound({ From: 'nobody', FromFull: { Email: 'nobody' } }), Buffer.from('raw')), null);
});

test('Message-IDs are read only from <...> tokens, bounded', () => {
  assert.deepEqual(messageIdsIn('<A@b> junk <c@D>'), ['a@b', 'c@d']);
  assert.deepEqual(messageIdsIn('no brackets@here'), []);
  assert.deepEqual(messageIdsIn(undefined), []);
  const many = Array.from({ length: 80 }, (_, i) => `<id${i}@x.test>`).join(' ');
  assert.equal(readPostmarkInbound(inbound({ Headers: [{ Name: 'References', Value: many }] }), Buffer.from('raw'))!.refs.length, 50);
});

test('the webhook hands an inbound email to the reply sink only for a stored connection that takes replies', async () => {
  const secret = 'whsec-unit-0123456789-abcdef';
  const make = (connection: boolean, sink: boolean) => {
    const service = new EmailBounceService({ config: { sources: [], blockers: [] } });
    service.upsertSource({ key: `conn-${KP.replace(/-/gu, '')}`, workspaceId: KP, token: null, webhookSecret: secret, serverId: '9100',
      streams: new Map([['broadcast', 'marketing']]), connection });
    const seen: { workspaceId: string; bytes: number }[] = [];
    if (sink) service.setStaffInbound({ async record(input) { seen.push({ workspaceId: input.workspaceId, bytes: input.rawBody.length }); return { outcome: 'matched', reason: null, replayed: false }; } });
    return { webhook: createPostmarkBounceWebhook({ service }), seen };
  };
  const post = async (webhook: ReturnType<typeof createPostmarkBounceWebhook>, body: unknown) => {
    const key = `conn-${KP.replace(/-/gu, '')}`, captured = { status: 0, body: {} as Record<string, unknown> };
    const req = Object.assign(Readable.from([Buffer.from(JSON.stringify(body))]), { method: 'POST', url: `/api/provider-webhooks/postmark/${key}`,
      headers: { 'content-type': 'application/json', authorization: `Basic ${Buffer.from(`${key}:${secret}`).toString('base64')}` },
      socket: { remoteAddress: '10.0.0.7' } }) as unknown as IncomingMessage;
    const res = { writeHead(status: number) { captured.status = status; }, end(text = '') { captured.body = text ? JSON.parse(text) : {}; } } as unknown as ServerResponse;
    await webhook.handle(req, res, new URL(req.url!, 'https://app.example.test'));
    return captured;
  };
  const taking = make(true, true);
  const answer = await post(taking.webhook, inbound({ MessageID: randomUUID() }));
  assert.deepEqual([answer.status, answer.body.outcome, answer.body.inbound], [200, 'inbound', 'matched']);
  assert.equal(taking.seen.length, 1);
  assert.equal(taking.seen[0]!.workspaceId, KP, 'the authenticated source decides the workspace');
  // A bounce on the same source is not a reply.
  await post(taking.webhook, { RecordType: 'Bounce', MessageStream: 'broadcast', Type: 'HardBounce', ServerID: 9100, Email: 'x@example.test', ID: 1 });
  assert.equal(taking.seen.length, 1);
  // Without the reply sink, an inbound payload is answered exactly as before: unreadable, ignored, nothing recorded.
  const before = make(true, false);
  const old = await post(before.webhook, inbound());
  assert.deepEqual([old.status, old.body.outcome], [200, 'ignored']);
  // A sink that cannot record asks Postmark to retry.
  const failing = new EmailBounceService({ config: { sources: [], blockers: [] } });
  failing.upsertSource({ key: `conn-${KP.replace(/-/gu, '')}`, workspaceId: KP, token: null, webhookSecret: secret, serverId: '9100', streams: new Map([['broadcast', 'marketing']]), connection: true });
  failing.setStaffInbound({ async record() { throw new Error('database down'); } });
  assert.equal((await post(createPostmarkBounceWebhook({ service: failing }), inbound())).status, 503);
});
