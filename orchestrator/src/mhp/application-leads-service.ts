/**
 * One Lane Mentoring applications into the Martin Howard Property brand CRM (Leads).
 *
 * The public form (/api/mhp/apply) saves the application first (app_private.mhp_record_application). Only after that has
 * committed is the application copied into the MHP marketing workspace, through the CRM's own command (crm.createLead):
 *
 *  - the person is matched by their normalised email within that workspace, or a contact is made when there is none;
 *  - every application gets its own enquiry ("MHP Mentoring Application · name") in the default enquiries pipeline's
 *    "New" stage and exactly one staff follow-up task, keyed by the saved application ID (mhp.application.<id>), so a
 *    retry, a second delivery or the owner's catch-up replays the same result instead of making another;
 *  - an "mhp.application.received" timeline entry on the contact, enquiry and task carries the application ID: it links
 *    the follow-up to the saved application and is how any later run (whoever it acts as) knows it is already in Leads;
 *  - only the permissions the applicant gave are carried across: marketing emails "opted in" only when they ticked the
 *    box; otherwise the email is left "unknown" (never "opted out", which would block one-to-one replies about the
 *    application). The phone is added unverified with permission "unknown", and only if no other record holds it.
 *
 * Failures never change the applicant's confirmation. The copy is retried in this process, and the saved application is
 * the durable source: the owner's next visit to HQ › Applications brings in anything still waiting. Off unless
 * MHP_APPLICATION_LEADS_SINCE is set; applications received before that time are left for a reviewed backfill.
 */
import { randomUUID } from 'node:crypto';
import { CrmCommandService } from '../crm-pg/commands.js';
import { CrmPgRepository } from '../crm-pg/repository.js';
import type { CreateLeadResult, CrmTransactionRunner, SqlExecutor } from '../crm-pg/types.js';
import { requestDatabaseContext, type DatabaseRequestContext } from '../db/rls.js';
import type { PortalSessionIdentity } from '../portal/auth-service.js';
import { bookLeadPhone, bookPhoneVariants, lockPerson } from './book-leads-service.js';
import { MHP_CONSENT_VERSION, type MhpApplication, type MhpApplicationRecord } from './growth-service.js';
import { MHP_MARKETING_WORKSPACE_ID } from './marketing-workspace-service.js';
import { createOrReplaySignupLead, newEnquiryStage, SIGNUP_LEAD_BATCH_SIZE, SIGNUP_LEAD_UUID, type SignupLeadAudience } from './signup-leads.js';

export const MHP_APPLICATION_SOURCE = 'MHP Mentoring Application';
export const MHP_APPLICATION_ENQUIRY_PREFIX = 'MHP Mentoring Application';
export const MHP_APPLICATION_TASK_TITLE = 'Follow up MHP Mentoring Application';
export const MHP_APPLICATION_ACTIVITY = 'mhp.application.received';
export const applicationLeadKey = (applicationId: string): string => `mhp.application.${applicationId}`;
const AUDIENCE: Pick<SignupLeadAudience, 'tag'> = { tag: 'application' };

export interface MhpApplicationLeadCandidate {
  applicationId: string;
  /** Known when the form has just saved it; the owner's saved list does not carry it. */
  prospectId: string | null;
  name: string; email: string; phone: string | null;
  location: string; experience: string; door: string; hours: string; objective: string; obstacle: string; support: string;
  discuss: boolean;
  /** The marketing-emails box on this application. */
  marketingEmails: boolean;
  source: string;
  receivedAt: string;
  recordedFrom: 'form' | 'saved-application';
}

export type MhpApplicationSkipReason = 'test_address' | 'several_contacts' | 'archived_contact' | 'deleted_contact' | 'shared_contact' | 'kept_changing';
export const MHP_APPLICATION_SKIP_TEXT: Readonly<Record<MhpApplicationSkipReason, string>> = Object.freeze({
  test_address: 'a test address (.invalid), never copied',
  several_contacts: 'more than one record in Leads has this email; merge them, then refresh',
  archived_contact: 'the person\'s record in Leads is archived; restore it, then refresh',
  deleted_contact: 'the person\'s record in Leads was deleted; restore or resolve it, then refresh',
  shared_contact: 'this email is marked as shared in Leads; sort out the record, then refresh',
  kept_changing: 'the person\'s record kept changing; refresh to try again',
});

