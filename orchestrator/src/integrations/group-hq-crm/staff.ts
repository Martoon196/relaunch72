/**
 * Named staff in the Growth HQ CRM (0160).
 *
 * Every action here runs under the signed-in person's own RL72 user id, resolved on the server from the signed Group HQ
 * assertion by app_private.ghq_staff_actor and re-checked inside every transaction (can_write_workspace). The existing
 * CRM row-level security then attributes and limits the work exactly as for a portal user: a revoked membership is
 * refused at once, while the activities it wrote keep their actor_user_id.
 *
 * Three people are kept apart on purpose:
 *  - the actor: who did it (activities.actor_user_id, and ghq_crm_messages.queued_by_user_id for a send);
 *  - the owner: who the lead is assigned to now (contacts.owner_user_id);
 *  - the sender: the business address the customer sees (ghq_crm_messages.sender_id).
 */
import { createHash, randomUUID } from 'node:crypto';
import type { Pool } from 'pg';
import { withTransaction } from '../../db/transaction.js';
import { requestDatabaseContext, workerDatabaseContext, type DatabaseRequestContext } from '../../db/rls.js';
import { CrmCommandService } from '../../crm-pg/commands.js';
import { CrmPgRepository } from '../../crm-pg/repository.js';
import { CrmCommandError, CrmEntityNotFoundError, IdempotencyKeyReusedError, InvalidCrmStateError, OptimisticConflictError,
  CommandInProgressError } from '../../crm-pg/errors.js';
import type { CrmTransactionRunner, SqlExecutor } from '../../crm-pg/types.js';

export class StaffCrmError extends Error {
  constructor(readonly status: number, readonly code: string) { super(code); }
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu;
const KEY = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/u;
const record = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);
const sha = (value: unknown): Buffer => createHash('sha256').update(JSON.stringify(value)).digest();
function text(value: unknown, max: number, label = 'invalid_request'): string {
  if (typeof value !== 'string' || !value.trim() || value.length > max || value.includes('\0')) throw new StaffCrmError(400, label);
  return value.trim();
}
function optionalText(value: unknown, max: number): string | null {
  if (value == null || value === '') return null;
  return text(value, max);
}
function uuid(value: unknown): string {
  const parsed = text(value, 36).toLowerCase();
  if (!UUID.test(parsed)) throw new StaffCrmError(400, 'invalid_request');
  return parsed;
}
function optionalUuid(value: unknown): string | null {
  return value == null || value === '' ? null : uuid(value);
}
function commandKey(value: unknown): string {
  const key = text(value, 128);
  if (!KEY.test(key)) throw new StaffCrmError(400, 'invalid_request');
  return key;
}
function timestamp(value: unknown): string {
  const raw = text(value, 40);
  if (!/^\d{4}-\d\d-\d\dT\d\d:\d\d(:\d\d(\.\d{1,6})?)?(Z|[+-]\d\d:\d\d)$/u.test(raw)) throw new StaffCrmError(400, 'invalid_request');
  const at = new Date(raw);
  if (!Number.isFinite(at.getTime())) throw new StaffCrmError(400, 'invalid_request');
  return at.toISOString();
}
const iso = (value: unknown): string | null => value instanceof Date ? value.toISOString() : typeof value === 'string' ? value : null;

/** Who is acting, as resolved from the canonical membership (or, for the founder's configured alias, the brand owner). */
export interface StaffActor {
  userId: string; name: string; role: string; canManage: boolean;
  /** 'membership': the person's own app.users row; 'owner_alias': a configured founder login mapped to the brand owner. */
  via: 'membership' | 'owner_alias';
}
export interface StaffScope { brand: string; workspaceId: string }

/** Resolve a signed Group HQ e-mail to the canonical active RL72 user for one workspace. Null when there is none. */
export async function resolveStaffActor(pool: Pick<Pool, 'connect'>, email: string, workspaceId: string, requestId: string)
    : Promise<StaffActor | null | 'unavailable'> {
  try {
    return await withTransaction(pool, workerDatabaseContext({ workspaceId, requestId }), async tx => {
      const { rows } = await tx.query<{ user_id: string; display_name: string; role: string; can_write: boolean; can_manage: boolean }>(
        '/* group-hq.staff.actor */ SELECT * FROM app_private.ghq_staff_actor($1,$2::uuid)', [email, workspaceId]);
      const row = rows.length === 1 ? rows[0]! : null;
      return row && row.can_write ? { userId: row.user_id, name: row.display_name, role: row.role, canManage: row.can_manage,
        via: 'membership' as const } : null;
    }, { readOnly: true });
  } catch (error) {
    // 0160 not applied yet: the staff rail is unavailable and the existing owner path is unchanged.
    if ((error as { code?: string }).code === '42883') return 'unavailable';
    throw error;
  }
}

/** Revalidate the actor's write access (owner, admin, marketer or sales) inside every staff transaction. */
export function createStaffCrmRunner(pool: Pick<Pool, 'connect'>): CrmTransactionRunner {
  return { async run<T>(context: DatabaseRequestContext, operation: (tx: SqlExecutor) => Promise<T>) {
    return withTransaction(pool, context, async tx => {
      const allowed = await tx.query<{ allowed: boolean }>('SELECT app_private.can_write_workspace($1::uuid,$2::uuid) AS allowed',
        [context.userId, context.workspaceId]);
      if (allowed.rows.length !== 1 || allowed.rows[0]!.allowed !== true) throw new StaffCrmError(403, 'forbidden_scope');
      return operation({ async query<R extends Record<string, unknown>>(sql: string, values?: readonly unknown[]) {
        const result = await tx.query<R>(sql, values ? [...values] : undefined);
        return { rows: result.rows, rowCount: result.rowCount };
      } });
    });
  } };
}

/** One just-queued staff message, as handed to a transport. */
export interface StaffOutbound {
  messageId: string; brand: string; channel: string; from: string; fromLabel: string; to: string; subject: string | null; body: string;
  /** The brand workspace, the sender's transport kind, and who queued it (the transport acts as that person). */
  workspaceId: string; transport: string; actorUserId: string; requestId: string;
}
/**
 * ok / not ok: the test transport's answer, settled by ghq_message_settle_test. settled: a live transport (0161) that
 * claims, sends and settles the message itself and reports the state it left it in.
 */
export type StaffDeliveryOutcome = { ok: true; ref: string } | { ok: false; error: string }
  | { settled: true; status: string; code: string | null };
/** A transport for staff messages: the test transport (0160), or a brand's own email connection (0161, staff-email.ts). */
export interface StaffMessageTransport {
  /** The sender transport kinds this serves; absent means ['test']. */
  readonly transports?: readonly string[];
  deliver(message: StaffOutbound): Promise<StaffDeliveryOutcome>;
}
/** Records what would have been sent, in memory. Reaches nobody. */
export class RecordingTestTransport implements StaffMessageTransport {
  readonly delivered: StaffOutbound[] = [];
  failNext = false;
  async deliver(message: Parameters<StaffMessageTransport['deliver']>[0]) {
    if (this.failNext) { this.failNext = false; return { ok: false as const, error: 'Test transport refused this message.' }; }
    this.delivered.push(message);
    if (this.delivered.length > 200) this.delivered.splice(0, this.delivered.length - 200);
    return { ok: true as const, ref: `test:${message.messageId}` };
  }
}

export const STAFF_ACTIONS = new Set(['staffWhoAmI', 'staffQueue', 'staffLead', 'staffNote', 'staffCall', 'staffAssign',
  'staffMoveStage', 'staffAppointment', 'staffUpdateContact', 'staffSend', 'staffActivity', 'staffCreateTask', 'staffCompleteTask',
  'staffTeam', 'staffGrant', 'staffRevoke', 'staffSenders', 'senderSave', 'senderSetStatus', 'senderBind', 'staffEmailStatus',
  'staffEmailReviews', 'staffEmailReviewClose', 'staffEmailInbound']);
