import { createHmac, timingSafeEqual } from 'node:crypto';
import { CrmCommandService } from '../../crm-pg/commands.js';
import { IdempotencyKeyReusedError } from '../../crm-pg/errors.js';
import type { CrmTransactionRunner, LeadContactPointInput } from '../../crm-pg/types.js';
import { requestDatabaseContext } from '../../db/rls.js';
import type { InboxCrmConfig, InboxCrmScope } from '../group-hq-crm/inbox.js';
import { normalisedEmail, ownerRefusal } from '../leadrelay/crm-feed-writer.js';

export const WORDPRESS_LEAD_INTAKE_PATH = '/api/integrations/wordpress/lead-intake/v1';
const MENTORING = {
  key: 'mentoring',
  source: 'piuk:thrive_mentoring',
  fallbackName: 'Prop Invest UK applicant',
  enquiry: 'Mentoring application',
  description: 'Thrive Mentoring application',
  task: 'Follow up Prop Invest UK mentoring application',
} as const;
const CAPITAL_PARTNER = {
  key: 'capital-partner',
  source: 'piuk:thrive_capital_partner',
  fallbackName: 'Prop Invest UK capital partner',
  enquiry: 'Capital-partner registration',
  description: 'Thrive capital-partner registration',
  task: 'Follow up Prop Invest UK capital-partner registration',
} as const;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu;
const FORM_ID = /^[A-Za-z0-9_-]{1,100}$/u;

interface WordPressLeadConfig {
  secret: string;
  actorUserId: string;
  siteId: string;
  formId: string;
  capitalFormId?: string;
  scope: Pick<InboxCrmScope, 'workspaceId' | 'ownerUserId' | 'pipelineId' | 'stageId'>;
}

export function loadWordPressLeadConfig(env: NodeJS.ProcessEnv, inbox: InboxCrmConfig | undefined): WordPressLeadConfig | undefined {
  const secret = env.R72_PIUK_WP_LEAD_SECRET;
  const actorUserId = env.R72_PIUK_WP_LEAD_ACTOR_USER_ID?.trim().toLowerCase();
  const siteId = env.R72_PIUK_WP_LEAD_SITE_ID?.trim().toLowerCase();
  const formId = env.R72_PIUK_WP_LEAD_FORM_ID?.trim();
  const capitalFormId = env.R72_PIUK_WP_CAPITAL_FORM_ID?.trim();
  if (!secret && !actorUserId && !siteId && !formId) return undefined;
  const scope = inbox?.scopes.piuk;
  if (!scope || !secret || !/^[\x21-\x7e]{32,256}$/u.test(secret)
      || secret === inbox?.secret || secret === env.R72_KPUK_BRIEF_INTAKE_SECRET
      || !actorUserId || !UUID.test(actorUserId) || actorUserId === scope.ownerUserId
      || !siteId || !UUID.test(siteId) || !formId || !FORM_ID.test(formId)) {
    throw new Error('WordPress lead intake needs the Prop Invest UK scope, an integration user and a dedicated site, form and key');
  }
  // An incomplete second mapping must leave the established Mentoring route available.
  const capital = capitalFormId && capitalFormId !== formId && FORM_ID.test(capitalFormId) ? { capitalFormId } : {};
  return { secret, actorUserId, siteId, formId, scope, ...capital };
}

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function field(value: unknown, max: number): string | null {
  if (value == null) return null;
  if (typeof value !== 'string' || value.length > max || /[\u0000-\u001f\u007f]/u.test(value)) throw new Error('Invalid field');
  return value.trim() || null;
}

function parseEvent(body: Buffer) {
  const event: unknown = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(body));
  if (!record(event) || event.type !== 'wordpress.lead.submitted' || !record(event.lead)
      || typeof event.eventId !== 'string' || !UUID.test(event.eventId)
      || typeof event.siteId !== 'string' || !UUID.test(event.siteId)
      || typeof event.formId !== 'string' || !FORM_ID.test(event.formId)
      || typeof event.occurredAt !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/u.test(event.occurredAt)
      || new Date(event.occurredAt).toISOString() !== event.occurredAt) throw new Error('Invalid event');
  const email = normalisedEmail(field(event.lead.email, 320));
  if (!email) throw new Error('A valid email is required');
  return { eventId: event.eventId.toLowerCase(), siteId: event.siteId.toLowerCase(), formId: event.formId,
    occurredAt: event.occurredAt, email, name: field(event.lead.name, 180), phone: field(event.lead.phone, 80) };
}

