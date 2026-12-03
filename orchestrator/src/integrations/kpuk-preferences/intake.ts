/**
 * KPUK deal-portal marketing preferences (unsubscribe and pause) into the Key Properties workspace.
 *
 * The signed KPUK contract the Investor Brief intake uses (../kpuk-brief/intake.ts), on its own path and with its own
 * secret: X-KPUK-Timestamp (Unix seconds, at most 300 s of skew) and X-KPUK-Signature, hex HMAC-SHA256(secret,
 * `${timestamp}\nPOST\n${path}\n` + body). The portal side is kpuk-deal-portal src/r72-preference-sync.js.
 *
 * What this does with an event (migration 0161, app_private.kpuk_preference_apply):
 *  - records it once per eventId; the same body again is a no-op, another body under that id is 409;
 *  - applies it only when its sequence is newer than the last one applied for that portal investor, so a delayed or
 *    re-sent event never undoes a later restriction ('stale' is still answered 'accepted');
 *  - never lets a pause lower an unsubscribe, and never lifts anything (re-subscribe is not part of the contract);
 *  - keeps the restriction in its own marketing register, matched to a Key Properties email point by address when one
 *    exists, recorded all the same when none does. It never creates or changes a contact, point, lead, task or
 *    consent/suppression row, so staff one-to-one email and transactional email are not affected.
 * Off unless R72_KPUK_PREFERENCE_SECRET and R72_KPUK_PREFERENCE_ACTOR_USER_ID are both set: the route then answers 404.
 */
import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import type { CrmTransactionRunner } from '../../crm-pg/types.js';
import { requestDatabaseContext } from '../../db/rls.js';
import type { InboxCrmConfig } from '../group-hq-crm/inbox.js';
import { normalisedEmail } from '../leadrelay/crm-feed-writer.js';

export const KPUK_PREFERENCE_PATH = '/api/integrations/kpuk/contact-preferences/v1';
export const KPUK_PREFERENCE_EVENT = 'kpuk.contact_preference.changed';
export const KPUK_PREFERENCE_MAX_BYTES = 4 * 1024;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu;
const STATES = ['unsubscribed', 'paused'] as const;
const PREVIOUS_STATES = ['active', 'paused', 'unsubscribed'];
const SOURCES = ['unsubscribe_link', 'admin', 'brevo_blocklist'] as const;

export interface KpukPreferenceIntakeConfig {
  secret: string;
  actorUserId: string;
  workspaceId: string;
}

/**
 * Undefined (off) when neither variable is set. Throws when only one is, when the secret is weak or shared with the
 * Investor Brief intake or the Group HQ inbox bridge, when the actor is the brand owner, or without the Key Properties scope.
 */
export function loadKpukPreferenceIntakeConfig(env: NodeJS.ProcessEnv, inbox: InboxCrmConfig | undefined): KpukPreferenceIntakeConfig | undefined {
  const secret = env.R72_KPUK_PREFERENCE_SECRET;
  const actorUserId = env.R72_KPUK_PREFERENCE_ACTOR_USER_ID?.trim().toLowerCase();
  if (!secret && !actorUserId) return undefined;
  const scope = inbox?.scopes.kp;
  if (!secret || secret !== secret.trim() || secret.length < 32 || secret.length > 256
      || secret === inbox?.secret || secret === env.R72_KPUK_BRIEF_INTAKE_SECRET
      || !scope || !actorUserId || !UUID.test(actorUserId) || actorUserId === scope.ownerUserId) {
    throw new Error('KPUK preference intake needs its own secret, an integration user and the Key Properties CRM scope');
  }
  return { secret, actorUserId, workspaceId: scope.workspaceId };
}

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function oneOf<T extends string>(value: unknown, allowed: readonly T[]): value is T {
  return typeof value === 'string' && (allowed as readonly string[]).includes(value);
}

export interface KpukPreferenceEvent {
  eventId: string;
  occurredAt: string;
  sequence: number;
  investorId: number;
  email: string;
  state: typeof STATES[number];
  source: typeof SOURCES[number];
}

