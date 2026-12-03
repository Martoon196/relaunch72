/**
 * Staff email (0161) decisions without a database or a network: configuration, the brand connection's sending rules,
 * test mode, the caps, reconciliation and the providers. The database half is proven in
 * test/db/group-hq-staff-email.integration.test.ts.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { randomUUID } from 'node:crypto';
import type { Pool } from 'pg';
import { PostmarkStaffEmailProvider, StaffEmailTransport, StubStaffEmailProvider, emailDomain, staffEmailBrands, staffEmailMode,
  type StaffEmailProvider } from '../src/integrations/group-hq-crm/staff-email.js';
import { EmailConnectionVault } from '../src/email-connections/vault.js';
import type { ReserveOutcome, SendingConfig } from '../src/email-protection/store.js';

const KP = randomUUID();
const vault = new EmailConnectionVault(Buffer.alloc(32, 7));

function config(overrides: Partial<SendingConfig> = {}): SendingConfig {
  return { workspaceId: KP, status: 'verified', mode: 'live', serverId: 1, stream: 'broadcast',
    sealedServerToken: vault.seal(KP, 'server_token', 'server-token-for-tests-0123456789'), fromName: 'Key Properties UK', fromAddress: 'hello@kpuk.example.com',
    replyTo: null, businessName: 'Key Properties UK Ltd', postalAddress: '1 Proof Street, Leeds', testRecipients: ['tester@kpuk.example.com'],
    protectionState: 'ok', protectionReason: null, ownerPaused: false, sampleState: 'passed', dailyCap: 50, hourlyCap: 13, accountHeld: false,
    liveDay: 0, liveHour: 0, goLiveRequestedAt: null, goLiveApprovedAt: new Date().toISOString(), approvedCurrent: true, testCurrent: true, lastStep: null,
    ...overrides };
}

/** A pool whose transactions answer the 0161 functions from a script, and record every settle. */
function fakePool(claim: Record<string, unknown>) {
  const settles: unknown[][] = [];
  const pool = { async connect() {
    return { async query(sql: string, values?: unknown[]) {
      if (sql.includes('ghq_email_dispatch_claim')) return { rows: [claim] };
      if (sql.includes('ghq_email_dispatch_settle')) {
        settles.push(values ?? []);
        const result = values?.[2];
        return { rows: [{ value: result === 'accepted' || result === 'reconciled' ? 'provider_accepted' : result === 'rejected' ? 'failed' : result === 'unknown' ? 'unknown' : 'queued' }] };
      }
      return { rows: [] };
    }, release() {} };
  } } as unknown as Pick<Pool, 'connect'>;
  return { pool, settles };
}
const claimRow = (overrides: Record<string, unknown> = {}) => ({ outcome: 'send', lease: randomUUID(), attempt_no: 1, from_address: 'hello@kpuk.example.com',
  from_label: 'Key Properties UK', to_address: 'lead@example.test', mail_subject: 'Hello', mail_body: 'Body', staff_user_id: randomUUID(), block_code: null, ...overrides });

function transport(options: { claim?: Record<string, unknown>; config?: SendingConfig | null; reserve?: ReserveOutcome; provider?: StaffEmailProvider | null;
    eligible?: boolean; brands?: readonly string[] } = {}) {
  const { pool, settles } = fakePool(options.claim ?? claimRow());
  const reserves: unknown[][] = [], protectionSettles: unknown[][] = [];
  const provider = options.provider === undefined ? new StubStaffEmailProvider() : options.provider;
  const t = new StaffEmailTransport({ pool, vault, provider, brands: options.brands ?? ['kp'], workspaces: { kp: KP }, allowed: true,
    eligible: () => options.eligible ?? true,
    protection: {
      async sendingConfig() { return options.config === undefined ? config() : options.config; },
      async reserve(...args) { reserves.push(args); return options.reserve ?? 'ok'; },
      async settle(...args) { protectionSettles.push(args); },
    } });
  return { t, settles, reserves, protectionSettles, provider };
}