const MANAGER_ACTIONS = new Set(['staffTeam', 'staffGrant', 'staffRevoke', 'senderSave', 'senderSetStatus', 'senderBind', 'staffEmailStatus',
  'staffEmailReviews', 'staffEmailReviewClose', 'staffEmailInbound']);
/** The only outcome an owner can record for a review: nothing on this path can say an unconfirmed email was delivered. */
const REVIEW_OUTCOMES = new Set(['unconfirmed']);
const SENDER_TRANSPORTS = new Set(['test', 'postmark_connection']);
export const isStaffAction = (action: unknown): action is string => typeof action === 'string' && STAFF_ACTIONS.has(action);

const CALL_OUTCOMES = new Set(['connected', 'no_answer', 'voicemail', 'callback_requested', 'wrong_number', 'not_interested']);
const REPORT_TYPES = ['crm.message.queued', 'crm.call.logged', 'crm.appointment.booked', 'crm.opportunity.stage_changed',
  'crm.note.added', 'crm.contact.assigned', 'crm.contact.updated', 'crm.task.created', 'crm.task.completed'];
/** The activities that make a task: whoever wrote the first of these for a task created it. */
const TASK_ORIGINS = ['crm.task.created', 'crm.appointment.booked', 'crm.lead.created'];

interface Member { user_id: string; display_name: string; email: string | null; role: string; status: string; revoked_at: Date | null }

/** Map a database refusal raised by the 0160 functions ("ghq:<code>") or a CRM command error to a bridge answer. */
function refusal(error: unknown): never {
  if (error instanceof StaffCrmError) throw error;
  const message = error instanceof Error ? error.message : '';
  const code = /^ghq:([a-z_]{1,40})$/u.exec(message)?.[1];
  if (code) {
    const status = code === 'forbidden' ? 403 : code === 'not_found' ? 404 : code.startsWith('invalid') ? 400 : 409;
    throw new StaffCrmError(status, code === 'forbidden' ? 'forbidden_scope' : code);
  }
  if (error instanceof CrmEntityNotFoundError) throw new StaffCrmError(404, 'not_found');
  if (error instanceof OptimisticConflictError) throw new StaffCrmError(409, 'stale_record');
  if (error instanceof IdempotencyKeyReusedError) throw new StaffCrmError(409, 'request_conflict');
  if (error instanceof CommandInProgressError) throw new StaffCrmError(409, 'request_in_progress');
  if (error instanceof InvalidCrmStateError) throw new StaffCrmError(409, 'invalid_state');
  if (error instanceof CrmCommandError) throw new StaffCrmError(400, 'invalid_request');
  const pg = (error as { code?: string }).code;
  if (pg === '42501') throw new StaffCrmError(403, 'forbidden_scope');
  // A 0161 function while 0161 is pending: staff email is not available yet; everything from 0160 still works.
  if (pg === '42883') throw new StaffCrmError(503, 'staff_email_unavailable');
  if (pg === '23505') throw new StaffCrmError(409, 'already_in_use');
  throw error;
}

export class GroupHqStaffCrm {
  private readonly commands: CrmCommandService;
  private readonly transports: readonly StaffMessageTransport[];
  constructor(private readonly runner: CrmTransactionRunner, transport?: StaffMessageTransport | readonly StaffMessageTransport[]) {
    this.commands = new CrmCommandService({ transactionRunner: runner });
    this.transports = transport ? Array.isArray(transport) ? [...transport] : [transport as StaffMessageTransport] : [];
  }
  private transportFor(kind: string): StaffMessageTransport | undefined {
    return this.transports.find(t => (t.transports ?? ['test']).includes(kind));
  }

  async execute(action: string, input: Record<string, unknown>, scope: StaffScope, actor: StaffActor, requestId: string): Promise<unknown> {
    if (!STAFF_ACTIONS.has(action)) throw new StaffCrmError(400, 'invalid_action');
    if (MANAGER_ACTIONS.has(action) && !actor.canManage) throw new StaffCrmError(403, 'owner_only');
    const context = requestDatabaseContext({ workspaceId: scope.workspaceId, userId: actor.userId, requestId });
    const base = { brand: scope.brand, workspaceId: scope.workspaceId };
    try {
      switch (action) {
        case 'staffWhoAmI': return await this.run(context, async () => ({ ...base, actor: this.actorView(actor) }));
        case 'staffQueue': return { ...base, ...(await this.queue(context, input, actor)) };
        case 'staffLead': return { ...base, actor: this.actorView(actor), ...(await this.lead(context, uuid(input.contactId), actor)) };
        case 'staffNote': return { ...base, ...(await this.note(context, input, actor)) };
        case 'staffCall': return { ...base, ...(await this.call(context, input, actor)) };
        case 'staffAssign': return { ...base, ...(await this.assign(context, input, actor)) };
        case 'staffMoveStage': return { ...base, ...(await this.moveStage(context, input)) };
        case 'staffAppointment': return { ...base, ...(await this.appointment(context, input, actor)) };
        case 'staffCreateTask': return { ...base, ...(await this.createTask(context, input, actor)) };
        case 'staffCompleteTask': return { ...base, ...(await this.completeTask(context, input)) };
        case 'staffUpdateContact': return { ...base, ...(await this.updateContact(context, input, actor)) };
        case 'staffSend': return { ...base, ...(await this.send(context, scope, input, actor)) };
        case 'staffActivity': return { ...base, ...(await this.activity(context, input, actor)) };
        case 'staffTeam': return { ...base, members: (await this.run(context, tx => this.members(tx))).map(memberView) };
        case 'staffSenders': return { ...base, senders: await this.run(context, tx => this.senders(tx, actor.canManage)) };
        case 'staffGrant': case 'staffRevoke': {
          const email = text(input.email, 320).toLowerCase();
          const name = action === 'staffGrant' ? optionalText(input.displayName, 200) : null;
          return await this.run(context, async tx => {
            const { rows } = await tx.query<{ user_id: string; status: string; changed: boolean }>(
              'SELECT * FROM app_private.ghq_staff_set_access($1,$2,$3)', [email, name, action === 'staffGrant']);
            return { ...base, userId: rows[0]!.user_id, status: rows[0]!.status, changed: rows[0]!.changed };
          });
        }
        case 'senderSave': return await this.run(context, async tx => {
          const { rows } = await tx.query<{ id: string }>('SELECT app_private.ghq_sender_save($1,$2,$3) AS id',
            [text(input.channel, 20), text(input.label, 120), text(input.address, 320)]);
          return { ...base, senderId: rows[0]!.id };
        });
        case 'senderBind': {
          const senderId = uuid(input.senderId), transport = text(input.transport, 40);
          if (!SENDER_TRANSPORTS.has(transport)) throw new StaffCrmError(400, 'invalid_request');
          return await this.run(context, async tx => {
            const { rows } = await tx.query<{ transport: string }>('SELECT app_private.ghq_sender_bind($1::uuid,$2) AS transport', [senderId, transport]);
            return { ...base, senderId, transport: rows[0]!.transport };
          });
        }
        case 'staffEmailStatus': {
          const senders = await this.run(context, tx => this.senders(tx, true));
          const email = this.transportFor('postmark_connection') as (StaffMessageTransport & { readiness?: (ws: string, s: typeof senders) => Promise<unknown> }) | undefined;
          return { ...base, ...(email?.readiness ? await email.readiness(scope.workspaceId, senders) as Record<string, unknown>
            : { mode: 'off', brandEnabled: false, connection: null, senders: senders.filter(s => s.channel === 'email')
              .map(s => ({ id: s.id, label: s.label, address: s.address, transport: s.transport, status: s.status, onConnectionDomain: false })) }) };
        }
        case 'staffEmailReviews': return { ...base, ...(await this.emailReviews(context)) };
        case 'staffEmailInbound': return { ...base, ...(await this.emailInbound(context, input)) };
        case 'staffEmailReviewClose': return { ...base, ...(await this.closeEmailReview(context, input, actor)) };
        case 'senderSetStatus': return await this.run(context, async tx => {
          await tx.query('SELECT app_private.ghq_sender_set_status($1::uuid,$2)', [uuid(input.senderId), text(input.status, 20)]);
          return { ...base, senderId: uuid(input.senderId), status: input.status };
        });
      }
      throw new StaffCrmError(400, 'invalid_action');
    } catch (error) { return refusal(error); }
  }

