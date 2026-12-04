import test from 'node:test';
import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { PostgresPortalDeps } from '../src/portal/router.js';
import { handleMhpGrowth } from '../src/mhp/growth-router.js';
import { parseMhpApplication, type MhpApplication, type MhpApplicationRecord } from '../src/mhp/growth-service.js';
import { hqApplicationsPage } from '../src/mhp/growth-view.js';
import { MhpApplicationLeadService, applicationCandidateFromForm, applicationCandidateFromRecord, applicationTaskDescription, applicationTaskDue,
  mhpApplicationLeadSettings, type MhpApplicationLeadStatuses } from '../src/mhp/application-leads-service.js';
import type { CrmTransactionRunner } from '../src/crm-pg/types.js';

const SITE = 'https://martinhowardproperty.co.uk', APP = 'https://app.martinhowardproperty.co.uk';
const TOKEN = 'A'.repeat(43), USER = 'a2a40000-0000-4000-8000-000000000011', WS = 'a2a40000-0000-4000-8000-000000000012';
const APPLICATION = 'a2a40000-0000-4000-8000-000000000013', PROSPECT = 'a2a40000-0000-4000-8000-000000000014';
const fields = { NAME: 'Unit Applicant', EMAIL: 'Unit.Applicant@Example.test', PHONE: '07700 900 222', LOCATION: 'Test Town', EXPERIENCE: 'None yet', DOOR: 'Refer',
  HOURS: 'Under 5', OBJECTIVE: 'One referral in ninety days', OBSTACLE: 'Time', SUPPORT: 'Not sure yet', PRICE_UNDERSTOOD: 'yes', DISCUSS: 'no', CONSENT: '1', SOURCE: 'live' };

function fixture(leads?: { afterApply: (...args: unknown[]) => void; statuses?: () => Promise<MhpApplicationLeadStatuses>; catchUp?: () => Promise<unknown> }) {
  const calls = { apply: 0, afterApply: [] as unknown[][] };
  const portal = { kind: 'postgres', secure: true, sessionSecret: 'mhp-application-unit-secret-at-least32', abuseHashSecret: 'mhp-application-unit-abuse-at-least32',
    auth: { resolve: async (token: string) => (token === TOKEN ? { sessionToken: TOKEN, userId: USER, workspaceId: WS, userEmail: 'owner@example.test' } : null) },
    requestContext: () => ({ requestId: USER, sourceHash: Buffer.alloc(32, 1), requestHash: Buffer.alloc(32, 2) }),
    abuse: { admit: async () => ({ allowed: true }), complete: async () => undefined }, now: () => Date.parse('2026-12-04T16:00:00Z') } as unknown as PostgresPortalDeps;
  const applications: MhpApplicationRecord[] = [{ id: APPLICATION, name: 'Unit Applicant', email: 'unit.applicant@example.test', phone: '07700 900 222', location: 'Test Town',
    experience: 'None yet', door: 'Refer', hours: 'Under 5', objective: 'One referral in ninety days', obstacle: 'Time', support: 'Not sure yet', discuss: false,
    marketingConsent: false, source: 'live', status: 'received', createdAt: '2026-12-04T16:00:00.000Z' }];
  const deps = { portal, unsubscribeSecret: 's'.repeat(48), marketingMode: 'test', learning: {} as never,
    growth: { capture: async () => { throw new Error('unused'); }, story: async () => undefined, unsubscribe: async () => true, summary: async () => ({}) as never,
      apply: async () => { calls.apply++; return { applicationId: APPLICATION, prospectId: PROSPECT }; }, listApplications: async () => applications },
    ...(leads ? { applicationLeads: { statuses: async () => ({ available: true, byApplication: new Map(), inLeads: 0, waiting: 0, since: '' }), catchUp: async () => ({ processed: 0, failed: 0 }),
      ...leads, afterApply: (...args: unknown[]) => { calls.afterApply.push(args); leads.afterApply(...args); } } } : {}) } as never;
  async function request(method: string, path: string, body: Record<string, string> = {}) {
    const result = { status: 0, headers: {} as Record<string, string>, body: '' };
    const req = Object.assign(Readable.from([Buffer.from(new URLSearchParams(body).toString())]), { method, url: path,
      headers: { origin: SITE, 'content-type': 'application/x-www-form-urlencoded', cookie: `__Host-mhp_session=${TOKEN}` } }) as unknown as IncomingMessage;
    const res = { writeHead(status: number, headers = {}) { result.status = status; Object.assign(result.headers, headers); }, end(text = '') { result.body = String(text); } } as unknown as ServerResponse;
    await handleMhpGrowth(req, res, new URL(path, APP), deps);
    return result;
  }
  return { calls, request };
}