export function parseKpukPreferenceEvent(body: Buffer): KpukPreferenceEvent {
  const value: unknown = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(body));
  if (!record(value) || value.type !== KPUK_PREFERENCE_EVENT || !record(value.preference)
      || typeof value.eventId !== 'string' || !UUID.test(value.eventId)
      || typeof value.occurredAt !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/u.test(value.occurredAt)
      || new Date(value.occurredAt).toISOString() !== value.occurredAt
      || typeof value.sequence !== 'number' || !Number.isSafeInteger(value.sequence) || value.sequence < 1) throw new Error('Invalid event');
  const p = value.preference;
  const email = typeof p.email === 'string' ? normalisedEmail(p.email) : null;
  if (typeof p.investorId !== 'number' || !Number.isSafeInteger(p.investorId) || p.investorId < 1 || p.investorId > 2_147_483_647
      || !email || p.channel !== 'email' || p.purpose !== 'marketing'
      || !oneOf(p.state, STATES) || !oneOf(p.source, SOURCES)
      || (p.previousState !== undefined && p.previousState !== null && !oneOf(p.previousState, PREVIOUS_STATES))) {
    throw new Error('Invalid preference');
  }
  return { eventId: value.eventId.toLowerCase(), occurredAt: value.occurredAt, sequence: value.sequence,
    investorId: p.investorId, email, state: p.state, source: p.source };
}

function authentic(secret: string, timestamp: unknown, signature: unknown, body: Buffer, now: number): boolean {
  if (typeof timestamp !== 'string' || !/^\d{10}$/u.test(timestamp) || Math.abs(now / 1000 - Number(timestamp)) > 300
      || typeof signature !== 'string' || !/^[a-f0-9]{64}$/u.test(signature)) return false;
  const expected = createHmac('sha256', secret).update(`${timestamp}\nPOST\n${KPUK_PREFERENCE_PATH}\n`).update(body).digest();
  return timingSafeEqual(Buffer.from(signature, 'hex'), expected);
}

export type KpukPreferenceOutcome = 'applied' | 'kept_unsubscribed' | 'stale';

export interface KpukPreferenceIntake {
  receive(timestamp: unknown, signature: unknown, body: Buffer): Promise<{ status: number; body: object }>;
}

function databaseError(error: unknown): string | undefined {
  return error instanceof Error && /^kpuk:[a-z_]+$/u.test(error.message) ? error.message : undefined;
}

export function createKpukPreferenceIntake(config: KpukPreferenceIntakeConfig, transactionRunner: CrmTransactionRunner,
    now = Date.now): KpukPreferenceIntake {
  return { async receive(timestamp, signature, body) {
    if (!authentic(config.secret, timestamp, signature, body, now())) return { status: 401, body: { error: 'unauthorised' } };

    let event: KpukPreferenceEvent;
    try { event = parseKpukPreferenceEvent(body); }
    catch { return { status: 400, body: { error: 'invalid_event' } }; }

    const { eventId } = event;
    const context = requestDatabaseContext({ workspaceId: config.workspaceId, userId: config.actorUserId, requestId: `kpuk.preference.${eventId}` });
    try {
      const outcome = await transactionRunner.run(context, async (sql) => {
        const { rows } = await sql.query<{ outcome: KpukPreferenceOutcome }>(
          `SELECT outcome FROM app_private.kpuk_preference_apply($1::uuid, $2::bytea, $3::integer, $4::bigint, $5, $6, $7, $8::timestamptz)`,
          [eventId, createHash('sha256').update(body).digest(), event.investorId, event.sequence, event.email, event.state,
            event.source, event.occurredAt]);
        return rows[0]?.outcome;
      });
      if (!outcome) return { status: 503, body: { error: 'temporarily_unavailable' } };
      // 'stale' is accepted too: the portal stops re-sending, and the newer restriction already in place stays.
      return { status: 200, body: { eventId, status: 'accepted', outcome } };
    } catch (error) {
      const code = databaseError(error);
      if (code === 'kpuk:event_conflict') return { status: 409, body: { error: 'event_conflict' } };
      if (code === 'kpuk:invalid_event') return { status: 400, body: { error: 'invalid_event' } };
      // Not configured for this workspace (kpuk:forbidden), 0161 not applied yet, or the database is unavailable: the
      // portal keeps the event and retries it with the same id.
      return { status: 503, body: { error: 'temporarily_unavailable' } };
    }
  } };
}