export type MhpApplicationLeadOutcome =
  | { outcome: 'created'; contactId: string; opportunityId: string; taskId: string | null; createdContact: boolean; email: EmailPermission; phone: PhoneOutcome }
  | { outcome: 'present'; contactId: string | null; opportunityId: string | null; taskId: string | null }
  | { outcome: 'skipped'; reason: MhpApplicationSkipReason };

export type MhpApplicationLeadStatus =
  | { state: 'in_leads'; contactId: string | null; opportunityId: string | null; stage: string | null }
  | { state: 'not_yet' }
  | { state: 'before_start' }
  | { state: 'held_back' }
  | { state: 'needs_you'; reason: MhpApplicationSkipReason };

export interface MhpApplicationLeadStatuses {
  available: boolean; byApplication: ReadonlyMap<string, MhpApplicationLeadStatus>; inLeads: number; waiting: number; since: string;
}

type EmailPermission = 'opted_in' | 'unknown' | 'kept';
type PhoneOutcome = 'added' | 'present' | 'other_contact' | 'not_a_number' | 'none';

const normalEmail = (value: string): string => value.trim().toLowerCase();
const yes = (value: boolean): string => (value ? 'Yes' : 'No');

export function applicationCandidateFromForm(application: MhpApplication, saved: { applicationId: string; prospectId: string }, now: number): MhpApplicationLeadCandidate {
  return { applicationId: saved.applicationId, prospectId: saved.prospectId, name: application.name.trim(), email: normalEmail(application.email),
    phone: application.phone?.trim() || null, location: application.location, experience: application.experience, door: application.door,
    hours: application.hours, objective: application.objective, obstacle: application.obstacle, support: application.support,
    discuss: application.discuss, marketingEmails: application.optIn, source: application.source,
    receivedAt: new Date(now).toISOString(), recordedFrom: 'form' };
}

export function applicationCandidateFromRecord(record: MhpApplicationRecord): MhpApplicationLeadCandidate {
  return { applicationId: record.id, prospectId: null, name: record.name.trim(), email: normalEmail(record.email),
    phone: record.phone?.trim() || null, location: record.location, experience: record.experience, door: record.door, hours: record.hours,
    objective: record.objective, obstacle: record.obstacle, support: record.support, discuss: record.discuss === true,
    marketingEmails: record.marketingConsent === true, source: record.source, receivedAt: new Date(record.createdAt).toISOString(),
    recordedFrom: 'saved-application' };
}

/**
 * The follow-up's due time: 12:00 UTC on the first working day after the UK date the application was received
 * (Saturday and Sunday move to Monday; bank holidays are not known here). Taken from the application, not the clock,
 * so every delivery of one application sends crm.createLead the same command.
 */
export function applicationTaskDue(receivedAt: string): string {
  const day = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/London', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(receivedAt));
  const due = new Date(`${day}T12:00:00.000Z`);
  do due.setUTCDate(due.getUTCDate() + 1); while (due.getUTCDay() === 0 || due.getUTCDay() === 6);
  return due.toISOString();
}

/**
 * The task text: the application as the applicant gave it, and a link back to it in Owner HQ. Built only from the saved
 * application's own fields, so the form's copy and the owner's catch-up produce exactly the same text.
 */
export function applicationTaskDescription(candidate: MhpApplicationLeadCandidate): string {
  const typed = (candidate.phone ?? '').slice(0, 40);
  return [
    `New One Lane Mentoring application from the website (${candidate.source}).`,
    `Application ID: ${candidate.applicationId}. The saved application is in Owner HQ › Applications: /hq/applications#app-${candidate.applicationId}`,
    `Email: ${candidate.email}`,
    typed ? `Phone: ${typed} (as typed on the form; not checked)` : 'Phone: none given.',
    `Town or area: ${candidate.location}`,
    `Door: ${candidate.door}`,
    `Experience: ${candidate.experience}`,
    `Hours a week: ${candidate.hours}`,
    `90-day objective: ${candidate.objective}`,
    `Biggest obstacle: ${candidate.obstacle}`,
    `Support wanted: ${candidate.support}`,
    `Happy to discuss the application: ${yes(candidate.discuss)}`,
    candidate.marketingEmails ? 'Marketing emails: yes (they ticked the box on the form).'
      : 'Marketing emails: not given. Contact them about their application only.',
    'Texts and WhatsApp offers: not asked on this form. Use the phone only about the application.',
  ].join('\n').slice(0, 4_000);
}

