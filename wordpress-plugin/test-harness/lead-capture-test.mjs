import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import test from 'node:test';

const url = process.env.WP_E2E_BASE || 'http://127.0.0.1:9400';
const token = process.env.WP_E2E_TOKEN || 'harness-token-0123456789';
const path = '/api/integrations/wordpress/lead-intake/v1';
const key = 'local-wordpress-lead-capture-test-key';
async function action(body) {
  const response = await fetch(`${url}/?rest_route=/r72test/v1/lead-capture`, {
    method: 'POST', headers: { 'content-type': 'application/json', 'x-test-token': token },
    body: JSON.stringify(body),
  });
  assert.equal(response.status, 200, await response.clone().text());
  return response.json();
}

test('captures just the mapped Thrive enquiry before delivery and retains it until a signed replay succeeds', async () => {
  const applicant = { name: 'Test Applicant', email: 'pilot@example.test', phone: 'call me by email' };
  const form = { payload: JSON.stringify({ form: 'mentoring-1', fields: applicant }) };
  const wrongForm = { payload: JSON.stringify({ form: 'interest', fields: applicant }) };
  const wrongAddress = { payload: JSON.stringify({ form: 'mentoring-1', fields: { ...applicant, email: 'other@example.test' } }) };
  const settings = { enabled: true, form_path: 'payload.form', form_id: 'mentoring-1', email_path: 'payload.fields.email',
    name_path: 'payload.fields.name', phone_path: 'payload.fields.phone', pilot_email: 'pilot@example.test' };
  const disabled = await action({ submissions: [form] });
  assert.deepEqual(disabled.counts, []);
  const saved = await action({ settings, key, submissions: [wrongForm, wrongAddress, form, form] });
  assert.equal(saved.saved, true);
  assert.equal(saved.save_failed, false);
  assert.equal(Number(saved.counts.pending), 1);
  assert.equal(saved.rows.length, 1);
  const event = JSON.parse(saved.rows[0].body);
  assert.deepEqual(event.lead, applicant);
  assert.equal(event.formId, settings.form_id);

  const failed = await action({ delivery: 'timeout' });
  assert.deepEqual(failed.rows, [{ body: saved.rows[0].body, status: 'pending', last_error: 'transport_error' }]);
  const review = await action({ delivery: 'needs_review' });
  assert.equal(review.rows[0].status, 'review');
  assert.equal(review.rows[0].body, saved.rows[0].body);
  const retried = await action({ retry: true });
  assert.equal(retried.rows[0].status, 'pending');
  const delivered = await action({ delivery: 'accepted' });
  assert.deepEqual(delivered.rows, [{ body: '', status: 'delivered', last_error: '' }]);
  for (const state of [failed, review, delivered]) {
    assert.equal(state.requests.length, 1);
    const { body, headers } = state.requests[0];
    assert.equal(body, saved.rows[0].body);
    assert.equal(headers['X-R72-Lead-Signature'], createHmac('sha256', key).update(`${headers['X-R72-Lead-Timestamp']}\nPOST\n${path}\n${body}`).digest('hex'));
  }
  assert.deepEqual((await action({ delivery: 'accepted' })).requests, []);
});

test('the public formatter is opt-in and its settings contain no pilot address or signing key', async () => {
  const settings = { enabled: false, form_path: 'form_identifier', form_id: 'mentoring-1', email_path: 'email',
    name_path: 'name', phone_path: 'mapping_text_591', pilot_email: 'pilot@example.test', phone_format_element: 'lg-mentoring' };
  const html = async () => (await fetch(url)).text();
  assert.doesNotMatch(await html(), /thrive-phone-format\.js/);
  assert.equal((await action({ settings: { ...settings, phone_path: 'payload.phone' } })).saved, false);
  assert.equal((await action({ settings })).saved, true);
  const formattedPage = await html();
  assert.match(formattedPage, /thrive-phone-format\.js/);
  assert.match(formattedPage, /window\.r72pubPhoneFormat = \{"elementId":"lg-mentoring","fieldName":"mapping_text_591"\}/);
  assert.ok(!formattedPage.includes(settings.pilot_email));
  assert.ok(!formattedPage.includes(key));
  assert.equal((await action({ settings: { ...settings, phone_format_element: '' } })).saved, true);
  assert.doesNotMatch(await html(), /thrive-phone-format\.js/);
});

