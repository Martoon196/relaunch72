import { createHmac, timingSafeEqual } from 'node:crypto';
import { CrmCommandService } from '../../crm-pg/commands.js';
import { IdempotencyKeyReusedError } from '../../crm-pg/errors.js';
import type { CrmTransactionRunner, LeadContactPointInput } from '../../crm-pg/types.js';
import { requestDatabaseContext } from '../../db/rls.js';
import type { InboxCrmConfig } from '../group-hq-crm/inbox.js';
import { normalisedEmail, normalisedPhone, ownerRefusal } from '../leadrelay/crm-feed-writer.js';

export const KPUK_BRIEF_INTAKE_PATH = '/api/integrations/kpuk/lead-intake/v1';
export const KPUK_BRIEF_SOURCE = 'kpuk:investor_brief';
export const KPUK_BRIEF_MAX_BYTES = 8 * 1024;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu;
const STRATEGIES = ['brr', 'hmo', 'flip', 'r2r', 'dev'];
const DEAL_CHECK_SOURCE = 'kpuk:deal_check';

export interface KpukBriefIntakeConfig {
  secret: string;
  actorUserId: string;
  workspaceId: string;
  ownerUserId: string;
  pipelineId: string;
  stageId: string;
}

export function loadKpukBriefIntakeConfig(env: NodeJS.ProcessEnv, inbox: InboxCrmConfig | undefined): KpukBriefIntakeConfig | undefined {
  const secret = env.R72_KPUK_BRIEF_INTAKE_SECRET;
  const actorUserId = env.R72_KPUK_BRIEF_INTAKE_ACTOR_USER_ID?.trim().toLowerCase();
  if (!secret && !actorUserId) return undefined;
  const scope = inbox?.scopes.kp;
  if (!secret || secret !== secret.trim() || secret.length < 32 || secret.length > 256 || secret === inbox?.secret
      || !scope || !actorUserId || !UUID.test(actorUserId) || actorUserId === scope.ownerUserId) {
    throw new Error('KPUK brief intake needs a dedicated secret, an integration user and the Key Properties CRM scope');
  }
  return { secret, actorUserId, workspaceId: scope.workspaceId, ownerUserId: scope.ownerUserId,
    pipelineId: scope.pipelineId, stageId: scope.stageId };
}

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function optionalText(value: unknown, max: number): string | null {
  if (value == null) return null;
  if (typeof value !== 'string' || value.length > max || value.includes('\u0000')) throw new Error('Invalid field');
  return value.trim() || null;
}

function optionalBudget(value: unknown): number | null {
  if (value == null) return null;
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0 || value > 2_147_483_647) throw new Error('Invalid budget');
  return value;
}

function budgetLabel(min: number | null, max: number | null): string | null {
  const gbp = (amount: number) => `£${amount.toLocaleString('en-GB')}`;
  if (min === null) return max === null ? null : `Up to ${gbp(max)}`;
  if (max === null) return `From ${gbp(min)}`;
  return min === max ? gbp(min) : `${gbp(min)}–${gbp(max)}`;
}

