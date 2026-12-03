/**
 * One-to-one staff email (0161) through a brand's own approved email connection ("Connect email", 0155-0157).
 * Key Properties UK (`kp`) is the first brand; GHQ_STAFF_EMAIL_BRANDS names the others.
 *
 * A staff email is queued only through 0160's ghq_message_queue (the person's own write access, opt-outs, the reply
 * sender). StaffEmailTransport then hands it over, once:
 *
 *   1. ghq_email_dispatch_claim takes a lease on the message and re-checks, under a row lock, everything that can
 *      change after queueing: the workspace, the sender (active, still bound), the staff member's write access, the
 *      contact point's opt-out, suppression and permission, the 72-hour age limit and 5 attempts.
 *   2. The brand's connection must be one the sender-protection rules would send through now (sendingPlan: verified,
 *      on the allow-list, test or live, approved for live, not paused or at its cap), the sender's address must be on the
 *      connection's domain, and in test mode the recipient must be on the connection's test list. Otherwise the message
 *      is held (stays queued, with the reason) and tried again later.
 *   3. One reservation against the brand's caps (email_send_reserve, key ghq:<message>:<attempt>), then the provider.
 *   4. The answer is settled under the lease: accepted, rejected (failed), retry later, or unknown. An unknown answer is
 *      never sent again blind: the next claim looks the message up at the provider by its ghq_message_id metadata.
 *
 * GHQ_STAFF_EMAIL=off (the default) hands nothing over: such messages stay visibly queued. 'stub' uses an in-memory
 * provider that reaches nobody. 'live' uses Postmark with the connection's own server token.
 */
import https from 'node:https';
import { randomUUID } from 'node:crypto';
import { HttpsProxyAgent } from 'https-proxy-agent';
import type { Pool } from 'pg';
import { withTransaction } from '../../db/transaction.js';
import { requestDatabaseContext, workerDatabaseContext, type DatabaseRequestContext } from '../../db/rls.js';
import type { EmailConnectionVault } from '../../email-connections/vault.js';
import type { EmailProtectionStore, SendingConfig } from '../../email-protection/store.js';
import { sendingPlan, type SendingPlan } from '../../email-protection/sending.js';
import { isReservedEmailAddress } from '../../email-bounces/undeliverable.js';
import type { StaffMessageTransport, StaffOutbound, StaffDeliveryOutcome } from './staff.js';

export type StaffEmailMode = 'off' | 'stub' | 'live';
export const STAFF_EMAIL_TRANSPORT = 'postmark_connection';
/** Postmark's default transactional stream: one-to-one email is not marketing and does not use the Broadcast stream. */
export const STAFF_EMAIL_STREAM = 'outbound';
const LEASE_SECONDS = 120, UNKNOWN_WAIT_SECONDS = 300, HOLD_WAIT_SECONDS = 900;
const RETRY_WAIT_SECONDS = [60, 300, 900, 3600, 14_400];

/** GHQ_STAFF_EMAIL: anything but 'stub' or 'live' is off. */
export function staffEmailMode(env: Readonly<Record<string, string | undefined>>): StaffEmailMode {
  const value = env.GHQ_STAFF_EMAIL?.trim().toLowerCase();
  return value === 'stub' || value === 'live' ? value : 'off';
}
/** GHQ_STAFF_EMAIL_BRANDS: the brand codes whose staff email may be handed over (default: KPUK only). */
export function staffEmailBrands(env: Readonly<Record<string, string | undefined>>): readonly string[] {
  const raw = env.GHQ_STAFF_EMAIL_BRANDS?.trim() || 'kp';
  return Object.freeze([...new Set(raw.split(',').map(code => code.trim().toLowerCase()).filter(code => /^[a-z][a-z0-9_-]{0,31}$/u.test(code)))]);
}

export const emailDomain = (address: string | null | undefined): string | null => {
  const at = (address ?? '').trim().toLowerCase().lastIndexOf('@');
  return at > 0 ? (address ?? '').trim().toLowerCase().slice(at + 1) || null : null;
};
const backoff = (attempt: number): number => RETRY_WAIT_SECONDS[Math.min(Math.max(attempt, 1), RETRY_WAIT_SECONDS.length) - 1]!;
const code = (value: string): string => value.toLowerCase().replace(/[^a-z_]/gu, '_').slice(0, 40) || 'provider_error';

// ---------------------------------------------------------------------------------------------------------------------
// Providers