  private run<T>(context: DatabaseRequestContext, operation: (tx: SqlExecutor) => Promise<T>): Promise<T> {
    return this.runner.run(context, operation);
  }
  private actorView(actor: StaffActor) {
    return { userId: actor.userId, name: actor.name, role: actor.role, canManage: actor.canManage, via: actor.via };
  }
  private async members(tx: SqlExecutor): Promise<Member[]> {
    return (await tx.query<Member & Record<string, unknown>>('SELECT * FROM app_private.ghq_staff_members()')).rows;
  }
  private async senders(tx: SqlExecutor, all: boolean) {
    const { rows } = await tx.query<{ id: string; channel: string; label: string; address: string; transport: string; status: string }>(
      'SELECT id,channel,label,address,transport,status FROM app_private.ghq_senders()');
    return rows.filter(row => all || row.status === 'active');
  }
  /** Idempotent command wrapper on the CRM's own receipts table, keyed by the Growth HQ form's key. */
  private async once<T extends Record<string, unknown>>(tx: SqlExecutor, context: DatabaseRequestContext, name: string, key: string,
      payload: unknown, apply: () => Promise<T>): Promise<T & { disposition: 'applied' | 'replayed' }> {
    const repository = new CrmPgRepository(tx);
    const payloadHash = sha([name, context.userId, payload]);
    const claim = await repository.claimCommand({ id: randomUUID(), commandName: name, commandKey: key, requestId: context.requestId,
      actorUserId: context.userId!, payloadHash, createdAt: new Date().toISOString() });
    if (!Buffer.from(claim.payloadHash).equals(payloadHash)) throw new StaffCrmError(409, 'request_conflict');
    if (!claim.inserted) {
      if (claim.status !== 'succeeded' || !record(claim.result)) throw new StaffCrmError(409, 'request_in_progress');
      return { ...(claim.result as T), disposition: 'replayed' };
    }
    const result = await apply();
    await repository.completeCommand({ receiptId: claim.id, payloadHash, result, completedAt: new Date().toISOString() });
    return { ...result, disposition: 'applied' };
  }
  private async contact(tx: SqlExecutor, contactId: string, lock = false) {
    const { rows } = await tx.query<{ id: string; display_name: string; owner_user_id: string | null; row_version: string }>(
      `SELECT id,display_name,owner_user_id,row_version FROM app.contacts WHERE id=$1::uuid
        AND workspace_id=app_private.current_workspace_id() AND deleted_at IS NULL${lock ? ' FOR UPDATE' : ''}`, [contactId]);
    if (rows.length !== 1) throw new StaffCrmError(404, 'contact_not_found');
    return rows[0]!;
  }
  private async activityRow(tx: SqlExecutor, context: DatabaseRequestContext, row: { contactId: string; opportunityId?: string | null;
      taskId?: string | null; type: string; channel: string; subject: string; body: string | null; metadata: Record<string, unknown> }) {
    const id = randomUUID();
    await tx.query(`/* group-hq.staff.activity */ INSERT INTO app.activities
      (id,workspace_id,contact_id,opportunity_id,task_id,activity_type,channel,actor_kind,actor_user_id,subject,body,metadata,request_id,correlation_id)
      VALUES($1::uuid,app_private.current_workspace_id(),$2::uuid,$3::uuid,$4::uuid,$5,$6,'user',$7::uuid,$8,$9,$10::jsonb,$11,$1)`,
    [id, row.contactId, row.opportunityId ?? null, row.taskId ?? null, row.type, row.channel, context.userId, row.subject.slice(0, 500),
      row.body, JSON.stringify({ source: 'growth_hq_staff', ...row.metadata }), context.requestId]);
    return id;
  }

  private async queue(context: DatabaseRequestContext, input: Record<string, unknown>, actor: StaffActor) {
    const view = input.view == null ? 'all' : text(input.view, 20);
    if (!['all', 'mine', 'unassigned'].includes(view)) throw new StaffCrmError(400, 'invalid_request');
    const limit = input.limit == null ? 100 : Number(input.limit);
    if (!Number.isInteger(limit) || limit < 1 || limit > 200) throw new StaffCrmError(400, 'invalid_request');
    const offset = input.offset == null ? 0 : Number(input.offset);
    if (!Number.isInteger(offset) || offset < 0 || offset > 100000) throw new StaffCrmError(400, 'invalid_request');
    return this.run(context, async tx => {
      const members = new Map((await this.members(tx)).map(m => [m.user_id, m]));
      const { rows } = await tx.query<Record<string, unknown>>(`/* group-hq.staff.queue */
        SELECT c.id, c.display_name AS name, c.source, c.lifecycle_status AS lifecycle, c.owner_user_id, c.updated_at,
          o.id AS opportunity_id, o.status AS opportunity_status, o.stage_name, o.value_minor,
          nt.due_at AS next_task_at, nt.title AS next_task_title, nt.assignee_user_id AS next_task_assignee, nt.id AS next_task_id,
          (SELECT max(a.occurred_at) FROM app.activities a WHERE a.workspace_id=c.workspace_id AND a.contact_id=c.id) AS last_activity_at
        FROM app.contacts c
        LEFT JOIN LATERAL (SELECT op.id, op.status, s.name AS stage_name, op.value_minor FROM app.opportunities op
          JOIN app.pipeline_stages s ON s.workspace_id=op.workspace_id AND s.id=op.stage_id
          WHERE op.workspace_id=c.workspace_id AND op.contact_id=c.id ORDER BY (op.status='open') DESC, op.updated_at DESC, op.id DESC LIMIT 1) o ON true
        LEFT JOIN LATERAL (SELECT t.id, t.due_at, t.title, t.assignee_user_id FROM app.tasks t
          WHERE t.workspace_id=c.workspace_id AND t.contact_id=c.id AND t.status='open' ORDER BY t.due_at NULLS LAST, t.created_at, t.id LIMIT 1) nt ON true
        WHERE c.workspace_id=app_private.current_workspace_id() AND c.deleted_at IS NULL AND c.lifecycle_status<>'archived'
          AND ($1='all' OR ($1='mine' AND c.owner_user_id=$2::uuid) OR ($1='unassigned' AND c.owner_user_id IS NULL))
        ORDER BY c.updated_at DESC, c.id DESC LIMIT $3 OFFSET $4`, [view, actor.userId, limit + 1, offset]);
      return { view, nextOffset: rows.length > limit ? offset + limit : null,
        leads: rows.slice(0, limit).map(row => ({ id: row.id, name: row.name, source: row.source, lifecycle: row.lifecycle,
          owner: person(members, row.owner_user_id as string | null), updatedAt: iso(row.updated_at),
          nextTaskAt: iso(row.next_task_at), lastActivityAt: iso(row.last_activity_at),
          nextTask: row.next_task_id ? { id: row.next_task_id, title: row.next_task_title, dueAt: iso(row.next_task_at),
            assignee: person(members, row.next_task_assignee as string | null) } : null,
          opportunity: row.opportunity_id ? { id: row.opportunity_id, status: row.opportunity_status, stage: row.stage_name,
            valueMinor: Number(row.value_minor ?? 0) } : null })) };
    });
  }

