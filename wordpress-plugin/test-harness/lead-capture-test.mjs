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