export interface ProviderSend {
  readonly token: string; readonly stream: string; readonly messageId: string; readonly workspaceId: string;
  readonly from: string; readonly fromName: string; readonly replyTo: string; readonly to: string;
  readonly subject: string; readonly body: string;
}
export type ProviderSendResult =
  | { readonly kind: 'accepted'; readonly providerMessageId: string }
  /** It will never go as it is (bad address, inactive recipient, sender refused). */
  | { readonly kind: 'rejected'; readonly code: string; readonly detail: string }
  /** It certainly did not go (refused before acceptance, rate limit, connection refused): try again later. */
  | { readonly kind: 'transient'; readonly detail: string }
  /** No answer: it may have gone. Never sent again before a lookup. */
  | { readonly kind: 'unknown'; readonly detail: string };
export type ProviderFind = { readonly found: true; readonly providerMessageId: string } | { readonly found: false } | { readonly unavailable: true };
export type ProviderStatus = { readonly state: 'delivered' } | { readonly state: 'bounced'; readonly code: string; readonly detail: string }
  | { readonly state: 'pending' } | { readonly state: 'unavailable' };

export interface StaffEmailProvider {
  readonly name: 'stub' | 'postmark';
  send(input: ProviderSend): Promise<ProviderSendResult>;
  /** The provider's message for this ghq message id, if it has one (by the ghq_message_id metadata). */
  find(input: { token: string; stream: string; messageId: string }): Promise<ProviderFind>;
  status(input: { token: string; providerMessageId: string }): Promise<ProviderStatus>;
}

type StubOutcome = 'accept' | 'reject' | 'transient' | 'unknown_sent' | 'unknown_lost';
/**
 * Reaches nobody. Records every accepted message, so a test can count exactly how many would have gone. Scripted
 * outcomes: 'unknown_sent' is a timeout after the provider took the message (a later find returns it); 'unknown_lost'
 * a timeout before it did. deliveries maps a provider id to what status() reports.
 */
export class StubStaffEmailProvider implements StaffEmailProvider {
  readonly name = 'stub' as const;
  readonly accepted: (ProviderSend & { providerMessageId: string })[] = [];
  readonly calls: ProviderSend[] = [];
  readonly script: StubOutcome[] = [];
  readonly deliveries = new Map<string, ProviderStatus>();
  private sequence = 0;
  async send(input: ProviderSend): Promise<ProviderSendResult> {
    this.calls.push(input);
    if (this.calls.length > 500) this.calls.splice(0, this.calls.length - 500);
    const outcome = this.script.shift() ?? 'accept';
    if (outcome === 'reject') return { kind: 'rejected', code: 'inactive_recipient', detail: 'Stub provider: the recipient is inactive.' };
    if (outcome === 'transient') return { kind: 'transient', detail: 'Stub provider: try again later.' };
    if (outcome === 'unknown_lost') return { kind: 'unknown', detail: 'Stub provider: no answer.' };
    const providerMessageId = `stub-${++this.sequence}-${input.messageId.slice(0, 8)}`;
    this.accepted.push({ ...input, providerMessageId });
    if (this.accepted.length > 500) this.accepted.splice(0, this.accepted.length - 500);
    return outcome === 'unknown_sent' ? { kind: 'unknown', detail: 'Stub provider: no answer.' } : { kind: 'accepted', providerMessageId };
  }
  async find(input: { token: string; stream: string; messageId: string }): Promise<ProviderFind> {
    const hit = this.accepted.find(m => m.messageId === input.messageId);
    return hit ? { found: true, providerMessageId: hit.providerMessageId } : { found: false };
  }
  async status(input: { token: string; providerMessageId: string }): Promise<ProviderStatus> {
    return this.deliveries.get(input.providerMessageId) ?? { state: 'pending' };
  }
}