  private async lead(context: DatabaseRequestContext, contactId: string, actor: StaffActor) {
    return this.run(context, async tx => {
      const contact = await tx.query<Record<string, unknown>>(`SELECT id,display_name,company_name,lifecycle_status,source,owner_user_id,
          row_version,created_at,updated_at FROM app.contacts WHERE id=$1::uuid AND workspace_id=app_private.current_workspace_id()
          AND deleted_at IS NULL`, [contactId]);
      if (contact.rows.length !== 1) throw new StaffCrmError(404, 'contact_not_found');
      const c = contact.rows[0]!;
      const members = await this.members(tx);
      const byId = new Map(members.map(m => [m.user_id, m]));
      const points = (await tx.query<Record<string, unknown>>(`SELECT p.id,p.kind,p.label,p.value,p.consent_status,p.is_primary,
          app_private.ghq_point_blocked(p.id,'email') AS email_block, app_private.ghq_point_blocked(p.id,'sms') AS sms_block,
          app_private.ghq_point_blocked(p.id,'whatsapp') AS whatsapp_block
        FROM app.contact_points p WHERE p.workspace_id=app_private.current_workspace_id() AND p.contact_id=$1::uuid AND p.deleted_at IS NULL
        ORDER BY p.is_primary DESC,p.kind,p.created_at,p.id`, [contactId])).rows.map(p => ({ id: p.id, kind: p.kind, label: p.label,
          value: p.value, consent: p.consent_status, isPrimary: p.is_primary,
          blocked: { email: p.email_block, sms: p.sms_block, whatsapp: p.whatsapp_block } }));
      const opportunities = (await tx.query<Record<string, unknown>>(`SELECT o.id,o.name,o.status,o.pipeline_id,o.stage_id,s.name AS stage,
          o.row_version,o.value_minor,o.currency,o.owner_user_id,o.updated_at FROM app.opportunities o
          JOIN app.pipeline_stages s ON s.workspace_id=o.workspace_id AND s.id=o.stage_id
          WHERE o.workspace_id=app_private.current_workspace_id() AND o.contact_id=$1::uuid ORDER BY (o.status='open') DESC,o.updated_at DESC`,
        [contactId])).rows;
      const pipelines = [...new Set(opportunities.map(o => o.pipeline_id as string))];
      const stages = pipelines.length ? (await tx.query<Record<string, unknown>>(`SELECT id,pipeline_id,name,position,stage_type
          FROM app.pipeline_stages WHERE workspace_id=app_private.current_workspace_id() AND pipeline_id=ANY($1::uuid[])
          ORDER BY pipeline_id,position`, [pipelines])).rows : [];
      // Every task of this contact that the timeline or the open list names, with who created it (its first origin
      // activity) and, once done, who completed it. Open tasks are listed soonest first; the first is the next task.
      const allTasks = (await tx.query<Record<string, unknown>>(`SELECT t.id,t.title,t.description,t.due_at,t.assignee_user_id,t.status,
          t.row_version,t.completed_at,t.completed_by_user_id,t.created_at,
          (SELECT a.actor_user_id FROM app.activities a WHERE a.workspace_id=t.workspace_id AND a.task_id=t.id AND a.actor_kind='user'
            AND a.activity_type=ANY($2::text[]) ORDER BY a.occurred_at,a.id LIMIT 1) AS created_by
        FROM app.tasks t WHERE t.workspace_id=app_private.current_workspace_id() AND t.contact_id=$1::uuid
        ORDER BY (t.status='open') DESC, t.due_at NULLS LAST, t.created_at, t.id LIMIT 200`, [contactId, TASK_ORIGINS])).rows;
      const taskView = (t: Record<string, unknown>) => ({ id: t.id, title: t.title, description: t.description, dueAt: iso(t.due_at),
        status: t.status, rowVersion: Number(t.row_version), assignee: person(byId, t.assignee_user_id as string | null),
        createdBy: person(byId, t.created_by as string | null), createdAt: iso(t.created_at),
        completedBy: person(byId, t.completed_by_user_id as string | null), completedAt: iso(t.completed_at) });
      const taskById = new Map(allTasks.map(t => [t.id as string, taskView(t)]));
      const tasks = allTasks.filter(t => t.status === 'open').slice(0, 50);
      const activities = (await tx.query<Record<string, unknown>>(`SELECT id,activity_type,channel,actor_kind,actor_user_id,subject,body,
          metadata,occurred_at,task_id FROM app.activities WHERE workspace_id=app_private.current_workspace_id() AND contact_id=$1::uuid
          ORDER BY occurred_at DESC,id DESC LIMIT 100`, [contactId])).rows;
      const messages = (await tx.query<Record<string, unknown>>('SELECT * FROM app_private.ghq_messages($1::uuid)', [contactId])).rows;
      const messageByActivity = new Map(messages.map(m => [m.activity_id as string, m]));
      // 0161 delivery detail and history, when 0161 is applied (the 0160 view is unchanged without it).
      const has161 = (await tx.query<{ ok: boolean }>("SELECT to_regprocedure('app_private.ghq_message_deliveries(uuid)') IS NOT NULL AS ok")).rows[0]?.ok;
      const deliveries = new Map(has161 ? (await tx.query<Record<string, unknown>>('SELECT * FROM app_private.ghq_message_deliveries($1::uuid)',
        [contactId])).rows.map(d => [d.message_id as string, d]) : []);
      // 0163: the owner's closed reviews of this contact's held emails (none, and nothing else changes, without 0163).
      const has163 = (await tx.query<{ ok: boolean }>("SELECT to_regprocedure('app_private.ghq_message_reviews(uuid)') IS NOT NULL AS ok")).rows[0]?.ok;
      const reviews = new Map(has163 ? (await tx.query<Record<string, unknown>>('SELECT * FROM app_private.ghq_message_reviews($1::uuid)',
        [contactId])).rows.map(r => [r.message_id as string, reviewView(r, byId)]) : []);
      const messageById = new Map(messages.map(m => [m.id as string, m]));
      const deliveryOf = (message: Record<string, unknown>) => ({ ...deliveryView(message, deliveries.get(message.id as string)),
        review: reviews.get(message.id as string) ?? null });
      return {
        contact: { id: c.id, name: c.display_name, company: c.company_name, lifecycle: c.lifecycle_status, source: c.source,
          owner: person(byId, c.owner_user_id as string | null), rowVersion: Number(c.row_version), createdAt: iso(c.created_at) },
        points,
        opportunities: opportunities.map(o => ({ id: o.id, name: o.name, status: o.status, pipelineId: o.pipeline_id, stageId: o.stage_id,
          stage: o.stage, rowVersion: Number(o.row_version), valueMinor: Number(o.value_minor ?? 0), currency: o.currency,
          owner: person(byId, o.owner_user_id as string | null) })),
        stages: stages.map(s => ({ id: s.id, pipelineId: s.pipeline_id, name: s.name, position: s.position, type: s.stage_type })),
        tasks: tasks.map(t => taskView(t)),
        nextTask: tasks.length ? taskView(tasks[0]!) : null,
        timeline: activities.map(a => {
          const meta = record(a.metadata) ? a.metadata : {};
          // A closed review is about an earlier message: it carries that message's sender and its delivery as it stands now.
          const message = messageByActivity.get(a.id as string)
            ?? (a.activity_type === 'crm.message.review_closed' && typeof meta.messageId === 'string' ? messageById.get(meta.messageId) : undefined);
          return { id: a.id, type: a.activity_type, channel: a.channel, at: iso(a.occurred_at), subject: a.subject, body: a.body,
            actor: a.actor_kind === 'user' ? person(byId, a.actor_user_id as string, meta.actorName) : { kind: a.actor_kind,
              name: a.actor_kind === 'webhook' ? 'Customer (inbound)' : a.actor_kind === 'worker' ? 'Automation' : 'System' },
            sender: message ? { id: message.sender_id, label: message.sender_label, address: message.sender_address,
              transport: message.sender_transport } : null,
            delivery: message ? deliveryOf(message) : null,
            owner: a.activity_type === 'crm.contact.assigned' ? { from: person(byId, meta.fromOwnerUserId as string | null),
              to: person(byId, meta.toOwnerUserId as string | null) } : null,
            task: a.task_id ? taskById.get(a.task_id as string) ?? null : null,
            // A customer's email reply (0164) names the staff email it answers.
            replyTo: a.activity_type === 'crm.message.received' && typeof meta.inReplyToMessageId === 'string'
              ? replyToView(messageById.get(meta.inReplyToMessageId), meta.inReplyToMessageId, byId) : null,
            details: pickDetails(meta) };
        }),
        messages: messages.map(m => ({ id: m.id, direction: m.direction, channel: m.channel, status: m.status, body: m.body,
          subject: m.subject, sender: { id: m.sender_id, label: m.sender_label, address: m.sender_address },
          pointId: m.contact_point_id, queuedBy: m.queued_by_user_id ? person(byId, m.queued_by_user_id as string) : null,
          inReplyTo: m.in_reply_to_message_id, at: iso(m.created_at) })),
        members: members.filter(m => m.status === 'active' && m.role !== 'viewer').map(memberView),
        senders: await this.senders(tx, actor.canManage),
      };
    });
  }