function applicationEvidence(candidate: MhpApplicationLeadCandidate): Record<string, string | boolean | null> {
  return { source: MHP_APPLICATION_SOURCE, applicationId: candidate.applicationId, prospectId: candidate.prospectId, receivedAt: candidate.receivedAt,
    formSource: candidate.source, privacyConsent: true, privacyConsentVersion: MHP_CONSENT_VERSION, marketingEmails: candidate.marketingEmails,
    discuss: candidate.discuss, recordedFrom: candidate.recordedFrom };
}

type Classified =
  | { kind: 'recorded'; contactId: string | null; opportunityId: string | null; taskId: string | null }
  | { kind: 'create'; contactId: string | null }
  | { kind: 'blocked'; reason: MhpApplicationSkipReason };

/** Whether this application is already in Leads (by anyone), and who its email belongs to. Reads only; under the person lock. */
async function classify(tx: SqlExecutor, candidate: MhpApplicationLeadCandidate, actorUserId: string): Promise<Classified> {
  const recorded = (await tx.query<{ contactId: string | null; opportunityId: string | null; taskId: string | null }>(`/* mhp.application-lead-recorded */
    SELECT contact_id AS "contactId", opportunity_id AS "opportunityId", task_id AS "taskId" FROM app.activities
    WHERE workspace_id=app_private.current_workspace_id() AND activity_type=$1 AND metadata->>'applicationId'=$2
    ORDER BY occurred_at,id LIMIT 1`, [MHP_APPLICATION_ACTIVITY, candidate.applicationId])).rows[0];
  if (recorded) return { kind: 'recorded', ...recorded };
  // Our own completed receipt without its timeline entry cannot happen (one transaction), but it is still proof.
  const receipt = (await tx.query<{ result: { contactId?: unknown; opportunityId?: unknown; taskId?: unknown } | null }>(`/* mhp.application-lead-receipt */
    SELECT result FROM app.command_receipts WHERE workspace_id=app_private.current_workspace_id() AND actor_user_id=$1
      AND command_name='crm.createLead' AND idempotency_key=$2 AND status='succeeded'`, [actorUserId, applicationLeadKey(candidate.applicationId)])).rows[0];
  if (receipt) {
    const text = (value: unknown): string | null => (typeof value === 'string' ? value : null);
    return { kind: 'recorded', contactId: text(receipt.result?.contactId), opportunityId: text(receipt.result?.opportunityId), taskId: text(receipt.result?.taskId) };
  }
  const rows = (await tx.query<{ contactId: string; dedupeState: string; deleted: boolean; lifecycle: string }>(`/* mhp.application-lead-classify */
    SELECT cp.contact_id AS "contactId", cp.dedupe_state AS "dedupeState", c.deleted_at IS NOT NULL AS deleted, c.lifecycle_status AS lifecycle
    FROM app.contact_points cp JOIN app.contacts c ON c.workspace_id=cp.workspace_id AND c.id=cp.contact_id
    WHERE cp.workspace_id=app_private.current_workspace_id() AND cp.kind='email' AND lower(cp.normalized_value)=$1 AND cp.deleted_at IS NULL
    ORDER BY cp.id`, [candidate.email])).rows;
  if (rows.length > 1) return { kind: 'blocked', reason: 'several_contacts' };
  const row = rows[0];
  if (!row) return { kind: 'create', contactId: null };
  if (row.deleted) return { kind: 'blocked', reason: 'deleted_contact' };
  if (row.dedupeState !== 'normal') return { kind: 'blocked', reason: 'shared_contact' };
  if (row.lifecycle === 'archived') return { kind: 'blocked', reason: 'archived_contact' };
  return { kind: 'create', contactId: row.contactId };
}

class ProjectionChanged extends Error {}
const refusedOwner = (error: unknown): boolean => (error as { code?: unknown })?.code === 'forbidden_scope';

/**
 * Marketing emails on a person already in Leads: "unknown" becomes "opted in" only when they ticked the box on this
 * application and nothing ever suppressed, denied or withdrawn that email. Any other state is kept as it is (an earlier
 * opt-out always wins; never a downgrade).
 */
