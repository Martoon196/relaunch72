import { createHmac, timingSafeEqual } from 'node:crypto';
import { CrmCommandService } from '../../crm-pg/commands.js';
import { IdempotencyKeyReusedError } from '../../crm-pg/errors.js';
import type { CrmTransactionRunner, LeadContactPointInput } from '../../crm-pg/types.js';
import { requestDatabaseContext } from '../../db/rls.js';
import type { InboxCrmConfig } from '../group-hq-crm/inbox.js';
import { normalisedEmail, ownerRefusal } from '../leadrelay/crm-feed-writer.js';
import { ukPhonePoint } from '../wordpress-leads/intake.js';

export const HNH_LEAD_INTAKE_PATH = '/api/integrations/hnh/lead-intake/v1';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu;

function clean(value: unknown, limit: number): string {
  if (typeof value !== 'string' || value.length > limit || /[\u0000-\u001f\u007f]/u.test(value)) throw new Error('Invalid field');
  return value.trim();
}

export function loadHnhLeadConfig(env: NodeJS.ProcessEnv, inbox: InboxCrmConfig | undefined) {
  const secret = env.R72_HNH_LEAD_SECRET;
  const actorUserId = env.R72_HNH_LEAD_ACTOR_USER_ID?.trim().toLowerCase();
  if (!secret && !actorUserId) return undefined;
  const scope = inbox?.scopes.hnh;
  if (!scope || !secret || !/^[\x21-\x7e]{32,256}$/u.test(secret) || secret === inbox?.secret
      || secret === env.R72_PIUK_WP_LEAD_SECRET || secret === env.R72_KPUK_BRIEF_INTAKE_SECRET
      || !actorUserId || !UUID.test(actorUserId) || actorUserId === scope.ownerUserId) {
    throw new Error('Hello New Home intake needs a dedicated key and CRM integration identity');
  }
  return { secret, actorUserId, scope };
}

export interface HnhLeadIntake {
  receive(timestamp: unknown, signature: unknown, body: Buffer): Promise<{ status: number; body: object }>;
}

export function createHnhLeadIntake(config: NonNullable<ReturnType<typeof loadHnhLeadConfig>>, runner: CrmTransactionRunner,
    now = Date.now): HnhLeadIntake {
  const commands = new CrmCommandService({ transactionRunner: runner });
  const { scope } = config;
  return { async receive(timestamp, signature, body) {
    if (typeof timestamp !== 'string' || !/^\d{10}$/u.test(timestamp) || Math.abs(now() / 1000 - Number(timestamp)) > 300
        || typeof signature !== 'string' || !/^[0-9a-f]{64}$/u.test(signature)) {
      return { status: 401, body: { error: 'unauthorised' } };
    }
    const expected = createHmac('sha256', config.secret).update(`${timestamp}\nPOST\n${HNH_LEAD_INTAKE_PATH}\n`).update(body).digest();
    if (!timingSafeEqual(Buffer.from(signature, 'hex'), expected)) return { status: 401, body: { error: 'unauthorised' } };

    let intake: { id: number; name: string; kind: string; at: string; phone: string; points: LeadContactPointInput[] };
    try {
      const e = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(body));
      if (!Number.isSafeInteger(e?.id) || e.id < 1 || e.type !== 'hnh.enquiry.created'
          || typeof e.createdAt !== 'string' || new Date(e.createdAt).toISOString() !== e.createdAt
          || !/^[a-z][a-z0-9_]{0,29}$/u.test(e.kind)) throw new Error('Invalid event');
      const phone = clean(e.phone, 80);
      const email = normalisedEmail(clean(e.email, 320));
      const number = ukPhonePoint(phone);
      const points: LeadContactPointInput[] = [];
      if (email) points.push({ kind: 'email', value: email });
      if (number) points.push({ kind: 'phone', value: number });
      intake = { id: e.id, name: clean(e.name, 180) || `Hello New Home enquiry #${e.id}`, kind: e.kind, at: e.createdAt, phone, points };
    } catch { return { status: 400, body: { error: 'invalid_event' } }; }

    const { id, name, kind, at, phone, points } = intake;
    const review = { status: 200, body: { id, status: 'needs_review' } };
    if (!points.length) return review;
    const key = `hnh.enquiry.${id}`;
    const context = requestDatabaseContext({ workspaceId: scope.workspaceId, userId: config.actorUserId, requestId: key });
    const description = [
      `Hello New Home enquiry #${id} received ${at}`,
      `Enquiry type: ${kind.replace(/_/g, ' ')}`,
      `Open the original: https://hellonewhome.co.uk/admin/leads/${id}`,
      phone && !ukPhonePoint(phone) ? `Check number from the enquiry: ${phone}` : '',
    ].filter(Boolean).join('\n');
    try {
      await commands.createLead(context, {
        commandKey: key, displayName: name, source: 'hnh:website', contactPoints: points, ownerUserId: scope.ownerUserId,
        pipelineId: scope.pipelineId, stageId: scope.stageId, opportunityName: `Hello New Home enquiry · ${name}`.slice(0, 200),
        task: { title: 'Follow up Hello New Home enquiry', description, assigneeUserId: scope.ownerUserId },
      });
      return { status: 200, body: { id, status: 'accepted' } };
    } catch (error) {
      if (ownerRefusal(error)) return review;
      if (error instanceof IdempotencyKeyReusedError) return { status: 409, body: { error: 'event_conflict' } };
      return { status: 503, body: { error: 'temporarily_unavailable' } };
    }
  } };
}