  private async note(context: DatabaseRequestContext, input: Record<string, unknown>, actor: StaffActor) {
    const contactId = uuid(input.contactId), body = text(input.body, 5000), key = commandKey(input.commandKey);
    return this.run(context, tx => this.once(tx, context, 'ghq.staff.note', key, { contactId, body }, async () => {
      await this.contact(tx, contactId);
      const activityId = await this.activityRow(tx, context, { contactId, type: 'crm.note.added', channel: 'crm', subject: 'Note added',
        body, metadata: { actorName: actor.name } });
      return { contactId, activityId };
    }));
  }

  private async call(context: DatabaseRequestContext, input: Record<string, unknown>, actor: StaffActor) {
    const contactId = uuid(input.contactId), key = commandKey(input.commandKey), outcome = text(input.outcome, 40);
    const direction = input.direction == null ? 'outbound' : text(input.direction, 10);
    const notes = optionalText(input.notes, 5000);
    if (!CALL_OUTCOMES.has(outcome) || !['outbound', 'inbound'].includes(direction)) throw new StaffCrmError(400, 'invalid_request');
    const minutes = input.durationMinutes == null || input.durationMinutes === '' ? null : Number(input.durationMinutes);
    if (minutes !== null && (!Number.isInteger(minutes) || minutes < 0 || minutes > 600)) throw new StaffCrmError(400, 'invalid_request');
    return this.run(context, tx => this.once(tx, context, 'ghq.staff.call', key, { contactId, outcome, direction, notes, minutes }, async () => {
      await this.contact(tx, contactId);
      const activityId = await this.activityRow(tx, context, { contactId, type: 'crm.call.logged', channel: 'crm',
        subject: `${direction === 'inbound' ? 'Inbound' : 'Outbound'} call · ${outcome.replace(/_/gu, ' ')}`, body: notes,
        metadata: { medium: 'phone', outcome, direction, durationMinutes: minutes, actorName: actor.name } });
      return { contactId, activityId };
    }));
  }

  private async assign(context: DatabaseRequestContext, input: Record<string, unknown>, actor: StaffActor) {
    const contactId = uuid(input.contactId), key = commandKey(input.commandKey), target = optionalUuid(input.ownerUserId);
    return this.run(context, tx => this.once(tx, context, 'ghq.staff.assign', key, { contactId, target }, async () => {
      const contact = await this.contact(tx, contactId, true);
      if (target) {
        const ok = await tx.query<{ ok: boolean }>('SELECT app_private.can_write_workspace($1::uuid,app_private.current_workspace_id()) AS ok', [target]);
        if (ok.rows[0]?.ok !== true) throw new StaffCrmError(409, 'assignee_unavailable');
      }
      if (contact.owner_user_id === target) throw new StaffCrmError(409, 'already_assigned');
      await tx.query(`UPDATE app.contacts SET owner_user_id=$2::uuid,row_version=row_version+1,updated_at=clock_timestamp()
        WHERE id=$1::uuid AND workspace_id=app_private.current_workspace_id()`, [contactId, target]);
      await tx.query(`UPDATE app.opportunities SET owner_user_id=$2::uuid,row_version=row_version+1,updated_at=clock_timestamp()
        WHERE contact_id=$1::uuid AND workspace_id=app_private.current_workspace_id() AND status='open'`, [contactId, target]);
      const names = new Map((await this.members(tx)).map(m => [m.user_id, m.display_name]));
      const activityId = await this.activityRow(tx, context, { contactId, type: 'crm.contact.assigned', channel: 'crm',
        subject: target ? `Assigned to ${names.get(target) ?? 'a team member'}` : 'Returned to the shared queue', body: null,
        metadata: { fromOwnerUserId: contact.owner_user_id, toOwnerUserId: target, fromOwnerName: contact.owner_user_id ? names.get(contact.owner_user_id) ?? null : null,
          toOwnerName: target ? names.get(target) ?? null : null, actorName: actor.name } });
      return { contactId, ownerUserId: target, activityId };
    }));
  }

  private async moveStage(context: DatabaseRequestContext, input: Record<string, unknown>) {
    const result = await this.commands.moveOpportunityStage(context, { commandKey: commandKey(input.commandKey),
      opportunityId: uuid(input.opportunityId), targetStageId: uuid(input.stageId),
      expectedRowVersion: Number(input.expectedRowVersion), note: optionalText(input.note, 2000) });
    return { ...result };
  }

  private async appointment(context: DatabaseRequestContext, input: Record<string, unknown>, actor: StaffActor) {
    const contactId = uuid(input.contactId), key = commandKey(input.commandKey), startsAt = timestamp(input.startsAt);
    const minutes = Number(input.durationMinutes ?? 30);
    const location = text(input.location, 200), notes = optionalText(input.notes, 2000);
    const assignee = optionalUuid(input.assigneeUserId) ?? actor.userId, opportunityId = optionalUuid(input.opportunityId);
    if (!Number.isInteger(minutes) || minutes < 5 || minutes > 480) throw new StaffCrmError(400, 'invalid_request');
    return this.run(context, tx => this.once(tx, context, 'ghq.staff.appointment', key,
      { contactId, startsAt, minutes, location, notes, assignee, opportunityId }, async () => {
        await this.contact(tx, contactId);
        const ok = await tx.query<{ ok: boolean }>('SELECT app_private.can_write_workspace($1::uuid,app_private.current_workspace_id()) AS ok', [assignee]);
        if (ok.rows[0]?.ok !== true) throw new StaffCrmError(409, 'assignee_unavailable');
        const taskId = randomUUID();
        await tx.query(`INSERT INTO app.tasks(id,workspace_id,contact_id,opportunity_id,title,description,assignee_user_id,priority,due_at)
          VALUES($1::uuid,app_private.current_workspace_id(),$2::uuid,$3::uuid,$4,$5,$6::uuid,'high',$7::timestamptz)`,
        [taskId, contactId, opportunityId, `Appointment · ${location}`.slice(0, 300), notes, assignee, startsAt]);
        const activityId = await this.activityRow(tx, context, { contactId, opportunityId, taskId, type: 'crm.appointment.booked',
          channel: 'crm', subject: `Appointment booked · ${location}`, body: notes,
          metadata: { startsAt, durationMinutes: minutes, location, assigneeUserId: assignee, actorName: actor.name } });
        return { contactId, taskId, activityId };
      }));
  }