async function emailPermission(tx: SqlExecutor, contactId: string, candidate: MhpApplicationLeadCandidate): Promise<EmailPermission> {
  if (!candidate.marketingEmails) return 'unknown';
  const point = (await tx.query<{ id: string; consent: string; blocked: boolean }>(`/* mhp.application-lead-email */
    SELECT p.id, p.consent_status AS consent,
      EXISTS(SELECT 1 FROM app.communication_suppression_events s WHERE s.workspace_id=p.workspace_id AND s.contact_point_id=p.id)
      OR EXISTS(SELECT 1 FROM app.communication_consent_events e WHERE e.workspace_id=p.workspace_id AND e.contact_point_id=p.id
        AND e.state IN ('denied','withdrawn')) AS blocked
    FROM app.contact_points p WHERE p.workspace_id=app_private.current_workspace_id() AND p.contact_id=$1::uuid AND p.kind='email'
      AND lower(p.normalized_value)=$2 AND p.deleted_at IS NULL AND p.dedupe_state='normal' FOR UPDATE OF p`, [contactId, candidate.email])).rows[0];
  if (!point) return 'kept';
  if (point.consent === 'opted_in') return 'opted_in';
  if (point.consent !== 'unknown' || point.blocked) return 'kept';
  await tx.query(`/* mhp.application-lead-email-permission */ UPDATE app.contact_points SET consent_status='opted_in', row_version=row_version+1,
    updated_at=greatest(updated_at,clock_timestamp()) WHERE workspace_id=app_private.current_workspace_id() AND id=$1::uuid AND contact_id=$2::uuid`, [point.id, contactId]);
  return 'opted_in';
}

/**
 * The phone given on the form, as an unverified point with permission "unknown", only when no record in Leads already
 * holds that number (07… and +447… are one number): an applicant must not be able to attach their application to someone
 * else's record by typing that person's number. Never verified, never "opted in", never replaces a primary.
 */
async function addPhone(tx: SqlExecutor, contactId: string, candidate: MhpApplicationLeadCandidate, now: Date): Promise<PhoneOutcome> {
  if (!candidate.phone) return 'none';
  const number = bookLeadPhone(candidate.phone);
  if (!number) return 'not_a_number';
  const repository = new CrmPgRepository(tx);
  for (const variant of bookPhoneVariants(number)) {
    const holder = await repository.findContactPoint('phone', variant);
    if (holder) return holder.contactId === contactId ? 'present' : 'other_contact';
  }
  const inserted = await repository.insertContactPoint({ id: randomUUID(), contactId, kind: 'phone', label: 'Phone (unverified)',
    value: candidate.phone.slice(0, 320), normalizedValue: number, isPrimary: !(await repository.hasPrimaryContactPoint(contactId, 'phone')),
    consentStatus: 'unknown', createdAt: now.toISOString() });
  return inserted ? 'added' : 'other_contact';
}

/** The timeline entry that links the contact, the enquiry and the follow-up to the saved application. */
async function recordApplication(tx: SqlExecutor, context: DatabaseRequestContext, created: CreateLeadResult, candidate: MhpApplicationLeadCandidate,
  now: Date): Promise<{ email: EmailPermission; phone: PhoneOutcome }> {
  const email = created.createdContact ? (candidate.marketingEmails ? 'opted_in' : 'unknown') : await emailPermission(tx, created.contactId, candidate);
  const phone = await addPhone(tx, created.contactId, candidate, now);
  const notes = [
    created.createdContact ? 'New record in Leads.' : 'Added to the person\'s existing record in Leads (matched by email).',
    email === 'opted_in' ? 'Marketing emails: opted in (ticked on this application).'
      : email === 'kept' ? 'Marketing emails: they ticked the box, but Leads already records an opt-out or a block for this email, so it was kept.'
        : 'Marketing emails: left as not given.',
    phone === 'added' ? 'Phone added as unverified, permission unknown.'
      : phone === 'present' ? 'Phone already on this record.'
        : phone === 'other_contact' ? 'The phone number already belongs to another record in Leads, so it was not added here.'
          : phone === 'not_a_number' ? 'The phone given does not look like a complete number, so it was not added; it is in the follow-up task.' : '',
  ].filter(Boolean).join('\n');
  const id = randomUUID();
  const received = new Date(candidate.receivedAt);
  const occurredAt = Number.isFinite(received.getTime()) && received <= now ? received : now;
  await new CrmPgRepository(tx).insertActivity({ id, contactId: created.contactId, opportunityId: created.opportunityId, taskId: created.taskId,
    activityType: MHP_APPLICATION_ACTIVITY, actorUserId: context.userId ?? null, actorKind: 'user', subject: 'MHP Mentoring Application received',
    body: `${applicationTaskDescription(candidate)}\n${notes}`.slice(0, 8_000),
    metadata: { ...applicationEvidence(candidate), createdContact: created.createdContact, emailPermission: email, phone },
    requestId: context.requestId, correlationId: id, causationId: null, occurredAt: occurredAt.toISOString() });
  return { email, phone };
}