test('the applicant always sees the same confirmation: handoff started after the save, never awaited, a throw ignored, a honeypot never handed off', async () => {
  const quiet = fixture({ afterApply: () => undefined });
  const answer = await quiet.request('POST', '/api/mhp/apply', fields);
  assert.equal(answer.status, 303);
  assert.equal(answer.headers.location, `${SITE}/webinar/application-received/`);
  assert.equal(quiet.calls.apply, 1);
  assert.equal(quiet.calls.afterApply.length, 1);
  const [application, saved, now] = quiet.calls.afterApply[0]! as [MhpApplication, unknown, number];
  assert.equal(application.email, 'unit.applicant@example.test');
  assert.deepEqual(saved, { applicationId: APPLICATION, prospectId: PROSPECT }, 'handed the saved application ID');
  assert.equal(now, Date.parse('2026-12-04T16:00:00Z'));

  const throwing = fixture({ afterApply: () => { throw new Error('CRM down'); } });
  const same = await throwing.request('POST', '/api/mhp/apply', fields);
  assert.deepEqual([same.status, same.headers.location], [303, `${SITE}/webinar/application-received/`]);

  const slow = fixture({ afterApply: () => { void new Promise(() => undefined); } });
  assert.equal((await slow.request('POST', '/api/mhp/apply', fields)).status, 303, 'a hanging copy cannot hold the answer');

  const bot = fixture({ afterApply: () => undefined });
  assert.equal((await bot.request('POST', '/api/mhp/apply', { ...fields, email_address_check: 'x' })).status, 303);
  assert.deepEqual([bot.calls.apply, bot.calls.afterApply.length], [0, 0]);

  const off = fixture();
  assert.equal((await off.request('POST', '/api/mhp/apply', fields)).status, 303, 'with the handoff off the form is unchanged');
});

test('HQ › Applications shows "In Leads" only when the handoff is on, and says when it could not check', async () => {
  const off = await fixture().request('GET', '/hq/applications');
  assert.equal(off.status, 200);
  assert.doesNotMatch(off.body, /In Leads/);
  const on = await fixture({ afterApply: () => undefined, statuses: async () => ({ available: true, since: '2026-12-01T00:00:00.000Z', inLeads: 1, waiting: 0,
    byApplication: new Map([[APPLICATION, { state: 'in_leads', contactId: 'a2a40000-0000-4000-8000-000000000015', opportunityId: null, stage: 'New enquiry' }]]) }) })
    .request('GET', '/hq/applications');
  assert.match(on.body, /<th>In Leads<\/th>/);
  assert.match(on.body, /href="\/portal\/crm\/contacts\/a2a40000-0000-4000-8000-000000000015">Yes, open lead<\/a> · New enquiry/);
  const failing = await fixture({ afterApply: () => undefined, catchUp: async () => { throw new Error('x'); }, statuses: async () => { throw new Error('down'); } })
    .request('GET', '/hq/applications');
  assert.equal(failing.status, 200, 'the page still loads');
  assert.match(failing.body, /could not be checked just now/);
  const page = hqApplicationsPage([], { csrf: 'c', billingEnabled: false, offers: null, created: '', withdrawn: false, leads: { available: true, byApplication: new Map(), inLeads: 0, waiting: 0, since: '' } });
  assert.match(page, /colspan="15">No applications yet/);
});