  /**
   * An internal follow-up task on an existing lead, through the CRM's own task command (receipt, activity, outbox), so
   * the creating person is the activity's actor. The assignee (default: the person creating it) must be able to write
   * in this brand now; a revoked or unknown person is refused before anything is written.
   */
  private async createTask(context: DatabaseRequestContext, input: Record<string, unknown>, actor: StaffActor) {
    const contactId = uuid(input.contactId), key = commandKey(input.commandKey), title = text(input.title, 240), dueAt = timestamp(input.dueAt);
    const description = optionalText(input.description, 2000), opportunityId = optionalUuid(input.opportunityId);
    const assignee = optionalUuid(input.assigneeUserId) ?? actor.userId;
    await this.run(context, async tx => {
      await this.contact(tx, contactId);
      const ok = await tx.query<{ ok: boolean }>('SELECT app_private.can_write_workspace($1::uuid,app_private.current_workspace_id()) AS ok', [assignee]);
      if (ok.rows[0]?.ok !== true) throw new StaffCrmError(409, 'assignee_unavailable');
    });
    const result = await this.commands.createTask(context, { commandKey: key, contactId, opportunityId, title, description, assigneeUserId: assignee, dueAt });
    return { ...result, assigneeUserId: assignee, dueAt };
  }

  /**
   * Completes one open task of this lead through the CRM's own command (expected row version, receipt). The same form
   * sent twice replays; a task someone else has completed (or a stale version of a completed task) is 'task_closed'.
   */
  private async completeTask(context: DatabaseRequestContext, input: Record<string, unknown>) {
    const contactId = uuid(input.contactId), taskId = uuid(input.taskId), key = commandKey(input.commandKey);
    const expectedRowVersion = Number(input.expectedRowVersion);
    if (!Number.isSafeInteger(expectedRowVersion) || expectedRowVersion < 1) throw new StaffCrmError(400, 'invalid_request');
    const status = () => this.run(context, async tx => (await tx.query<{ status: string }>(
      'SELECT status FROM app.tasks WHERE id=$1::uuid AND contact_id=$2::uuid AND workspace_id=app_private.current_workspace_id()',
      [taskId, contactId])).rows[0]?.status ?? null);
    await this.run(context, tx => this.contact(tx, contactId));
    if ((await status()) === null) throw new StaffCrmError(404, 'task_not_found');
    try {
      return { contactId, ...(await this.commands.completeTask(context, { commandKey: key, taskId, expectedRowVersion })) };
    } catch (error) {
      if ((error instanceof OptimisticConflictError || error instanceof InvalidCrmStateError) && (await status()) !== 'open')
        throw new StaffCrmError(409, 'task_closed');
      throw error;
    }
  }

  /**
   * The owner's review list (0163): staff emails held for review because the provider has not confirmed them for 24
   * hours, and reviews already closed, each with who sent it, when it was handed to the provider, and what the provider
   * has confirmed since (from 0162's own look-ups and provider records; nothing here asks the provider or sends).
   */
  private async emailReviews(context: DatabaseRequestContext) {
    return this.run(context, async tx => {
      const open = (await tx.query<Record<string, unknown>>("SELECT * FROM app_private.ghq_email_reviews('open', 100)")).rows;
      const closed = (await tx.query<Record<string, unknown>>("SELECT * FROM app_private.ghq_email_reviews('closed', 50)")).rows;
      const rows = [...open, ...closed];
      const byId = new Map((await this.members(tx)).map(m => [m.user_id, m]));
      const ids = [...new Set(rows.map(r => r.contact_id as string))];
      const names = new Map(ids.length ? (await tx.query<{ id: string; display_name: string | null }>(
        'SELECT id, display_name FROM app.contacts WHERE workspace_id=app_private.current_workspace_id() AND id=ANY($1::uuid[])', [ids])).rows
        .map(c => [c.id, c.display_name]) : []);
      const activityIds = rows.map(r => r.activity_id as string);
      const sentNames = new Map(activityIds.length ? (await tx.query<{ id: string; name: string | null }>(
        "SELECT id, metadata->>'actorName' AS name FROM app.activities WHERE workspace_id=app_private.current_workspace_id() AND id=ANY($1::uuid[])",
        [activityIds])).rows.map(a => [a.id, a.name]) : []);
      const view = (r: Record<string, unknown>) => {
        const review = record(r.review) ? r.review : null;
        return { messageId: r.message_id, contact: { id: r.contact_id, name: names.get(r.contact_id as string) ?? null }, to: r.to_address,
          sender: { label: r.sender_label, address: r.sender_address }, subject: r.subject,
          sentBy: person(byId, r.queued_by_user_id as string, sentNames.get(r.activity_id as string)),
          queuedAt: iso(r.queued_at), attemptedAt: iso(r.attempted_at), unconfirmedSince: iso(r.unconfirmed_since),
          status: r.status, holdReason: r.hold_reason, attempts: Number(r.attempts ?? 0), lookups: Number(r.lookups ?? 0),
          nextLookupAt: iso(r.next_lookup_at), providerMessageId: r.provider_message_id ?? null,
          provider: providerEvidence(r), events: (Array.isArray(r.events) ? r.events as Record<string, unknown>[] : [])
            .map(e => ({ attempt: Number(e.attempt ?? 0), kind: e.kind, code: e.code ?? null, detail: e.detail ?? null, at: e.at ?? null })),
          review: review ? reviewView({ outcome: review.outcome, reason: review.reason, closed_by_user_id: review.closedByUserId,
            closed_by_name: review.closedByName, closed_at: review.closedAt, activity_id: review.activityId,
            message_status: review.messageStatus, lookups: review.lookups }, byId) : null };
      };
      return { open: open.map(view), closed: closed.map(view) };
    });
  }

  /**
   * The brand's customer email replies (0164) for its owner: 'unmatched' ones (kept for review: no reference to one of the
   * brand's staff emails, or one that does not fit) or 'matched' ones (on a lead). Each says who it is from, to which
   * address, what it says and, when it names one of the brand's staff emails, which email, to whom and who sent it.
   */
  private async emailInbound(context: DatabaseRequestContext, input: Record<string, unknown>) {
    const outcome = input.outcome == null ? 'unmatched' : text(input.outcome, 20);
    if (outcome !== 'unmatched' && outcome !== 'matched') throw new StaffCrmError(400, 'invalid_request');
    return this.run(context, async tx => {
      const rows = (await tx.query<Record<string, unknown>>('SELECT * FROM app_private.ghq_email_inbound($1, 100)', [outcome])).rows;
      const byId = new Map((await this.members(tx)).map(m => [m.user_id, m]));
      const ids = [...new Set(rows.flatMap(r => [r.contact_id, r.replied_contact_id]).filter((v): v is string => typeof v === 'string'))];
      const names = new Map(ids.length ? (await tx.query<{ id: string; display_name: string | null }>(
        'SELECT id, display_name FROM app.contacts WHERE workspace_id=app_private.current_workspace_id() AND id=ANY($1::uuid[])', [ids])).rows
        .map(c => [c.id, c.display_name]) : []);
      const contact = (id: unknown) => typeof id === 'string' ? { id, name: names.get(id) ?? null } : null;
      return { outcome, replies: rows.map(r => ({ id: r.id, outcome: r.outcome, reason: r.reason ?? null,
        from: { address: r.from_address, name: r.from_name ?? null }, to: r.recipients ?? [], subject: r.subject ?? null, body: r.body,
        attachments: Number(r.attachments ?? 0), receivedAt: iso(r.received_at), recordedAt: iso(r.created_at),
        contact: contact(r.contact_id), messageId: r.message_id ?? null,
        repliedTo: r.replied_message_id ? { messageId: r.replied_message_id, contact: contact(r.replied_contact_id), subject: r.replied_subject ?? null,
          at: iso(r.replied_at), sentBy: person(byId, r.replied_by_user_id as string | null),
          sender: { label: r.sender_label ?? null, address: r.sender_address ?? null } } : null })) };
    });
  }