interface HttpAnswer { status: number; body: unknown }
type HttpError = { sent: boolean; detail: string };
function postmarkRequest(method: 'GET' | 'POST', path: string, token: string, payload?: unknown, timeoutMs = 20_000): Promise<HttpAnswer> {
  const proxy = process.env.HTTPS_PROXY || process.env.https_proxy;
  const agent = proxy ? new HttpsProxyAgent(proxy) : undefined;
  const data = payload === undefined ? undefined : JSON.stringify(payload);
  return new Promise((resolve, reject) => {
    let wrote = false;
    const request = https.request({ host: 'api.postmarkapp.com', path, method, agent, timeout: timeoutMs, headers: {
      Accept: 'application/json', 'X-Postmark-Server-Token': token,
      ...(data ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) } : {}) } }, response => {
      const chunks: Buffer[] = [];
      response.on('data', chunk => chunks.push(chunk as Buffer));
      response.on('end', () => {
        let body: unknown = null;
        try { body = JSON.parse(Buffer.concat(chunks).toString('utf8') || 'null'); } catch { body = null; }
        resolve({ status: response.statusCode ?? 0, body });
      });
      response.on('error', () => reject({ sent: true, detail: 'The provider connection broke during its answer.' } satisfies HttpError));
    });
    request.on('timeout', () => request.destroy(new Error('timeout')));
    request.on('error', (error: Error) => {
      // Failed before the whole request was written: it certainly did not go. After that, it may have.
      reject({ sent: wrote, detail: error.message === 'timeout' ? 'The provider did not answer in time.' : 'The provider could not be reached.' } satisfies HttpError);
    });
    if (data) request.write(data);
    request.end(() => { wrote = true; });
  });
}

/** Postmark with the brand connection's own server token. Never used unless GHQ_STAFF_EMAIL=live. */
export class PostmarkStaffEmailProvider implements StaffEmailProvider {
  readonly name = 'postmark' as const;
  async send(input: ProviderSend): Promise<ProviderSendResult> {
    // A reserved test address (example.com, .test, .invalid ...) can never receive email and would count as a bounce.
    if (isReservedEmailAddress(input.to)) return { kind: 'rejected', code: 'reserved_address', detail: 'Reserved test address: nothing was sent.' };
    let answer: HttpAnswer;
    try {
      answer = await postmarkRequest('POST', '/email', input.token, {
        From: `${JSON.stringify(input.fromName.replace(/["\r\n]/gu, ''))} <${input.from}>`, To: input.to, ReplyTo: input.replyTo,
        Subject: input.subject, TextBody: input.body, MessageStream: input.stream, TrackOpens: false, TrackLinks: 'None',
        Metadata: { ghq_message_id: input.messageId } });
    } catch (error) {
      const failure = error as HttpError;
      return failure.sent ? { kind: 'unknown', detail: failure.detail } : { kind: 'transient', detail: failure.detail };
    }
    const body = (answer.body ?? {}) as { ErrorCode?: number; Message?: string; MessageID?: string };
    if (answer.status === 200 && body.ErrorCode === 0 && typeof body.MessageID === 'string') return { kind: 'accepted', providerMessageId: body.MessageID };
    if (answer.status === 429 || answer.status === 503) return { kind: 'transient', detail: `Postmark is busy (${answer.status}).` };
    if (answer.status >= 500) return { kind: 'unknown', detail: `Postmark answered ${answer.status}.` };
    const reason = body.ErrorCode === 406 ? 'inactive_recipient' : body.ErrorCode === 300 ? 'invalid_address'
      : body.ErrorCode === 400 || body.ErrorCode === 401 ? 'sender_refused' : body.ErrorCode === 10 ? 'connection_token_refused' : `postmark_${body.ErrorCode ?? answer.status}`;
    return { kind: 'rejected', code: code(reason), detail: `Postmark refused it: ${String(body.Message ?? answer.status).slice(0, 300)}` };
  }
  async find(input: { token: string; stream: string; messageId: string }): Promise<ProviderFind> {
    try {
      const query = new URLSearchParams({ count: '5', offset: '0', messagestream: input.stream, metadata_ghq_message_id: input.messageId });
      const answer = await postmarkRequest('GET', `/messages/outbound?${query}`, input.token);
      const messages = (answer.body as { Messages?: { MessageID?: string }[] } | null)?.Messages;
      if (answer.status !== 200 || !Array.isArray(messages)) return { unavailable: true };
      const id = messages.find(m => typeof m.MessageID === 'string')?.MessageID;
      return id ? { found: true, providerMessageId: id } : { found: false };
    } catch { return { unavailable: true }; }
  }
  async status(input: { token: string; providerMessageId: string }): Promise<ProviderStatus> {
    try {
      const answer = await postmarkRequest('GET', `/messages/outbound/${encodeURIComponent(input.providerMessageId)}/details`, input.token);
      const events = (answer.body as { MessageEvents?: { Type?: string; Details?: { Summary?: string; BounceID?: string } }[] } | null)?.MessageEvents;
      if (answer.status !== 200 || !Array.isArray(events)) return { state: 'unavailable' };
      const bounced = events.find(e => e.Type === 'Bounced');
      if (bounced) return { state: 'bounced', code: 'bounced', detail: String(bounced.Details?.Summary ?? 'The receiving server refused it.').slice(0, 300) };
      return events.some(e => e.Type === 'Delivered') ? { state: 'delivered' } : { state: 'pending' };
    } catch { return { state: 'unavailable' }; }
  }
}

