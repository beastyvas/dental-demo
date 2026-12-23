// Run with: node --test --experimental-test-module-mocks test/emergency.test.js
// The agent repeats this tool's result to callers, so it must never claim an
// alert went out when it didn't.
import { test, mock } from 'node:test';
import assert from 'node:assert/strict';

let client;
let smsFails = false;
const sent = [];
mock.module('../lib/clients.js', { namedExports: { getClientByAgentId: async () => client } });
mock.module('../lib/vapi.js', { namedExports: { verifyVapiRequest: () => true } });
mock.module('../lib/sms.js', {
  namedExports: { sendSMS: async (to) => { if (smsFails) throw new Error('down'); sent.push(to); } },
});
const { default: handler } = await import('../lib/handlers/emergency.js');

async function call() {
  let out;
  const res = { status: () => res, json: (b) => { out = b; return res; } };
  await handler({ method: 'POST', body: { message: { call: { assistantId: 'a' }, toolCalls: [{ id: 't1', function: {
    arguments: { patient_name: 'Pat', phone: '7025550100', emergency_description: 'broken tooth' } } }] } } }, res);
  return out.results[0].result;
}

test('says alerted only when the text went out', async () => {
  client = { business_name: 'Test Dental', owner_phone: '+17025550101' };
  assert.match(await call(), /has been alerted/);
  assert.deepEqual(sent, ['+17025550101']);
  smsFails = true;
  assert.match(await call(), /^NOT SENT/);
});

test('says NOT SENT when no alert phone is set up', async () => {
  delete process.env.DOCTOR_EMERGENCY_PHONE;
  client = { business_name: 'Test Dental' };
  assert.match(await call(), /^NOT SENT/);
});