export interface MhpApplicationLeadDependencies {
  /** The CRM command identity's runner that re-checks, in every transaction, that the acting user manages the workspace. */
  transactions: CrmTransactionRunner;
  /** The MHP brand's lead owner (R72_GROUP_HQ_INBOX_SCOPES "mhp" ownerUserId), as for book sign-ups; null when not configured. */
  ownerUserId: string | null;
  /** The MHP marketing workspace's one active owner, read at the owner's visit (only when ownerUserId is null or refused). */
  workspaceOwner?: (identity: PortalSessionIdentity) => Promise<string | null>;
  /** Applications received before this time are left alone (the reviewed backfill moves it earlier). */
  since: string;
  /** Saved applications never copied into Leads (test records found in the review), by application ID. */
  skip?: ReadonlySet<string>;
  commands?: (runner: CrmTransactionRunner) => Pick<CrmCommandService, 'createLead'>;
  now?: () => number;
  /** Plain words, no personal data. */
  log?: (line: string) => void;
  retryDelaysMs?: readonly number[];
  schedule?: (run: () => void, delayMs: number) => void;
}

/** MHP_APPLICATION_LEADS_SINCE (an ISO time) and MHP_APPLICATION_LEADS_SKIP (application IDs); null when off or invalid. */
export function mhpApplicationLeadSettings(env: NodeJS.ProcessEnv): { since: string; skip: ReadonlySet<string> } | null {
  const raw = env.MHP_APPLICATION_LEADS_SINCE?.trim();
  if (!raw) return null;
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?(?:Z|[+-]\d{2}:\d{2})$/u.test(raw) || !Number.isFinite(Date.parse(raw))) {
    throw new Error('MHP_APPLICATION_LEADS_SINCE must be an ISO time such as 2026-12-10T00:00:00Z');
  }
  const skip = (env.MHP_APPLICATION_LEADS_SKIP ?? '').split(',').map(id => id.trim().toLowerCase()).filter(Boolean);
  if (skip.some(id => !SIGNUP_LEAD_UUID.test(id))) throw new Error('MHP_APPLICATION_LEADS_SKIP must list application IDs separated by commas');
  return { since: new Date(raw).toISOString(), skip: new Set(skip) };
}

export class MhpApplicationLeadService {
  private readonly now: () => number;
  private readonly log: (line: string) => void;
  private readonly commands: (runner: CrmTransactionRunner) => Pick<CrmCommandService, 'createLead'>;
  private readonly sinceMs: number;
  private ownerRefused = false;
  private lastProbe = 0;
  private warnedOff = false;
  private catchingUp: Promise<unknown> | null = null;

  constructor(private readonly deps: MhpApplicationLeadDependencies) {
    if (deps.ownerUserId !== null && !SIGNUP_LEAD_UUID.test(deps.ownerUserId)) throw new Error('Invalid MHP application lead owner');
    this.sinceMs = Date.parse(deps.since);
    if (!Number.isFinite(this.sinceMs)) throw new Error('Invalid MHP application lead start');
    this.now = deps.now ?? Date.now;
    this.log = deps.log ?? (line => console.warn(line));
    this.commands = deps.commands ?? (runner => new CrmCommandService({ transactionRunner: runner }));
  }

  get automatic(): boolean { return this.deps.ownerUserId !== null && !this.ownerRefused; }

  async probe(): Promise<'automatic' | 'no_owner' | 'owner_cannot_manage'> {
    this.lastProbe = this.now();
    if (this.deps.ownerUserId) {
      try { await this.deps.transactions.run(this.context(this.deps.ownerUserId), async () => null); this.ownerRefused = false; }
      catch (error) { if (refusedOwner(error)) this.ownerRefused = true; }
    }
    return this.deps.ownerUserId === null ? 'no_owner' : this.ownerRefused ? 'owner_cannot_manage' : 'automatic';
  }

  private noteFailure(error: unknown): void {
    if (refusedOwner(error) && !this.ownerRefused) {
      this.ownerRefused = true;
      this.log('mhp application leads: the configured MHP lead owner cannot manage the MHP marketing workspace; applications are saved and are brought into Leads at the owner\'s next visit to HQ › Applications.');
    }
  }