// ---------------------------------------------------------------------------------------------------------------------
// The transport

export interface StaffEmailTransportInput {
  /** The CRM command pool (r72_crm_command). */
  readonly pool: Pick<Pool, 'connect'>;
  /** The identity pool's sender-protection store (r72_identity_command): sending config, reserve and settle. */
  readonly protection: Pick<EmailProtectionStore, 'sendingConfig' | 'reserve' | 'settle'>;
  readonly vault: EmailConnectionVault | null;
  /** null: GHQ_STAFF_EMAIL is off. Messages stay queued and nothing is claimed. */
  readonly provider: StaffEmailProvider | null;
  /** The brand codes this deployment may send for, and each brand's workspace. */
  readonly brands: readonly string[];
  readonly workspaces: Readonly<Record<string, string>>;
  /** The deployment's switches (EMAIL_CONNECT on and bounce handling on). */
  readonly allowed: boolean;
  /** The founder's allow-list (0157). */
  readonly eligible: (workspaceId: string) => boolean;
  readonly log?: (line: string) => void;
}

export interface DispatchResult { readonly status: string; readonly code: string | null }

interface Claim {
  outcome: string; lease: string | null; attempt_no: number | null; from_address: string | null; from_label: string | null;
  to_address: string | null; mail_subject: string | null; mail_body: string | null; staff_user_id: string | null; block_code: string | null;
}

/** The plan and an openable token (lookups need the token even while sending is held, e.g. at the cap). */
function lookupToken(config: SendingConfig | null, vault: EmailConnectionVault | null, workspaceId: string): string | null {
  if (!config || config.status !== 'verified' || !config.sealedServerToken || !vault) return null;
  try { return vault.open(workspaceId.toLowerCase(), 'server_token', config.sealedServerToken); } catch { return null; }
}

export class StaffEmailTransport implements StaffMessageTransport {
  readonly transports = [STAFF_EMAIL_TRANSPORT] as const;
  constructor(private readonly input: StaffEmailTransportInput) {}

  get mode(): StaffEmailMode { return this.input.provider ? this.input.provider.name === 'postmark' ? 'live' : 'stub' : 'off'; }
  private log(event: Record<string, unknown>): void {
    this.input.log?.(JSON.stringify({ event: 'ghq.staff_email', ...event }));
  }
  private brandOf(workspaceId: string): string | null {
    const brand = Object.entries(this.input.workspaces).find(([, ws]) => ws.toLowerCase() === workspaceId.toLowerCase())?.[0];
    return brand && this.input.brands.includes(brand) ? brand : null;
  }
  private context(workspaceId: string, userId: string | null, requestId: string): DatabaseRequestContext {
    return userId ? requestDatabaseContext({ workspaceId, userId, requestId }) : workerDatabaseContext({ workspaceId, requestId });
  }
  private async tx<T>(context: DatabaseRequestContext, sql: string, values: unknown[]): Promise<T[]> {
    return withTransaction(this.input.pool, context, async tx => (await tx.query(sql, values)).rows as T[]);
  }
  private async settle(context: DatabaseRequestContext, messageId: string, lease: string, result: string,
      details: { providerMessageId?: string; code?: string | null; detail?: string | null; wait?: number } = {}): Promise<string> {
    const rows = await this.tx<{ value: string }>(context, 'SELECT app_private.ghq_email_dispatch_settle($1::uuid,$2::uuid,$3,$4,$5,$6,$7) AS value',
      [messageId, lease, result, details.providerMessageId ?? null, details.code ?? null, details.detail ?? null, details.wait ?? null]);
    return rows[0]!.value;
  }
  private async plan(workspaceId: string): Promise<{ plan: SendingPlan; config: SendingConfig | null }> {
    let config: SendingConfig | null;
    try { config = await this.input.protection.sendingConfig(workspaceId); }
    catch { return { plan: { kind: 'hold', reason: 'unavailable', workspaceId }, config: null }; }
    return { plan: sendingPlan(config, this.input.vault, { allowed: this.input.allowed, eligible: this.input.eligible(workspaceId), workspaceId }), config };
  }