  /**
   * Closes the review of one held email as 'unconfirmed', with the owner's reason (0163). The message is not changed:
   * it is never sent again, and the provider's own records still settle it if they arrive. Same key: replayed.
   */
  private async closeEmailReview(context: DatabaseRequestContext, input: Record<string, unknown>, actor: StaffActor) {
    const messageId = uuid(input.messageId), key = commandKey(input.commandKey), reason = text(input.reason, 2000);
    const outcome = typeof input.outcome === 'string' ? input.outcome : '';
    if (!REVIEW_OUTCOMES.has(outcome)) throw new StaffCrmError(400, 'invalid_request');
    const payloadHash = sha(['ghq.staff.email_review', actor.userId, messageId, outcome, reason]);
    return this.run(context, async tx => {
      const { rows } = await tx.query<Record<string, unknown>>(
        'SELECT * FROM app_private.ghq_email_review_close($1,$2,$3::uuid,$4,$5,$6,$7)',
        [key, payloadHash, messageId, outcome, reason, actor.name, context.requestId]);
      const r = rows[0]!;
      return { disposition: r.replayed ? 'replayed' : 'applied', messageId, reviewId: r.review_id, activityId: r.activity_id,
        closedAt: iso(r.closed_at), messageStatus: r.message_status, outcome };
    });
  }

  private async updateContact(context: DatabaseRequestContext, input: Record<string, unknown>, actor: StaffActor) {
    const contactId = uuid(input.contactId), key = commandKey(input.commandKey);
    const displayName = optionalText(input.displayName, 200), companyName = optionalText(input.companyName, 200);
    let point: { kind: string; value: string; normalized: string; label: string | null } | null = null;
    if (record(input.addPoint)) {
      const kind = text(input.addPoint.kind, 20), raw = text(input.addPoint.value, 320);
      if (kind === 'email' && /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/u.test(raw)) point = { kind, value: raw, normalized: raw.toLowerCase(), label: null };
      else if ((kind === 'phone' || kind === 'whatsapp') && /^\+[1-9]\d{6,14}$/u.test(raw.replace(/[\s()-]/gu, ''))) {
        const e164 = raw.replace(/[\s()-]/gu, ''); point = { kind, value: e164, normalized: e164, label: null };
      } else throw new StaffCrmError(400, 'invalid_contact_point');
    }
    if (!displayName && !companyName && !point) throw new StaffCrmError(400, 'invalid_request');
    return this.run(context, tx => this.once(tx, context, 'ghq.staff.update-contact', key, { contactId, displayName, companyName, point },
      async () => {
        const contact = await this.contact(tx, contactId, true);
        const changed: string[] = [];
        if (displayName || companyName) {
          await tx.query(`UPDATE app.contacts SET display_name=coalesce($2,display_name),company_name=coalesce($3,company_name),
            row_version=row_version+1,updated_at=clock_timestamp() WHERE id=$1::uuid AND workspace_id=app_private.current_workspace_id()`,
          [contactId, displayName, companyName]);
          if (displayName && displayName !== contact.display_name) changed.push('name');
          if (companyName) changed.push('company');
        }
        let pointId: string | null = null;
        if (point) {
          const existing = await tx.query<{ contact_id: string }>(`SELECT contact_id FROM app.contact_points WHERE workspace_id=app_private.current_workspace_id()
            AND kind=$1 AND normalized_value=$2 AND deleted_at IS NULL`, [point.kind, point.normalized]);
          if (existing.rows.length) throw new StaffCrmError(409, existing.rows[0]!.contact_id === contactId ? 'point_exists' : 'point_in_use');
          pointId = randomUUID();
          const primary = await tx.query(`SELECT 1 FROM app.contact_points WHERE workspace_id=app_private.current_workspace_id() AND contact_id=$1::uuid
            AND kind=$2 AND is_primary AND deleted_at IS NULL`, [contactId, point.kind]);
          await tx.query(`INSERT INTO app.contact_points(id,workspace_id,contact_id,kind,label,value,normalized_value,is_primary,consent_status)
            VALUES($1::uuid,app_private.current_workspace_id(),$2::uuid,$3,$4,$5,$6,$7,'unknown')`,
          [pointId, contactId, point.kind, point.label, point.value, point.normalized, primary.rows.length === 0]);
          changed.push(point.kind);
        }
        const activityId = await this.activityRow(tx, context, { contactId, type: 'crm.contact.updated', channel: 'crm',
          subject: `Contact updated · ${changed.join(', ') || 'no change'}`, body: null, metadata: { changed, pointId, actorName: actor.name } });
        return { contactId, pointId, activityId };
      }));
  }

  private async send(context: DatabaseRequestContext, scope: StaffScope, input: Record<string, unknown>, actor: StaffActor) {
    const contactId = uuid(input.contactId), key = commandKey(input.commandKey), body = text(input.body, 10000);
    const subject = optionalText(input.subject, 300), pointId = optionalUuid(input.pointId), senderId = optionalUuid(input.senderId);
    const replyTo = optionalUuid(input.inReplyToMessageId);
    if (!replyTo && (!pointId || !senderId)) throw new StaffCrmError(400, 'invalid_request');
    const payloadHash = sha(['ghq.staff.send', actor.userId, contactId, pointId, senderId, subject, body, replyTo]);
    const queued = await this.run(context, async tx => {
      const { rows } = await tx.query<{ message_id: string; activity_id: string; sender_id: string; replayed: boolean }>(
        'SELECT * FROM app_private.ghq_message_queue($1,$2,$3::uuid,$4::uuid,$5::uuid,$6,$7,$8::uuid,$9,$10)',
        [key, payloadHash, contactId, pointId, senderId, subject, body, replyTo, actor.name, context.requestId]);
      const row = rows[0]!;
      const detail = await tx.query<{ status: string; address: string; label: string; channel: string; to: string; transport: string }>(`
        SELECT m.status, m.sender_address AS address, m.sender_label AS label, m.channel, m.sender_transport AS transport, p.value AS to
          FROM app_private.ghq_messages($1::uuid) m JOIN app.contact_points p ON p.workspace_id=app_private.current_workspace_id()
           AND p.id=m.contact_point_id WHERE m.id=$2::uuid`, [contactId, row.message_id]);
      return { ...row, ...detail.rows[0]! };
    });
    let status = queued.status, code: string | null = null;
    const transport = this.transportFor(queued.transport);
    if (status === 'queued' && transport) {
      // Handed over after the queue commits, under the same person: a live transport claims the message again, re-checks
      // it and settles it itself; the test transport's answer is settled here. A replayed command is never sent twice:
      // the message is no longer 'queued' once it has been handed over.
      const outcome = await transport.deliver({ messageId: queued.message_id, brand: scope.brand, channel: queued.channel,
        from: queued.address, fromLabel: queued.label, to: queued.to, subject, body, workspaceId: scope.workspaceId,
        transport: queued.transport, actorUserId: actor.userId, requestId: context.requestId })
        .catch((): StaffDeliveryOutcome => ({ ok: false, error: 'Transport failed.' }));
      if ('settled' in outcome) {
        code = outcome.code;
        status = (await this.run(context, tx => tx.query<{ status: string }>('SELECT m.status FROM app_private.ghq_messages($1::uuid) m WHERE m.id=$2::uuid',
          [contactId, queued.message_id]))).rows[0]?.status ?? outcome.status;
      } else if (queued.transport === 'test') {
        await this.run(context, tx => tx.query('SELECT app_private.ghq_message_settle_test($1::uuid,$2,$3,$4)',
          [queued.message_id, outcome.ok ? 'test_delivered' : 'failed', outcome.ok ? outcome.ref : null, outcome.ok ? null : outcome.error]));
        status = outcome.ok ? 'test_delivered' : 'failed';
      }
    }
    return { contactId, messageId: queued.message_id, activityId: queued.activity_id, senderId: queued.sender_id,
      senderAddress: queued.address, senderTransport: queued.transport, status, code, disposition: queued.replayed ? 'replayed' : 'applied' };
  }