  private context(actorUserId: string, requestId = `mhp-application-lead:${randomUUID()}`): DatabaseRequestContext {
    return requestDatabaseContext({ workspaceId: MHP_MARKETING_WORKSPACE_ID, userId: actorUserId, requestId });
  }

  /** Whether this saved application is one the handoff may copy (received since the start, not held back, not a test address). */
  private eligible(candidate: Pick<MhpApplicationLeadCandidate, 'applicationId' | 'receivedAt'>): 'yes' | 'before_start' | 'held_back' {
    if (this.deps.skip?.has(candidate.applicationId.toLowerCase())) return 'held_back';
    return Date.parse(candidate.receivedAt) >= this.sinceMs ? 'yes' : 'before_start';
  }

  /** Copy one saved application into Leads as `actorUserId` (who also owns the enquiry and its follow-up). Idempotent by application ID. */
  async project(actorUserId: string, candidate: MhpApplicationLeadCandidate, requestId?: string): Promise<MhpApplicationLeadOutcome> {
    if (!SIGNUP_LEAD_UUID.test(candidate.applicationId)) throw new Error('Invalid application');
    if (candidate.email.endsWith('.invalid')) return { outcome: 'skipped', reason: 'test_address' };
    const context = this.context(actorUserId, requestId);
    const { transactions } = this.deps;
    for (let attempt = 0; attempt < 4; attempt++) {
      const state = await transactions.run(context, async tx => {
        await lockPerson(tx, candidate.email);
        return classify(tx, candidate, actorUserId);
      });
      if (state.kind === 'recorded') return { outcome: 'present', contactId: state.contactId, opportunityId: state.opportunityId, taskId: state.taskId };
      if (state.kind === 'blocked') return { outcome: 'skipped', reason: state.reason };
      const stage = await newEnquiryStage(transactions, context, AUDIENCE);
      let recorded: { email: EmailPermission; phone: PhoneOutcome } = { email: 'unknown', phone: 'none' };
      // The same lock and check again in the transaction that creates the lead: another delivery, another instance or
      // the owner's catch-up may have brought this application in, or the person's record changed, since the check above.
      const guarded: CrmTransactionRunner = { run: (ctx, operation) => transactions.run(ctx, async tx => {
        await lockPerson(tx, candidate.email);
        const again = await classify(tx, candidate, actorUserId);
        if (again.kind !== 'create' || again.contactId !== state.contactId) throw new ProjectionChanged();
        const result = await operation(tx);
        const created = result as unknown as CreateLeadResult;
        if (created.disposition === 'applied') recorded = await recordApplication(tx, ctx, created, candidate, new Date(this.now()));
        return result;
      }) };
      const name = (candidate.name || candidate.email).slice(0, 200);
      try {
        const created = await createOrReplaySignupLead({ transactions, commands: this.commands(guarded), context, audience: AUDIENCE, command: {
          commandKey: applicationLeadKey(candidate.applicationId), displayName: name, ownerUserId: actorUserId, source: MHP_APPLICATION_SOURCE,
          contactPoints: [{ kind: 'email', value: candidate.email, isPrimary: true, consentStatus: candidate.marketingEmails ? 'opted_in' : 'unknown' }],
          pipelineId: stage.pipelineId, stageId: stage.stageId,
          opportunityName: `${MHP_APPLICATION_ENQUIRY_PREFIX} · ${name}`.slice(0, 200), valueMinor: 0, currency: 'GBP',
          task: { title: MHP_APPLICATION_TASK_TITLE, description: applicationTaskDescription(candidate), assigneeUserId: actorUserId,
            dueAt: applicationTaskDue(candidate.receivedAt) },
        } });
        if (created.disposition === 'applied') {
          return { outcome: 'created', contactId: created.contactId, opportunityId: created.opportunityId, taskId: created.taskId,
            createdContact: created.createdContact, ...recorded };
        }
        // A replay: another delivery made it first. Go round once more and report what is there.
      } catch (error) {
        if (!(error instanceof ProjectionChanged)) throw error;
      }
    }
    this.log('mhp application leads: an application could not be copied into Leads because the person\'s record kept changing; it is listed for the owner on HQ › Applications.');
    return { outcome: 'skipped', reason: 'kept_changing' };
  }

