import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import { CrmCommandService } from '../../crm-pg/commands.js';
import { IdempotencyKeyReusedError } from '../../crm-pg/errors.js';
import type { CrmTransactionRunner } from '../../crm-pg/types.js';
import { requestDatabaseContext } from '../../db/rls.js';
import { inboxSignature, type InboxCrmConfig } from '../group-hq-crm/inbox.js';
import { normalisedEmail } from '../leadrelay/crm-feed-writer.js';

export const HTO_INTAKE_PATH = '/api/integrations/hto/intake/v1';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu;
const CHECKOUT_ID = /^cs_live_[A-Za-z0-9]{1,120}$/u;
const CONSENT_VERSION = 'hto-website-v1';

export function loadHtoIntakeConfig(env: NodeJS.ProcessEnv, inbox: InboxCrmConfig | undefined) {
  const secret = env.R72_HTO_INTAKE_SECRET?.trim();
  const actorUserId = env.R72_HTO_INTAKE_ACTOR_USER_ID?.trim().toLowerCase();
  const donationStageId = env.R72_HTO_DONATION_STAGE_ID?.trim().toLowerCase();
  if (!secret && !actorUserId && !donationStageId) return undefined;
  const scope = inbox?.scopes.hto;
  const otherSecrets = [inbox?.secret, env.SESSION_SECRET, env.R72_HNH_LEAD_SECRET,
    env.R72_PIUK_WP_LEAD_SECRET, env.R72_KPUK_BRIEF_INTAKE_SECRET];
  if (!scope || !secret || !/^[\x21-\x7e]{32,256}$/u.test(secret) || otherSecrets.includes(secret)
      || !actorUserId || !UUID.test(actorUserId) || actorUserId === scope.ownerUserId
      || !donationStageId || !UUID.test(donationStageId) || donationStageId === scope.stageId) {
    throw new Error('Help the Orphans intake needs a dedicated key, CRM integration identity and donation stage');
  }
  return { secret, actorUserId, donationStageId, scope };
}

function parseEvent(body: Buffer) {
  const event = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(body));
  const email = typeof event?.email === 'string' && event.email.length <= 320
    ? normalisedEmail(event.email) : null;
  if (!email) throw new Error('Invalid email');
  if (event.type === 'supporter' || event.type === 'fundraising') {
    if (event.consentVersion !== CONSENT_VERSION) throw new Error('Unknown form copy');
    return { type: event.type as 'supporter' | 'fundraising', email };
  }
  if (event.type !== 'donation' || !['one-off', 'monthly'].includes(event.frequency)
      || typeof event.checkoutId !== 'string' || !CHECKOUT_ID.test(event.checkoutId)
      || typeof event.receivedAt !== 'string' || new Date(event.receivedAt).toISOString() !== event.receivedAt
      || !Number.isSafeInteger(event.amountPence) || event.amountPence < 1 || event.amountPence > 2_500_000
      || (event.name != null && (typeof event.name !== 'string' || event.name.length > 120
        || /[\u0000-\u001f\u007f]/u.test(event.name)))) throw new Error('Invalid donation');
  return {
    type: 'donation' as const, email, name: (event.name as string | null)?.trim() || email,
    checkoutId: event.checkoutId as string, amountPence: event.amountPence as number,
    frequency: event.frequency as 'one-off' | 'monthly', receivedAt: event.receivedAt as string,
  };
}

export interface HtoIntake {
  receive(timestamp: unknown, signature: unknown, body: Buffer): Promise<{ status: number; body: object }>;
}

export function createHtoIntake(config: NonNullable<ReturnType<typeof loadHtoIntakeConfig>>,
    runner: CrmTransactionRunner, now = Date.now): HtoIntake {
  const commands = new CrmCommandService({ transactionRunner: runner, now: () => new Date(now()) });
  const { scope } = config;
  return { async receive(timestamp, signature, body) {
    if (typeof timestamp !== 'string' || !/^\d{10}$/u.test(timestamp) || Math.abs(now() / 1000 - Number(timestamp)) > 300
        || typeof signature !== 'string' || !/^[a-f0-9]{64}$/u.test(signature)
        || !timingSafeEqual(Buffer.from(signature, 'hex'), Buffer.from(inboxSignature(config.secret, timestamp, 'POST', HTO_INTAKE_PATH, body), 'hex'))) {
      return { status: 401, body: { error: 'unauthorised' } };
    }
    let event: ReturnType<typeof parseEvent>;
    try { event = parseEvent(body); }
    catch { return { status: 400, body: { error: 'invalid_event' } }; }

    const donation = event.type === 'donation' ? event : null;
    const fundraising = event.type === 'fundraising';
    // A supporter's update request and separate invitation to discuss donations can each be recorded once.
    const identifier = donation
      ? createHash('sha256').update(donation.checkoutId).digest('hex')
      : createHmac('sha256', scope.workspaceId).update(event.email).digest('hex');
    const key = `hto.${event.type}.${identifier}`;
    const name = (donation?.name ?? event.email).slice(0, 200);
    const label = donation ? (donation.frequency === 'monthly' ? 'Monthly donation' : 'One-off donation')
      : fundraising ? 'Donation enquiry' : 'New supporter';
    const task = donation ? {
      title: 'Thank donor for their gift',
      description: `${label} recorded by Stripe on ${donation.receivedAt.slice(0, 10)}. Checkout reference: ${donation.checkoutId}.`,
      assigneeUserId: scope.ownerUserId,
    } : fundraising ? {
      title: 'Follow up donation enquiry',
      description: `The supporter asked Help the Orphans to contact them about donating by email. Website consent copy: ${CONSENT_VERSION}.`,
      assigneeUserId: scope.ownerUserId,
    } : null;

    try {
      const result = await commands.createLead(requestDatabaseContext({
        workspaceId: scope.workspaceId, userId: config.actorUserId, requestId: key,
      }), {
        commandKey: key, displayName: name, source: donation ? 'hto:stripe'
          : fundraising ? 'hto:website_donation_enquiry_v1' : 'hto:website_updates_v1',
        contactPoints: [{ kind: 'email', value: event.email }],
        ownerUserId: scope.ownerUserId, pipelineId: scope.pipelineId,
        stageId: donation ? config.donationStageId : scope.stageId,
        opportunityName: `${label} · ${name}`.slice(0, 200),
        ...(donation ? { valueMinor: donation.amountPence, currency: 'GBP' } : {}),
        ...(task ? { task } : {}),
      });
      return { status: 200, body: { status: 'accepted', disposition: result.disposition } };
    } catch (error) {
      if (error instanceof IdempotencyKeyReusedError) return { status: 409, body: { error: 'event_conflict' } };
      return { status: 503, body: { error: 'temporarily_unavailable' } };
    }
  } };
}
