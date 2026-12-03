import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runInNewContext } from 'node:vm';

const script = readFileSync(new URL('../relaunch72-publisher/assets/thrive-phone-format.js', import.meta.url), 'utf8');
const elementId = 'lg-mentoring';
const fieldName = 'mapping_text_591';

class Element {
  closest() { return this; }
}

class Form extends Element {
  constructor(id, value) {
    super();
    this.id = id;
    this.input = new Input(this, value);
    this.elements = { namedItem: name => name === fieldName ? this.input : null };
  }
}

class Input extends Element {
  constructor(form, value) {
    super();
    this.form = form;
    this.value = value;
  }
}

function runFormat(form, eventName, event) {
  const listeners = new Map();
  const document = { addEventListener(name, listener, capture) {
    assert.equal(capture, true);
    listeners.set(name, listener);
  } };
  runInNewContext(script, { document, window: { r72pubPhoneFormat: { elementId, fieldName } }, Element,
    HTMLInputElement: Input, HTMLFormElement: Form });
  listeners.get(eventName)(event);
  return form.input.value;
}

test('Thrive Apply gets the normalised value before its own click handler', () => {
  for (const input of ['07700 900123', '+44 (0)7700 900123', '0044‑7700‑900123', '＋４４ ７７００ ９００１２３']) {
    const form = new Form(elementId, input);
    const button = new Element();
    button.closest = () => form;
    assert.equal(runFormat(form, 'click', { target: button }), '+447700900123', input);
  }
});

test('Enter and native submit handle international numbers and keep other forms and unparseable input intact', () => {
  const international = new Form(elementId, '0033 6 12 34 56 78');
  assert.equal(runFormat(international, 'keydown', { key: 'Enter', target: international.input }), '+33612345678');
  const other = new Form('lg-other', '07700 900123');
  assert.equal(runFormat(other, 'submit', { target: other }), '07700 900123');
  for (const input of ['', 'please email me', '07700 900123 ext 3']) {
    const form = new Form(elementId, input);
    assert.equal(runFormat(form, 'submit', { target: form }), input);
  }
});