  /**
   * After the public form has saved an application. Never awaited by the form and never throws: a failure is logged
   * (without personal data), retried in this process, and otherwise brought in from the saved application at the
   * owner's next visit to HQ › Applications.
   */
  afterApply(application: MhpApplication, saved: { applicationId: string; prospectId: string }, now = this.now()): void {
    const owner = this.deps.ownerUserId;
    if (owner && this.ownerRefused && this.now() - this.lastProbe > 10 * 60_000) void this.probe().catch(() => undefined);
    if (!owner || this.ownerRefused) {
      if (!this.warnedOff) {
        this.warnedOff = true;
        this.log(`mhp application leads: applications are saved but wait for the owner's next visit to HQ › Applications, because ${owner ? 'the configured MHP lead owner cannot manage the workspace' : 'no MHP lead owner is configured'}.`);
      }
      return;
    }
    const candidate = applicationCandidateFromForm(application, saved, now);
    if (this.eligible(candidate) !== 'yes') return;
    const delays = this.deps.retryDelaysMs ?? [60_000, 300_000];
    const schedule = this.deps.schedule ?? ((run, delay) => { setTimeout(run, delay).unref(); });
    const attempt = (index: number): void => {
      void this.project(owner, candidate).then(result => {
        if (result.outcome === 'skipped' && result.reason !== 'test_address') {
          this.log(`mhp application leads: an application was saved but not copied into Leads (${result.reason}); it is listed for the owner on HQ › Applications.`);
        }
      }, error => {
        this.noteFailure(error);
        const code = (error as { code?: unknown })?.code;
        const next = delays[index];
        this.log(`mhp application leads: an application was saved but its lead was not created in Leads${typeof code === 'string' ? ` (${code.slice(0, 40)})` : ''}; ${next !== undefined ? `retrying in ${Math.round(next / 1000)} s` : 'it will be brought in at the owner\'s next visit to HQ › Applications'}.`);
        if (next !== undefined && !this.ownerRefused) schedule(() => attempt(index + 1), next);
      });
    };
    attempt(0);
  }

  private async actorFor(identity: PortalSessionIdentity): Promise<string | null> {
    if (this.deps.ownerUserId && !this.ownerRefused) return this.deps.ownerUserId;
    try {
      const owner = (await this.deps.workspaceOwner?.(identity)) ?? null;
      return owner !== null && SIGNUP_LEAD_UUID.test(owner) ? owner : null;
    } catch { return null; }
  }