test('the first-party webhook saves before acknowledging and retries with the same signed enquiry', async () => {
  const settings = { enabled: true, mode: 'webhook', form_id: 'mentoring-native', form_path: '', email_path: '',
    name_path: '', phone_path: '', pilot_email: 'native-pilot@example.test' };
  const siteId = (await action({})).site_id;
  const webhookKey = createHmac('sha256', key).update(`r72pub:thrive-webhook:v1:${siteId}:${settings.form_id}`).digest('hex');
  const applicant = { email: settings.pilot_email, name: 'Native Test', phone: 'please email me' };
  const post = (body, header = webhookKey, form = settings.form_id) => fetch(`${url}/?rest_route=/r72pub/v1/thrive-leads/${form}`, {
    method: 'POST', headers: { 'content-type': 'application/json', 'x-r72-thrive-key': header }, body: JSON.stringify(body),
  });

  assert.equal((await post(applicant)).status, 404);
  assert.equal((await action({ settings, key })).saved, true);
  assert.equal((await post(applicant, key)).status, 401);
  assert.equal((await post(applicant, webhookKey, 'different-form')).status, 404);
  assert.equal((await post({ ...applicant, email: 'other@example.test' })).status, 422);
  assert.equal((await post({ ...applicant, name: 'x'.repeat(8193) })).status, 413);

  assert.equal((await action({ settings: { ...settings, form_path: 'form_identifier', email_path: 'email', name_path: 'name', phone_path: 'phone' } })).saved, true);
  const legacy = { form_identifier: settings.form_id, ...applicant };
  assert.equal(Number((await action({ submissions: [legacy] })).counts.pending ?? 0), 0);
  const submitted = await post(applicant);
  assert.equal(submitted.status, 200);
  assert.deepEqual(await submitted.json(), { status: 'queued' });
  assert.equal((await post(applicant)).status, 200);
  const queued = await action({});
  assert.equal(Number(queued.counts.pending), 1);
  const row = queued.rows.find(item => item.status === 'pending');
  assert.deepEqual(JSON.parse(row.body).lead, applicant);

  const failed = await action({ delivery: 'timeout' });
  assert.equal(failed.rows.find(item => item.status === 'pending').body, row.body);
  const accepted = await action({ delivery: 'accepted' });
  assert.equal(Number(accepted.counts.pending ?? 0), 0);
  assert.equal(Number(accepted.counts.delivered), Number(queued.counts.delivered) + 1);
  for (const current of [failed, accepted]) {
    assert.equal(current.requests.length, 1);
    const { body, headers } = current.requests[0];
    assert.equal(body, row.body);
    assert.equal(headers['X-R72-Lead-Signature'], createHmac('sha256', key).update(`${headers['X-R72-Lead-Timestamp']}\nPOST\n${path}\n${body}`).digest('hex'));
  }
});

test('Mentoring and capital-partner webhooks maintain separate keys, pilot scopes and queues', async () => {
  const settings = { enabled: true, mode: 'webhook', form_id: 'mentoring-native', form_path: '', email_path: '',
    name_path: '', phone_path: '', pilot_email: '', secondary_form_id: 'capital-partner', secondary_pilot_email: 'capital@example.test' };
  const siteId = (await action({})).site_id;
  const formKey = formId => createHmac('sha256', key).update(`r72pub:thrive-webhook:v1:${siteId}:${formId}`).digest('hex');
  const applicant = { email: settings.secondary_pilot_email, name: 'Two enquiries', phone: '' };
  const post = (formId, header = formKey(formId), body = applicant) => fetch(`${url}/?rest_route=/r72pub/v1/thrive-leads/${formId}`, {
    method: 'POST', headers: { 'content-type': 'application/json', 'x-r72-thrive-key': header }, body: JSON.stringify(body),
  });

  assert.equal((await action({ settings: { ...settings, secondary_form_id: settings.form_id } })).saved, false);
  assert.equal((await post(settings.secondary_form_id)).status, 404);
  assert.equal((await action({ settings })).saved, true);
  assert.equal((await post(settings.secondary_form_id, formKey(settings.form_id))).status, 401);
  assert.equal((await post(settings.secondary_form_id, formKey(settings.secondary_form_id), { ...applicant, email: 'outside-pilot@example.test' })).status, 422);
  for (const formId of [settings.form_id, settings.secondary_form_id, settings.secondary_form_id]) {
    assert.equal((await post(formId)).status, 200);
  }
  const queued = (await action({})).rows.filter(row => row.status === 'pending').map(row => JSON.parse(row.body));
  assert.deepEqual(queued.map(event => event.formId).sort(), [settings.secondary_form_id, settings.form_id].sort());
  assert.ok(queued.every(event => event.lead.email === applicant.email && event.lead.phone === ''));
  const capital = queued.find(event => event.formId === settings.secondary_form_id);

  assert.equal((await action({ settings: { ...settings, secondary_form_id: '' } })).saved, true);
  assert.equal((await post(settings.secondary_form_id)).status, 404);
  const primaryOnly = await action({ delivery: 'accepted' });
  assert.deepEqual(primaryOnly.requests.map(request => JSON.parse(request.body).formId), [settings.form_id]);
  assert.equal(Number(primaryOnly.counts.pending), 1);

  assert.equal((await action({ settings })).saved, true);
  const review = await action({ delivery: 'needs_review' });
  assert.equal(JSON.parse(review.requests[0].body).eventId, capital.eventId);
  assert.equal(Number(review.counts.review), 1);
  assert.equal((await action({ settings: { ...settings, secondary_pilot_email: 'other@example.test' } })).saved, true);
  assert.equal(Number((await action({ retry: true })).counts.review), 1);
  assert.equal((await action({ settings })).saved, true);
  assert.equal(Number((await action({ retry: true })).counts.pending), 1);
  const delivered = await action({ delivery: 'accepted' });
  assert.deepEqual(delivered.requests.map(request => JSON.parse(request.body).eventId), [capital.eventId]);
  assert.equal(Number(delivered.counts.pending ?? 0), 0);
});