  private async activity(context: DatabaseRequestContext, input: Record<string, unknown>, actor: StaffActor) {
    const from = timestamp(input.from), to = timestamp(input.to);
    if (Date.parse(to) <= Date.parse(from) || Date.parse(to) - Date.parse(from) > 400 * 86_400_000) throw new StaffCrmError(400, 'invalid_request');
    // Staff see their own activity; owners and admins see everyone's, or one named person's.
    const who = actor.canManage ? optionalUuid(input.staffUserId) : actor.userId;
    return this.run(context, async tx => {
      const members = new Map((await this.members(tx)).map(m => [m.user_id, m]));
      const { rows } = await tx.query<Record<string, unknown>>(`/* group-hq.staff.activity-report */
        SELECT a.id, a.activity_type, a.channel, a.actor_user_id, a.subject, a.occurred_at, a.metadata, a.contact_id, c.display_name AS contact_name
        FROM app.activities a JOIN app.contacts c ON c.workspace_id=a.workspace_id AND c.id=a.contact_id
        WHERE a.workspace_id=app_private.current_workspace_id() AND a.actor_kind='user' AND a.activity_type=ANY($1::text[])
          AND a.occurred_at>=$2::timestamptz AND a.occurred_at<$3::timestamptz AND ($4::uuid IS NULL OR a.actor_user_id=$4::uuid)
        ORDER BY a.occurred_at DESC, a.id DESC LIMIT 2000`, [REPORT_TYPES, from, to, who]);
      const totals = new Map<string, Record<string, number>>();
      const items = rows.map(row => {
        const meta = record(row.metadata) ? row.metadata : {};
        const category = categorise(row.activity_type as string, meta);
        const id = row.actor_user_id as string;
        const bucket = totals.get(id) ?? { outreach: 0, calls: 0, messages: 0, appointments: 0, dealsProgressed: 0, salesClosed: 0, notes: 0, assignments: 0,
          tasksCreated: 0, tasksCompleted: 0 };
        if (category === 'message') { bucket.outreach!++; bucket.messages!++; }
        else if (category === 'call') { bucket.outreach!++; bucket.calls!++; }
        else if (category) bucket[category] = (bucket[category] ?? 0) + 1;
        totals.set(id, bucket);
        return { id: row.id, at: iso(row.occurred_at), category, type: row.activity_type, subject: row.subject,
          contact: { id: row.contact_id, name: row.contact_name }, actor: person(members, id, meta.actorName) };
      });
      return { from, to, staffUserId: who, totals: [...totals].map(([id, counts]) => ({ actor: person(members, id), ...counts })),
        items: items.slice(0, 500), truncated: rows.length >= 2000 };
    });
  }
}

function categorise(type: string, meta: Record<string, unknown>): string | null {
  switch (type) {
    case 'crm.message.queued': return 'message';
    case 'crm.call.logged': return 'call';
    case 'crm.appointment.booked': return 'appointments';
    case 'crm.note.added': return 'notes';
    case 'crm.contact.assigned': return 'assignments';
    case 'crm.task.created': return 'tasksCreated';
    case 'crm.task.completed': return 'tasksCompleted';
    case 'crm.opportunity.stage_changed': return meta.status === 'won' ? 'salesClosed' : meta.status === 'open' ? 'dealsProgressed' : 'dealsLost';
    default: return null;
  }
}
/** A message's delivery as the timeline shows it: the 0160 state, and with 0161 the attempts, holds and history. */
function deliveryView(message: Record<string, unknown>, detail?: Record<string, unknown>) {
  const base = { messageId: message.id, direction: message.direction, status: message.status, error: message.error,
    settledAt: iso(message.settled_at) };
  if (!detail) return base;
  const events = Array.isArray(detail.events) ? detail.events as Record<string, unknown>[] : [];
  return { ...base, attempts: Number(detail.attempts ?? 0), nextAttemptAt: iso(detail.next_attempt_at), holdReason: detail.hold_reason ?? null,
    failureCode: detail.failure_code ?? null, providerMessageId: detail.provider_message_id ?? null, acceptedAt: iso(detail.accepted_at),
    deliveredAt: iso(detail.delivered_at),
    events: events.map(e => ({ attempt: Number(e.attempt ?? 0), kind: e.kind, code: e.code ?? null, detail: e.detail ?? null, at: e.at ?? null })) };
}
/** The staff email a reply answers: its subject, when it was queued and who sent it (null fields when it is not this contact's). */
function replyToView(m: Record<string, unknown> | undefined, id: string, members: Map<string, Member>) {
  return { messageId: id, subject: m?.subject ?? null, at: m ? iso(m.created_at) : null,
    sentBy: m?.queued_by_user_id ? person(members, m.queued_by_user_id as string) : null };
}
/** A closed review as the desk shows it: the outcome, the owner's reason, who closed it and when. */
function reviewView(r: Record<string, unknown>, members: Map<string, Member>) {
  return { outcome: r.outcome, reason: r.reason, closedBy: person(members, r.closed_by_user_id as string | null, r.closed_by_name),
    closedAt: iso(r.closed_at), activityId: r.activity_id ?? null,
    ...(r.message_status !== undefined ? { messageStatusAtClose: r.message_status, lookupsAtClose: Number(r.lookups ?? 0) } : {}) };
}
/**
 * What the provider has confirmed about a held email, from 0162's own records only. 'none' until the provider answers:
 * an empty look-up is not evidence either way. Delivered only with a recorded delivery.
 */
function providerEvidence(r: Record<string, unknown>) {
  const events = Array.isArray(r.events) ? r.events as Record<string, unknown>[] : [];
  const last = (...kinds: string[]) => [...events].reverse().find(e => kinds.includes(e.kind as string));
  const looked = last('looked_up', 'review_needed');
  const base = { lookups: Number(r.lookups ?? 0), lastLookedAt: looked?.at ?? null, nextLookupAt: iso(r.next_lookup_at) };
  if (r.status === 'delivered' && r.delivered_at) return { ...base, confirmed: 'delivered', at: iso(r.delivered_at), code: null };
  if (r.status === 'failed' && last('bounced')) return { ...base, confirmed: 'bounced', at: last('bounced')!.at ?? null, code: r.failure_code ?? null };
  if ((r.status === 'provider_accepted' || r.status === 'delivered') && r.provider_message_id) {
    const found = last('reconciled', 'provider_accepted', 'complained');
    return { ...base, confirmed: found?.kind === 'complained' ? 'complained' : 'accepted', at: found?.at ?? iso(r.accepted_at), code: found?.code ?? null };
  }
  if (r.status === 'failed') return { ...base, confirmed: 'failed', at: iso(r.settled_at), code: r.failure_code ?? null };
  return { ...base, confirmed: 'none', at: null, code: null };
}
function memberView(m: Member) {
  return { userId: m.user_id, name: m.display_name, email: m.email, role: m.role, status: m.status, revokedAt: iso(m.revoked_at) };
}
/** A person on a record: their current name, whether their access is still active, or a recorded name for a former member. */
function person(members: Map<string, Member>, id: string | null, recordedName?: unknown) {
  if (!id) return null;
  const m = members.get(id);
  return { userId: id, name: m?.display_name ?? (typeof recordedName === 'string' ? recordedName : 'Former team member'),
    status: m?.status ?? 'unknown', role: m?.role ?? null };
}
function pickDetails(meta: Record<string, unknown>) {
  const out: Record<string, unknown> = {};
  for (const key of ['outcome', 'direction', 'durationMinutes', 'startsAt', 'location', 'status', 'fromStageId', 'toStageId', 'changed', 'subject', 'title', 'dueAt'])
    if (meta[key] !== undefined && meta[key] !== null) out[key] = meta[key];
  return out;
}
