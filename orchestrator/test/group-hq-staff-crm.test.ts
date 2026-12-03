import assert from 'node:assert/strict';
import test from 'node:test';
import { GroupHqStaffCrm, RecordingTestTransport, StaffCrmError, isStaffAction, type StaffActor } from '../src/integrations/group-hq-crm/staff.js';
import type { CrmTransactionRunner } from '../src/crm-pg/types.js';

const scope = { brand: 'piuk', workspaceId: '6f1d2c3b-4a5e-4f60-8a7b-9c0d1e2f3a4b' };
const staff: StaffActor = { userId: '1a2b3c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d', name: 'Synthetic Staff', role: 'sales', canManage: false, via: 'membership' };
const requestId = '0b1c2d3e-4f50-4617-8829-3a4b5c6d7e8f';
const refuses = (promise: Promise<unknown>, status: number, code: string) =>
  assert.rejects(promise, e => e instanceof StaffCrmError && e.status === status && e.code === code);

test('staff actions are a closed list and owner controls are refused to staff before any database work', async () => {
  for (const action of ['staffQueue', 'staffLead', 'staffSend', 'staffActivity', 'staffGrant', 'senderSave']) assert.ok(isStaffAction(action));
  for (const action of ['create', 'whatsappOwnerSend', 'leads', '', null]) assert.equal(isStaffAction(action), false);
  let touched = 0;
  const runner: CrmTransactionRunner = { async run() { touched++; throw new Error('not reached'); } };
  const crm = new GroupHqStaffCrm(runner);
  for (const action of ['staffTeam', 'staffGrant', 'staffRevoke', 'senderSave', 'senderSetStatus', 'staffEmailReviews', 'staffEmailReviewClose', 'staffEmailInbound'])
    await refuses(crm.execute(action, {}, scope, staff, requestId), 403, 'owner_only');
  await refuses(crm.execute('staffDropTables', {}, scope, staff, requestId), 400, 'invalid_action');
  assert.equal(touched, 0);
});

test('database refusals from the 0160 functions become plain bridge answers, and inputs are checked first', async () => {
  const failing = (message: string, code?: string): CrmTransactionRunner => ({ async run() {
    throw Object.assign(new Error(message), code ? { code } : {});
  } });
  const send = { contactId: '2b3c4d5e-6f70-4182-9a3b-4c5d6e7f8091', pointId: '3c4d5e6f-7081-4293-8b4c-5d6e7f809102',
    senderId: '4d5e6f70-8192-43a4-9c5d-6e7f80910213', body: 'Hello', commandKey: 'k-1' };
  await refuses(new GroupHqStaffCrm(failing('ghq:opted_out')).execute('staffSend', send, scope, staff, requestId), 409, 'opted_out');
  await refuses(new GroupHqStaffCrm(failing('ghq:sender_mismatch')).execute('staffSend', send, scope, staff, requestId), 409, 'sender_mismatch');
  await refuses(new GroupHqStaffCrm(failing('ghq:forbidden')).execute('staffSend', send, scope, staff, requestId), 403, 'forbidden_scope');
  await refuses(new GroupHqStaffCrm(failing('denied', '42501')).execute('staffNote', { contactId: send.contactId, body: 'x', commandKey: 'k' },
    scope, staff, requestId), 403, 'forbidden_scope');
  const unused: CrmTransactionRunner = { async run() { throw new Error('input should have been refused first'); } };
  await refuses(new GroupHqStaffCrm(unused).execute('staffSend', { ...send, pointId: undefined }, scope, staff, requestId), 400, 'invalid_request');
  await refuses(new GroupHqStaffCrm(unused).execute('staffNote', { contactId: 'not-a-uuid', body: 'x', commandKey: 'k' }, scope, staff, requestId), 400, 'invalid_request');
  await refuses(new GroupHqStaffCrm(unused).execute('staffCall', { contactId: send.contactId, outcome: 'sold_them_a_car', commandKey: 'k' },
    scope, staff, requestId), 400, 'invalid_request');
  await refuses(new GroupHqStaffCrm(unused).execute('staffActivity', { from: '2026-01-01T00:00:00Z', to: '2028-01-01T00:00:00Z' },
    scope, staff, requestId), 400, 'invalid_request');
});

test('email review close (0163): only "unconfirmed" with a reason is accepted, before any database work; refusals keep their code', async () => {
  const owner = { ...staff, canManage: true };
  const unused: CrmTransactionRunner = { async run() { throw new Error('input should have been refused first'); } };
  const close = { messageId: '5e6f7081-92a3-44b5-8d6e-7f8091021324', outcome: 'unconfirmed', reason: 'Called the contact; not received.', commandKey: 'r-1' };
  for (const outcome of ['delivered', 'failed', 'sent', '', undefined])
    await refuses(new GroupHqStaffCrm(unused).execute('staffEmailReviewClose', { ...close, outcome }, scope, owner, requestId), 400, 'invalid_request');
  for (const reason of ['', '   ', undefined, 'x'.repeat(2001)])
    await refuses(new GroupHqStaffCrm(unused).execute('staffEmailReviewClose', { ...close, reason }, scope, owner, requestId), 400, 'invalid_request');
  await refuses(new GroupHqStaffCrm(unused).execute('staffEmailReviewClose', { ...close, messageId: 'nope' }, scope, owner, requestId), 400, 'invalid_request');
  const failing = (message: string): CrmTransactionRunner => ({ async run() { throw new Error(message); } });
  for (const code of ['review_not_open', 'review_closed', 'request_conflict'])
    await refuses(new GroupHqStaffCrm(failing(`ghq:${code}`)).execute('staffEmailReviewClose', close, scope, owner, requestId), 409, code);
  await refuses(new GroupHqStaffCrm(failing('ghq:not_found')).execute('staffEmailReviewClose', close, scope, owner, requestId), 404, 'not_found');
  await refuses(new GroupHqStaffCrm(failing('ghq:forbidden')).execute('staffEmailReviewClose', close, scope, owner, requestId), 403, 'forbidden_scope');
});

test('the test transport records instead of sending, can be told to fail once, and keeps a bounded record', async () => {
  const transport = new RecordingTestTransport();
  const message = { messageId: 'm', brand: 'piuk', channel: 'email', from: 'hello@brand.example', fromLabel: 'Brand', to: 'person@example.test', subject: null, body: 'x',
    workspaceId: 'w', transport: 'test', actorUserId: 'u', requestId: 'r' };
  assert.deepEqual(await transport.deliver(message), { ok: true, ref: 'test:m' });
  transport.failNext = true;
  assert.deepEqual(await transport.deliver(message), { ok: false, error: 'Test transport refused this message.' });
  for (let i = 0; i < 250; i++) await transport.deliver({ ...message, messageId: `m${i}` });
  assert.equal(transport.delivered.length, 200);
  assert.equal(transport.delivered.at(-1)!.messageId, 'm249');
});