  /** Whether each listed application is in Leads yet. Read through the CRM runner as `actor`. Never throws. */
  async statuses(identity: PortalSessionIdentity, applications: readonly MhpApplicationRecord[]): Promise<MhpApplicationLeadStatuses> {
    const since = this.deps.since;
    const empty: MhpApplicationLeadStatuses = { available: false, byApplication: new Map(), inLeads: 0, waiting: 0, since };
    const candidates = applications.filter(a => SIGNUP_LEAD_UUID.test(a.id)).map(applicationCandidateFromRecord);
    if (!candidates.length) return { ...empty, available: true };
    const actor = await this.actorFor(identity);
    if (!actor) return empty;
    try {
      const { recorded, emails } = await this.deps.transactions.run(this.context(actor), async tx => ({
        recorded: new Map((await tx.query<{ applicationId: string; contactId: string | null; opportunityId: string | null; stage: string | null }>(`/* mhp.application-lead-status */
          SELECT DISTINCT ON (a.metadata->>'applicationId') a.metadata->>'applicationId' AS "applicationId", a.contact_id AS "contactId",
            a.opportunity_id AS "opportunityId", s.name AS stage
          FROM app.activities a LEFT JOIN app.opportunities o ON o.workspace_id=a.workspace_id AND o.id=a.opportunity_id
          LEFT JOIN app.pipeline_stages s ON s.workspace_id=o.workspace_id AND s.id=o.stage_id
          WHERE a.workspace_id=app_private.current_workspace_id() AND a.activity_type=$1 AND a.metadata->>'applicationId'=ANY($2::text[])
          ORDER BY a.metadata->>'applicationId', a.occurred_at, a.id`, [MHP_APPLICATION_ACTIVITY, candidates.map(c => c.applicationId)])).rows
          .map(r => [r.applicationId, r] as const)),
        emails: (await tx.query<{ email: string; dedupeState: string; deleted: boolean; lifecycle: string }>(`/* mhp.application-lead-status-emails */
          SELECT lower(cp.normalized_value) AS email, cp.dedupe_state AS "dedupeState", c.deleted_at IS NOT NULL AS deleted, c.lifecycle_status AS lifecycle
          FROM app.contact_points cp JOIN app.contacts c ON c.workspace_id=cp.workspace_id AND c.id=cp.contact_id
          WHERE cp.workspace_id=app_private.current_workspace_id() AND cp.kind='email' AND cp.deleted_at IS NULL
            AND lower(cp.normalized_value)=ANY($1::text[])`, [candidates.map(c => c.email)])).rows,
      }));
      const byEmail = new Map<string, typeof emails>();
      for (const row of emails) byEmail.set(row.email, [...(byEmail.get(row.email) ?? []), row]);
      const byApplication = new Map<string, MhpApplicationLeadStatus>();
      let inLeads = 0, waiting = 0;
      for (const candidate of candidates) {
        const found = recorded.get(candidate.applicationId);
        const eligible = this.eligible(candidate);
        let status: MhpApplicationLeadStatus;
        if (found) status = { state: 'in_leads', contactId: found.contactId, opportunityId: found.opportunityId, stage: found.stage };
        else if (eligible === 'held_back') status = { state: 'held_back' };
        else if (eligible === 'before_start') status = { state: 'before_start' };
        else if (candidate.email.endsWith('.invalid')) status = { state: 'needs_you', reason: 'test_address' };
        else {
          const rows = byEmail.get(candidate.email) ?? [];
          const row = rows[0];
          status = rows.length > 1 ? { state: 'needs_you', reason: 'several_contacts' }
            : row?.deleted ? { state: 'needs_you', reason: 'deleted_contact' }
              : row && row.dedupeState !== 'normal' ? { state: 'needs_you', reason: 'shared_contact' }
                : row?.lifecycle === 'archived' ? { state: 'needs_you', reason: 'archived_contact' } : { state: 'not_yet' };
        }
        if (status.state === 'in_leads') inLeads += 1;
        if (status.state === 'not_yet') waiting += 1;
        byApplication.set(candidate.applicationId, status);
      }
      return { available: true, byApplication, inLeads, waiting, since };
    } catch (error) {
      this.noteFailure(error);
      this.log('mhp application leads: whether applications are in Leads could not be read; the page says so and nothing was changed.');
      return empty;
    }
  }

  /**
   * The recovery path, at the owner's visit to HQ › Applications: every saved application received since the start that
   * is not in Leads yet is brought in now (bounded per visit). Never throws.
   */
  async catchUp(identity: PortalSessionIdentity, applications: readonly MhpApplicationRecord[], options: { limit?: number; budgetMs?: number } = {}): Promise<{ processed: number; failed: number }> {
    if (this.catchingUp) await this.catchingUp.catch(() => undefined);
    const run = (async () => {
      const statuses = await this.statuses(identity, applications);
      if (!statuses.available) return { processed: 0, failed: 0 };
      // Oldest first, so the earliest applicant is never starved by newer ones.
      const due = applications.filter(a => statuses.byApplication.get(a.id)?.state === 'not_yet')
        .sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt) || (a.id < b.id ? -1 : 1))
        .slice(0, options.limit ?? SIGNUP_LEAD_BATCH_SIZE);
      if (!due.length) return { processed: 0, failed: 0 };
      const actor = await this.actorFor(identity);
      if (!actor) {
        this.log('mhp application leads: the MHP marketing workspace has no lead owner to assign applications to; they were not copied into Leads.');
        return { processed: 0, failed: due.length };
      }
      const deadline = this.now() + (options.budgetMs ?? 3_000);
      let processed = 0, failed = 0;
      for (const application of due) {
        if (this.now() > deadline) break;
        try { await this.project(actor, applicationCandidateFromRecord(application)); processed += 1; }
        catch (error) { this.noteFailure(error); failed += 1; }
      }
      if (failed > 0) this.log(`mhp application leads: ${failed} application(s) could not be copied into Leads on the owner's visit; they are retried at the next visit.`);
      return { processed, failed };
    })();
    this.catchingUp = run;
    try { return await run; }
    catch {
      this.log('mhp application leads: the catch-up on the owner\'s visit could not run; nothing was changed.');
      return { processed: 0, failed: 0 };
    } finally { if (this.catchingUp === run) this.catchingUp = null; }
  }
}