  /** StaffMessageTransport: hand one just-queued message over, as the person who queued it. */
  async deliver(message: StaffOutbound): Promise<StaffDeliveryOutcome> {
    const result = await this.dispatch(message.workspaceId, message.messageId, { userId: message.actorUserId, requestId: message.requestId });
    return { settled: true, status: result.status, code: result.code };
  }

  /** One message, once. Safe to call any number of times, from any number of processes. */
  async dispatch(workspaceId: string, messageId: string, by: { userId?: string | null; requestId?: string } = {}): Promise<DispatchResult> {
    const { provider } = this.input;
    if (!provider) return { status: 'queued', code: 'sending_off' };
    const context = this.context(workspaceId, by.userId ?? null, by.requestId ?? randomUUID());
    let claim: Claim;
    try {
      claim = (await this.tx<Claim>(context, 'SELECT * FROM app_private.ghq_email_dispatch_claim($1::uuid,$2)', [messageId, LEASE_SECONDS]))[0]!;
    } catch (error) {
      if ((error as { code?: string }).code === '42883') return { status: 'queued', code: 'staff_email_unavailable' };
      throw error;
    }
    if (claim.outcome === 'failed') { this.log({ messageId, outcome: 'refused', code: claim.block_code }); return { status: 'failed', code: claim.block_code }; }
    if (!['send', 'reconcile', 'reconcile_only'].includes(claim.outcome)) return { status: claim.outcome === 'done' ? 'settled' : claim.outcome, code: null };
    const lease = claim.lease!, attempt = claim.attempt_no!;
    const settle = (result: string, details: Parameters<StaffEmailTransport['settle']>[4] = {}) => this.settle(context, messageId, lease, result, details);
    const hold = async (reason: string, detail: string): Promise<DispatchResult> => {
      // A message that must first be looked up keeps its lease (as unknown) until the provider can be asked.
      if (claim.outcome !== 'send') return { status: await settle('unknown', { code: reason, detail, wait: HOLD_WAIT_SECONDS }), code: reason };
      this.log({ messageId, outcome: 'held', code: reason });
      return { status: await settle('held', { code: reason, detail, wait: HOLD_WAIT_SECONDS }), code: reason };
    };

    if (!this.brandOf(workspaceId)) return hold('brand_not_enabled', 'Staff email is not switched on for this brand here.');
    const { plan, config } = await this.plan(workspaceId);
    const stream = STAFF_EMAIL_STREAM;
    if (claim.outcome !== 'send') {
      const token = plan.kind === 'connection' ? plan.token : lookupToken(config, this.input.vault, workspaceId);
      if (!token) return hold('connection_unavailable', 'The brand email connection cannot be asked about the last attempt yet.');
      const found = await provider.find({ token, stream, messageId });
      if ('unavailable' in found) return hold('provider_unavailable', 'The provider could not be asked about the last attempt.');
      if (found.found) {
        for (let earlier = 1; earlier < attempt; earlier += 1) await this.input.protection.settle(workspaceId, `ghq:${messageId}:${earlier}`, true).catch(() => undefined);
        this.log({ messageId, outcome: 'reconciled' });
        return { status: await settle('reconciled', { providerMessageId: found.providerMessageId, detail: 'Found at the provider: it had been accepted.' }), code: null };
      }
      if (claim.outcome === 'reconcile_only') {
        return { status: await settle('rejected', { code: claim.block_code!, detail: 'Not found at the provider, and re-checked before sending: refused.' }), code: claim.block_code };
      }
    }
    if (plan.kind !== 'connection') return hold(plan.kind === 'hold' ? plan.reason : 'not_connected', 'The brand email connection is not sending now.');
    if (emailDomain(claim.from_address) !== emailDomain(plan.from)) {
      return hold('sender_not_on_connection', `The sender address is not on the connection's domain (${emailDomain(plan.from)}).`);
    }
    const to = (claim.to_address ?? '').trim().toLowerCase();
    if (plan.mode === 'test' && !plan.testRecipients?.includes(to)) {
      return hold('test_mode_recipient', 'The connection is in test mode: only its test addresses receive email.');
    }
    const key = `ghq:${messageId}:${attempt}`;
    let reserved: string;
    try { reserved = await this.input.protection.reserve(workspaceId, key, plan.mode === 'live' ? 'live' : 'test'); }
    catch { return hold('protection_unavailable', 'Sender protection could not be asked.'); }
    if (reserved !== 'ok' && reserved !== 'replayed') return hold(code(reserved), 'Held by the brand email sending rules.');
    const outcome = await provider.send({ token: plan.token, stream, messageId, workspaceId, from: claim.from_address!, fromName: claim.from_label!,
      replyTo: claim.from_address!, to, subject: claim.mail_subject ?? '(no subject)', body: claim.mail_body! })
      .catch((): ProviderSendResult => ({ kind: 'unknown', detail: 'The provider call failed unexpectedly.' }));
    this.log({ messageId, attempt, outcome: outcome.kind });
    if (outcome.kind === 'unknown') return { status: await settle('unknown', { detail: outcome.detail, wait: UNKNOWN_WAIT_SECONDS }), code: 'outcome_unknown' };
    await this.input.protection.settle(workspaceId, key, outcome.kind === 'accepted').catch(() => undefined);
    if (outcome.kind === 'accepted') return { status: await settle('accepted', { providerMessageId: outcome.providerMessageId }), code: null };
    if (outcome.kind === 'rejected') return { status: await settle('rejected', { code: outcome.code, detail: outcome.detail }), code: outcome.code };
    const status = await settle('retry', { code: 'provider_busy', detail: outcome.detail, wait: backoff(attempt) });
    return { status, code: status === 'failed' ? 'gave_up' : 'retry_scheduled' };
  }