test('configuration: staff email is off unless stub or live is named, and only for KPUK unless other brands are named', () => {
  assert.equal(staffEmailMode({}), 'off');
  assert.equal(staffEmailMode({ GHQ_STAFF_EMAIL: 'enabled' }), 'off');
  assert.equal(staffEmailMode({ GHQ_STAFF_EMAIL: ' Stub ' }), 'stub');
  assert.equal(staffEmailMode({ GHQ_STAFF_EMAIL: 'live' }), 'live');
  assert.deepEqual(staffEmailBrands({}), ['kp']);
  assert.deepEqual(staffEmailBrands({ GHQ_STAFF_EMAIL_BRANDS: 'kp, piuk ,KP,bad brand' }), ['kp', 'piuk']);
  assert.equal(emailDomain(' Hello@KPUK.example.com '), 'kpuk.example.com');
  assert.equal(emailDomain('no-at-sign'), null);
});

test('off: nothing is claimed and the message stays queued', async () => {
  const { t, settles, reserves } = transport({ provider: null });
  assert.deepEqual(await t.dispatch(KP, randomUUID()), { status: 'queued', code: 'sending_off' });
  assert.equal(t.mode, 'off');
  assert.deepEqual([settles.length, reserves.length], [0, 0]);
});

test('the connection must be one the sending rules would use now; otherwise the message is held, never sent', async () => {
  for (const [label, options, reason] of [
    ['no connection', { config: null }, 'not_connected'],
    ['not approved for live', { config: config({ approvedCurrent: false }) }, 'not_approved'],
    ['owner paused', { config: config({ ownerPaused: true }) }, 'owner_paused'],
    ['switched off by the founder', { eligible: false }, 'not_allowed'],
    ['at the cap', { config: config({ liveDay: 50 }) }, 'cap'],
    ['brand not switched on here', { brands: ['piuk'] }, 'brand_not_enabled'],
  ] as const) {
    const { t, settles, reserves, provider } = transport(options);
    const result = await t.dispatch(KP, randomUUID());
    assert.deepEqual(result, { status: 'queued', code: reason }, label);
    assert.deepEqual([settles[0]?.[2], settles[0]?.[4], reserves.length, (provider as StubStaffEmailProvider).calls.length], ['held', reason, 0, 0], label);
  }
});

test('sender selection: the sender address must be on the connection domain; test mode only reaches the test list', async () => {
  const offDomain = transport({ claim: claimRow({ from_address: 'sales@other.example.net' }) });
  assert.deepEqual(await offDomain.t.dispatch(KP, randomUUID()), { status: 'queued', code: 'sender_not_on_connection' });
  const testMode = transport({ config: config({ mode: 'test' }) });
  assert.deepEqual(await testMode.t.dispatch(KP, randomUUID()), { status: 'queued', code: 'test_mode_recipient' });
  const tester = transport({ config: config({ mode: 'test' }), claim: claimRow({ to_address: 'Tester@kpuk.example.com' }) });
  assert.equal((await tester.t.dispatch(KP, randomUUID())).status, 'provider_accepted');
  assert.equal(tester.reserves[0]![2], 'test');
  const stub = tester.provider as StubStaffEmailProvider;
  assert.deepEqual({ from: stub.accepted[0]!.from, replyTo: stub.accepted[0]!.replyTo, to: stub.accepted[0]!.to, stream: stub.accepted[0]!.stream, token: stub.accepted[0]!.token },
    { from: 'hello@kpuk.example.com', replyTo: 'hello@kpuk.example.com', to: 'tester@kpuk.example.com', stream: 'outbound', token: 'server-token-for-tests-0123456789' });
});

