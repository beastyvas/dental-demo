import { test } from 'node:test';
import assert from 'node:assert/strict';
import { dialableUS, demoCallBody, placeDemoCall } from '../lib/demoCall.js';

test('only dials ordinary US numbers', () => {
  assert.equal(dialableUS('(702) 555-0101'), '+17025550101');
  for (const bad of ['', '555-0101', '+442071234567', '(900) 555-0101', '(876) 555-0101', '(102) 555-0101']) {
    assert.equal(dialableUS(bad), null, bad);
  }
});

test('says it is an AI, why it is calling and that it may record, and leaves no voicemail', () => {
  const b = demoCallBody({ phone: '+17025550101', name: 'Mike <b>Ruiz' });
  const o = b.assistantOverrides;
  assert.match(o.firstMessage, /^Hi Mike, .*AI receptionist from NickBuilds\. You just asked me to call, and this call may be recorded/);
  assert.match(demoCallBody({ phone: '+17025550101' }).assistantOverrides.firstMessage, /^Hi, it's Arianna/);
  assert.equal(o.voicemailMessage, undefined);
  assert.ok(o.maxDurationSeconds <= 300);
});

test('places one call; bad numbers and the off switch never reach Vapi', async () => {
  const placed = [];
  const place = async (b) => { placed.push(b); return { id: 'call_1' }; };
  assert.deepEqual(await placeDemoCall({ phone: '7025550101', name: 'Mike' }, { place }), { call_id: 'call_1' });
  assert.equal(placed[0].customer.number, '+17025550101');
  await assert.rejects(placeDemoCall({ phone: '911' }, { place }), { status: 400 });
  process.env.DEMO_CALLS = 'off';
  await assert.rejects(placeDemoCall({ phone: '7025550101' }, { place }), { status: 503 });
  delete process.env.DEMO_CALLS;
  assert.equal(placed.length, 1);
});