  /** Delivery for one accepted message: delivered, bounced, or still pending. */
  async poll(workspaceId: string, messageId: string, providerMessageId: string): Promise<string> {
    const { provider } = this.input;
    if (!provider) return 'off';
    const context = workerDatabaseContext({ workspaceId, requestId: randomUUID() });
    const { config } = await this.plan(workspaceId);
    const token = lookupToken(config, this.input.vault, workspaceId);
    if (!token) return 'unavailable';
    const status = await provider.status({ token, providerMessageId });
    if (status.state === 'unavailable') return 'unavailable';
    const rows = await this.tx<{ value: string }>(context, 'SELECT app_private.ghq_email_delivery_record($1::uuid,$2,$3,$4) AS value',
      [messageId, status.state, status.state === 'bounced' ? code(status.code) : null, status.state === 'bounced' ? status.detail : null]);
    return rows[0]!.value;
  }

  /** One pass for one brand workspace: due sends, leases that ran out, and delivery checks. */
  async sweep(workspaceId: string, limit = 25): Promise<{ dispatched: number; polled: number }> {
    if (!this.input.provider || !this.brandOf(workspaceId)) return { dispatched: 0, polled: 0 };
    const context = workerDatabaseContext({ workspaceId, requestId: randomUUID() });
    let due: { message_id: string; message_status: string; provider_message_id: string | null }[];
    try {
      due = await this.tx(context, 'SELECT * FROM app_private.ghq_email_due($1)', [limit]);
    } catch (error) {
      if ((error as { code?: string }).code === '42883') return { dispatched: 0, polled: 0 };
      throw error;
    }
    let dispatched = 0, polled = 0;
    for (const row of due) {
      try {
        if (row.message_status === 'provider_accepted') {
          if (row.provider_message_id) { await this.poll(workspaceId, row.message_id, row.provider_message_id); polled += 1; }
        } else { await this.dispatch(workspaceId, row.message_id); dispatched += 1; }
      } catch (error) {
        this.log({ messageId: row.message_id, outcome: 'sweep_error', error: error instanceof Error ? error.message.slice(0, 200) : 'error' });
      }
    }
    return { dispatched, polled };
  }

  /** For the brand owner: is this brand's staff email ready, and which senders would send through the connection? */
  async readiness(workspaceId: string, senders: readonly { id: string; label: string; address: string; channel: string; transport: string; status: string }[]) {
    const { plan, config } = await this.plan(workspaceId);
    const domain = emailDomain(config?.fromAddress ?? null);
    return {
      mode: this.mode, brandEnabled: this.brandOf(workspaceId) !== null,
      connection: { status: config?.status ?? 'none', mode: config?.mode ?? 'off', domain, fromAddress: config?.fromAddress ?? null,
        sending: plan.kind === 'connection' ? plan.mode : 'held', holdReason: plan.kind === 'hold' ? plan.reason : plan.kind === 'env' ? 'not_connected' : null },
      senders: senders.filter(s => s.channel === 'email').map(s => ({ id: s.id, label: s.label, address: s.address, transport: s.transport, status: s.status,
        onConnectionDomain: domain !== null && emailDomain(s.address) === domain })),
    };
  }
}