/** Prop Invest UK treats a national number as UK and accepts explicit international numbers. */
export function ukPhonePoint(value: string | null): string | null {
  let phone = value?.normalize('NFKC').replace(/^(\+44|0044)\s*\(0\)/u, '$1').replace(/[\s().\-‐‑–—]/gu, '') ?? '';
  if (/^0[1-9]\d{9}$/u.test(phone)) phone = `+44${phone.slice(1)}`;
  if (phone.startsWith('00')) phone = `+${phone.slice(2)}`;
  return /^\+[1-9]\d{6,14}$/u.test(phone) ? phone : null;
}

function authentic(secret: string, timestamp: unknown, signature: unknown, body: Buffer, now: number): boolean {
  if (typeof timestamp !== 'string' || !/^\d{10}$/u.test(timestamp) || Math.abs(now / 1000 - Number(timestamp)) > 300
      || typeof signature !== 'string' || !/^[a-f0-9]{64}$/u.test(signature)) return false;
  const expected = createHmac('sha256', secret).update(`${timestamp}\nPOST\n${WORDPRESS_LEAD_INTAKE_PATH}\n`).update(body).digest();
  return timingSafeEqual(Buffer.from(signature, 'hex'), expected);
}

export interface WordPressLeadIntake {
  receive(timestamp: unknown, signature: unknown, body: Buffer): Promise<{ status: number; body: object }>;
}

export function createWordPressLeadIntake(config: WordPressLeadConfig, transactionRunner: CrmTransactionRunner,
    now = Date.now): WordPressLeadIntake {
  const commands = new CrmCommandService({ transactionRunner });
  const scope = config.scope;
  return { async receive(timestamp, signature, body) {
    if (!authentic(config.secret, timestamp, signature, body, now())) return { status: 401, body: { error: 'unauthorised' } };
    let event: ReturnType<typeof parseEvent>;
    try { event = parseEvent(body); }
    catch { return { status: 400, body: { error: 'invalid_event' } }; }
    const form = event.formId === config.formId ? MENTORING : event.formId === config.capitalFormId ? CAPITAL_PARTNER : null;
    if (event.siteId !== config.siteId || !form) return { status: 403, body: { error: 'site_or_form_mismatch' } };

    const phone = ukPhonePoint(event.phone);
    const points: LeadContactPointInput[] = [{ kind: 'email', value: event.email }];
    if (phone) points.push({ kind: 'phone', value: phone });
    const name = event.name ?? form.fallbackName;
    const commandKey = `piuk.wp.${form.key}.${event.eventId}`;
    const context = requestDatabaseContext({ workspaceId: scope.workspaceId, userId: config.actorUserId, requestId: commandKey });
    const description = [`${form.description} received ${event.occurredAt}`];
    if (event.phone) description.push(`${phone ? 'Number supplied' : 'Check the number from the form'}: ${event.phone}`);
    try {
      await commands.createLead(context, {
        commandKey, displayName: name, source: form.source, contactPoints: points, ownerUserId: scope.ownerUserId,
        pipelineId: scope.pipelineId, stageId: scope.stageId, opportunityName: `${form.enquiry} · ${name}`.slice(0, 200),
        task: { title: form.task, description: description.join('\n'), assigneeUserId: scope.ownerUserId },
      });
      return { status: 200, body: { eventId: event.eventId, status: 'accepted' } };
    } catch (error) {
      if (ownerRefusal(error)) return { status: 200, body: { eventId: event.eventId, status: 'needs_review' } };
      if (error instanceof IdempotencyKeyReusedError) return { status: 409, body: { error: 'event_conflict' } };
      return { status: 503, body: { error: 'temporarily_unavailable' } };
    }
  } };
}
