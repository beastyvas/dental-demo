import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { renderPrompt, renderFirstMessage, TRADES } from '../lib/prompt.js';

const base = JSON.parse(readFileSync(new URL('../clients/example.json', import.meta.url)));

test('ships the launch trades plus dental', () => {
  assert.deepEqual([...TRADES].sort(), ['dental', 'emergency-trade', 'hvac', 'remodel', 'roofing']);
});

for (const trade of ['hvac', 'roofing', 'remodel', 'emergency-trade']) {
  test(`${trade}: renders fully, discloses AI, never hides it`, () => {
    const p = renderPrompt({ ...base, trade });
    assert.doesNotMatch(p, /\{\{\w+\}\}/, 'unfilled placeholder');
    assert.match(p, /never claim to be human/);
    assert.doesNotMatch(p, /never say you('re| are) an AI|real human receptionist/i);
    for (const tool of ['checkOfficeHours', 'checkAvailability', 'bookAppointment', 'addToWaitlist', 'sendEmergencyAlert']) {
      assert.match(p, new RegExp(tool), `mentions ${tool}`);
    }
  });
}

test('first message carries AI + recording disclosure', () => {
  const m = renderFirstMessage(base);
  assert.match(m, /an AI assistant/);
  assert.match(m, /this call may be recorded/);
});

test('no transfer number → no transferCall instructions', () => {
  const p = renderPrompt({ ...base, transfer_phone: null });
  assert.doesNotMatch(p, /use \*\*transferCall\*\*/);
  assert.match(p, /can't transfer calls/);
});

test('service fee flows into pricing answers', () => {
  assert.match(renderPrompt(base), /\$89, waived/);
  assert.doesNotMatch(renderPrompt({ ...base, service_fee: null }), /\$89/);
});

const dentist = { ...base, trade: 'dental', business_name: 'Test Dental', owner_name: 'Dr. Test', main_phone: '702-555-0100', transfer_phone: null };

test('dental: takes requests, never books, sends medical emergencies to 911 first', () => {
  const p = renderPrompt(dentist);
  assert.doesNotMatch(p, /\{\{\w+\}\}/, 'unfilled placeholder');
  assert.match(p, /\{\{"now" \| date/, 'keeps the live date for Vapi to fill');
  assert.match(p, /never claim to be human/);
  assert.match(p, /cannot book/);
  assert.match(p, /call 911/);
  assert.doesNotMatch(p, /bookAppointment|checkAvailability/);
  assert.doesNotMatch(p, /on a job|crew|service address/i);
  assert.ok(p.indexOf('911') < p.indexOf('APPOINTMENT REQUESTS'));
});

test('dental: asks for the last name to be spelled, except on urgent calls', () => {
  const p = renderPrompt(dentist);
  assert.match(p, /Could you spell the last name for me\?/);
  assert.match(p, /Never ask an urgent caller \(section 1 or 2\) to spell anything/);
  assert.match(p, /put the spelled name in last_name_spelled/);
  assert.doesNotMatch(p, /within one business day/);
});

test('dental: reads phone numbers in groups, confirms before alerting, works silently', () => {
  const p = renderPrompt(dentist);
  assert.match(p, /seven zero two, five five five, zero one four three/);
  assert.match(p, /wait for them to say it's right/);
  assert.match(p, /Work silently/);
  assert.doesNotMatch(p, /checkOfficeHours/);
  assert.match(p, /holiday schedule/);
  assert.match(p, /from the time under TODAY/);
});