function parseBrief(body: Buffer) {
  const value: unknown = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(body));
  if (!record(value) || (value.type !== 'kpuk.investor_brief.submitted' && value.type !== 'kpuk.deal_check.submitted') || !record(value.lead)
      || typeof value.eventId !== 'string' || !UUID.test(value.eventId)
      || typeof value.occurredAt !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/u.test(value.occurredAt)
      || new Date(value.occurredAt).toISOString() !== value.occurredAt) throw new Error('Invalid event');
  const { lead } = value;
  if (typeof lead.investorId !== 'number' || !Number.isSafeInteger(lead.investorId) || lead.investorId < 1
      || !Array.isArray(lead.strategies) || lead.strategies.length > STRATEGIES.length
      || lead.strategies.some(item => typeof item !== 'string' || !STRATEGIES.includes(item))) throw new Error('Invalid investor brief');

  const email = normalisedEmail(optionalText(lead.email, KPUK_BRIEF_MAX_BYTES));
  const rawPhone = optionalText(lead.phone, 80);
  // A copied UK number may include both the international prefix and the optional trunk zero.
  const phone = normalisedPhone(rawPhone?.replace(/^(\+44|0044)\s*\(0\)/u, '$1') ?? null);
  const points: LeadContactPointInput[] = [];
  if (email) points.push({ kind: 'email', value: email });
  if (phone) points.push({ kind: 'phone', value: phone });
  const displayName = optionalText(lead.name, 180) ?? `KPUK investor #${lead.investorId}`;
  const budget = budgetLabel(optionalBudget(lead.budgetMin), optionalBudget(lead.budgetMax));
  const areas = optionalText(lead.areas, 300);
  const timeline = optionalText(lead.timeline, 120);
  const financing = optionalText(lead.financing, 80);
  const strategies = lead.strategies.map((item: string) => item.toUpperCase()).join(', ');
  const dealCheck = value.type === 'kpuk.deal_check.submitted';
  const label = dealCheck ? 'KPUK Deal Check' : 'KPUK Investor Brief';
  const description = [
    `${label} #${lead.investorId} received ${value.occurredAt}`,
    strategies && `Strategies: ${strategies}`, budget && `Budget: ${budget}`, areas && `Areas: ${areas}`,
    timeline && `Timeline: ${timeline}`, financing && `Financing: ${financing}`,
    rawPhone && !phone && `Check number from the form: ${rawPhone}`,
  ].filter(Boolean).join('\n');
  return { eventId: value.eventId.toLowerCase(), displayName, points, description, label, source: dealCheck ? DEAL_CHECK_SOURCE : KPUK_BRIEF_SOURCE };
}

function authentic(secret: string, timestamp: unknown, signature: unknown, body: Buffer, now: number): boolean {
  if (typeof timestamp !== 'string' || !/^\d{10}$/u.test(timestamp) || Math.abs(now / 1000 - Number(timestamp)) > 300
      || typeof signature !== 'string' || !/^[a-f0-9]{64}$/u.test(signature)) return false;
  const expected = createHmac('sha256', secret).update(`${timestamp}\nPOST\n${KPUK_BRIEF_INTAKE_PATH}\n`).update(body).digest();
  return timingSafeEqual(Buffer.from(signature, 'hex'), expected);
}

export interface KpukBriefIntake {
  receive(timestamp: unknown, signature: unknown, body: Buffer): Promise<{ status: number; body: object }>;
}

export function createKpukBriefIntake(config: KpukBriefIntakeConfig, transactionRunner: CrmTransactionRunner,
    now = Date.now): KpukBriefIntake {
  const commands = new CrmCommandService({ transactionRunner });
  return { async receive(timestamp, signature, body) {
    if (!authentic(config.secret, timestamp, signature, body, now())) return { status: 401, body: { error: 'unauthorised' } };

    let brief: ReturnType<typeof parseBrief>;
    try { brief = parseBrief(body); }
    catch { return { status: 400, body: { error: 'invalid_event' } }; }

    const { eventId } = brief;
    const review = { status: 200, body: { eventId, status: 'needs_review' } };
    if (!brief.points.length) return review;
    const commandKey = `kpuk.brief.${eventId}`;
    const context = requestDatabaseContext({ workspaceId: config.workspaceId, userId: config.actorUserId, requestId: commandKey });
    try {
      await commands.createLead(context, {
        commandKey,
        displayName: brief.displayName,
        source: brief.source,
        ownerUserId: config.ownerUserId,
        contactPoints: brief.points,
        pipelineId: config.pipelineId,
        stageId: config.stageId,
        opportunityName: `${brief.label} · ${brief.displayName}`.slice(0, 200),
        task: { title: `Follow up ${brief.label}`, description: brief.description, assigneeUserId: config.ownerUserId },
      });
      return { status: 200, body: { eventId, status: 'accepted' } };
    } catch (error) {
      if (ownerRefusal(error)) return review;
      if (error instanceof IdempotencyKeyReusedError) return { status: 409, body: { error: 'event_conflict' } };
      return { status: 503, body: { error: 'temporarily_unavailable' } };
    }
  } };
}