test('the follow-up is the same command from the form and from the saved application, and is due the next working day', () => {
  const parsed = parseMhpApplication(new URLSearchParams(fields));
  assert.notEqual(parsed, 'honeypot');
  const fromForm = applicationCandidateFromForm(parsed as MhpApplication, { applicationId: APPLICATION, prospectId: PROSPECT }, Date.parse('2026-12-04T16:00:00.004Z'));
  const fromRecord = applicationCandidateFromRecord({ id: APPLICATION, name: 'Unit Applicant', email: 'unit.applicant@example.test', phone: '07700 900 222',
    location: 'Test Town', experience: 'None yet', door: 'Refer', hours: 'Under 5', objective: 'One referral in ninety days', obstacle: 'Time',
    support: 'Not sure yet', discuss: false, marketingConsent: false, source: 'live', status: 'received', createdAt: '2026-12-04T16:00:00.031Z' });
  assert.equal(applicationTaskDescription(fromForm), applicationTaskDescription(fromRecord));
  assert.equal(applicationTaskDue(fromForm.receivedAt), applicationTaskDue(fromRecord.receivedAt));
  const text = applicationTaskDescription(fromForm);
  assert.match(text, /Application ID: a2a40000-0000-4000-8000-000000000013/);
  assert.match(text, /\/hq\/applications#app-a2a40000-0000-4000-8000-000000000013/);
  assert.match(text, /Marketing emails: not given\. Contact them about their application only\./);
  assert.match(text, /Happy to discuss the application: No/);
  assert.ok(text.length <= 4_000);
  // Friday afternoon → Monday; Saturday and Sunday → Monday; late Sunday evening in BST is still Sunday in the UK.
  assert.equal(applicationTaskDue('2026-12-04T16:00:00Z'), '2026-12-07T12:00:00.000Z');
  assert.equal(applicationTaskDue('2026-12-05T09:00:00Z'), '2026-12-07T12:00:00.000Z');
  assert.equal(applicationTaskDue('2026-12-06T23:30:00Z'), '2026-12-07T12:00:00.000Z');
  assert.equal(applicationTaskDue('2026-06-07T23:30:00Z'), '2026-06-09T12:00:00.000Z', '00:30 BST Monday is Monday: due Tuesday');
  assert.equal(applicationTaskDue('2026-12-07T08:00:00Z'), '2026-12-08T12:00:00.000Z');
});

test('the handoff is off unless a valid start time is set; the hold-back list takes application IDs only', () => {
  assert.equal(mhpApplicationLeadSettings({}), null);
  assert.equal(mhpApplicationLeadSettings({ MHP_APPLICATION_LEADS_SINCE: '  ' }), null);
  assert.deepEqual(mhpApplicationLeadSettings({ MHP_APPLICATION_LEADS_SINCE: '2026-12-10T00:00:00Z' }), { since: '2026-12-10T00:00:00.000Z', skip: new Set() });
  const held = mhpApplicationLeadSettings({ MHP_APPLICATION_LEADS_SINCE: '2026-12-10T09:30:00+00:00', MHP_APPLICATION_LEADS_SKIP: ` ${APPLICATION.toUpperCase()} , ${PROSPECT}` });
  assert.deepEqual([...held!.skip], [APPLICATION, PROSPECT]);
  for (const since of ['yesterday', '2026-12-10', '2026-13-40T00:00:00Z']) assert.throws(() => mhpApplicationLeadSettings({ MHP_APPLICATION_LEADS_SINCE: since }));
  assert.throws(() => mhpApplicationLeadSettings({ MHP_APPLICATION_LEADS_SINCE: '2026-12-10T00:00:00Z', MHP_APPLICATION_LEADS_SKIP: 'someone@example.test' }));
});

test('afterApply never throws, waits for no one and copies nothing without a lead owner or before the start', async () => {
  let transactions = 0;
  const runner: CrmTransactionRunner = { run: async () => { transactions++; throw Object.assign(new Error('down'), { code: 'XX000' }); } };
  const logs: string[] = [];
  const scheduled: number[] = [];
  const application = parseMhpApplication(new URLSearchParams(fields)) as MhpApplication;
  const saved = { applicationId: APPLICATION, prospectId: PROSPECT };
  const unowned = new MhpApplicationLeadService({ transactions: runner, ownerUserId: null, since: '2026-01-01T00:00:00Z', log: line => logs.push(line) });
  unowned.afterApply(application, saved);
  unowned.afterApply(application, saved);
  assert.equal(transactions, 0);
  assert.equal(logs.length, 1, 'said once');
  const early = new MhpApplicationLeadService({ transactions: runner, ownerUserId: USER, since: '2099-01-01T00:00:00Z', log: line => logs.push(line) });
  early.afterApply(application, saved);
  const held = new MhpApplicationLeadService({ transactions: runner, ownerUserId: USER, since: '2026-01-01T00:00:00Z', skip: new Set([APPLICATION]), log: line => logs.push(line) });
  held.afterApply(application, saved);
  assert.equal(transactions, 0, 'before the start or held back: nothing runs');
  const failing = new MhpApplicationLeadService({ transactions: runner, ownerUserId: USER, since: '2026-01-01T00:00:00Z', log: line => logs.push(line),
    retryDelaysMs: [60_000], schedule: (_run, delay) => { scheduled.push(delay); } });
  assert.doesNotThrow(() => failing.afterApply(application, saved));
  await new Promise(resolve => setImmediate(resolve));
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(scheduled, [60_000], 'one retry scheduled');
  assert.ok(logs.some(line => line.includes('retrying in 60 s') && line.includes('(XX000)')));
  for (const line of logs) assert.ok(!/unit\.applicant|Unit Applicant|07700/i.test(line), 'no personal data in logs');
});