test('one reservation per attempt against the caps; a refused reservation holds; an unknown answer keeps the reservation', async () => {
  const id = randomUUID();
  const live = transport({ claim: claimRow({ attempt_no: 3 }) });
  assert.equal((await live.t.dispatch(KP, id)).status, 'provider_accepted');
  assert.deepEqual(live.reserves[0], [KP, `ghq:${id}:3`, 'live']);
  assert.deepEqual(live.protectionSettles[0], [KP, `ghq:${id}:3`, true]);
  const capped = transport({ reserve: 'hourly_cap' });
  assert.deepEqual(await capped.t.dispatch(KP, randomUUID()), { status: 'queued', code: 'hourly_cap' });
  assert.equal((capped.provider as StubStaffEmailProvider).calls.length, 0);
  const stub = new StubStaffEmailProvider(); stub.script.push('unknown_lost');
  const unknown = transport({ provider: stub });
  assert.deepEqual(await unknown.t.dispatch(KP, randomUUID()), { status: 'unknown', code: 'outcome_unknown' });
  assert.equal(unknown.protectionSettles.length, 0, 'a reservation whose outcome is unknown stays counted');
  const busy = new StubStaffEmailProvider(); busy.script.push('transient');
  const retry = transport({ provider: busy });
  assert.deepEqual(await retry.t.dispatch(KP, randomUUID()), { status: 'queued', code: 'retry_scheduled' });
  assert.deepEqual([retry.settles[0]![2], retry.settles[0]![6], retry.protectionSettles[0]![2]], ['retry', 60, false]);
});

test('reconcile: an earlier attempt found at the provider is recorded, never re-sent; reconcile_only never sends', async () => {
  const id = randomUUID();
  const stub = new StubStaffEmailProvider();
  await stub.send({ token: 't', stream: 'outbound', messageId: id, workspaceId: KP, from: 'a', fromName: 'a', replyTo: 'a', to: 'b', subject: 's', body: 'b' });
  const found = transport({ provider: stub, claim: claimRow({ outcome: 'reconcile', attempt_no: 2 }) });
  assert.equal((await found.t.dispatch(KP, id)).status, 'provider_accepted');
  assert.deepEqual([found.settles[0]![2], stub.calls.length, found.reserves.length], ['reconciled', 1, 0]);
  const blocked = transport({ claim: claimRow({ outcome: 'reconcile_only', block_code: 'opted_out' }) });
  assert.deepEqual(await blocked.t.dispatch(KP, randomUUID()), { status: 'failed', code: 'opted_out' });
  assert.deepEqual([blocked.settles[0]![2], (blocked.provider as StubStaffEmailProvider).calls.length], ['rejected', 0]);
  // While the provider cannot be asked, the lease is kept (unknown), and nothing is sent.
  const unasked = transport({ claim: claimRow({ outcome: 'reconcile' }), config: config({ status: 'needs_attention', sealedServerToken: null }) });
  assert.deepEqual(await unasked.t.dispatch(KP, randomUUID()), { status: 'unknown', code: 'connection_unavailable' });
  assert.equal((unasked.provider as StubStaffEmailProvider).calls.length, 0);
});

test('a claim that is refused, busy or already settled hands nothing over', async () => {
  for (const outcome of ['failed', 'busy', 'not_due', 'done', 'not_email', 'not_found']) {
    const { t, provider, reserves } = transport({ claim: claimRow({ outcome, block_code: outcome === 'failed' ? 'opted_out' : null }) });
    await t.dispatch(KP, randomUUID());
    assert.deepEqual([(provider as StubStaffEmailProvider).calls.length, reserves.length], [0, 0], outcome);
  }
});

test('the Postmark provider refuses a reserved test address before any request', async () => {
  const result = await new PostmarkStaffEmailProvider().send({ token: 'x', stream: 'outbound', messageId: randomUUID(), workspaceId: KP,
    from: 'hello@kpuk.example.com', fromName: 'KPUK', replyTo: 'hello@kpuk.example.com', to: 'lead@example.test', subject: 's', body: 'b' });
  assert.deepEqual(result, { kind: 'rejected', code: 'reserved_address', detail: 'Reserved test address: nothing was sent.' });
});
