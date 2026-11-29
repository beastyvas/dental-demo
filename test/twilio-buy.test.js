import { test } from 'node:test';
import assert from 'node:assert/strict';

process.env.TWILIO_ACCOUNT_SID = 'AC1';
process.env.TWILIO_AUTH_TOKEN = 'tok';
const { buyLocalNumber } = await import('../lib/twilio.js');

function stub(available) {
  const calls = [];
  globalThis.fetch = async (url, init) => {
    calls.push({ url: String(url), method: init?.method });
    const u = new URL(String(url));
    if (u.pathname.endsWith('/AvailablePhoneNumbers/US/Local.json')) {
      const key = u.searchParams.get('AreaCode') ?? `region:${u.searchParams.get('InRegion')}`;
      const nums = available[key] ?? [];
      return { ok: true, json: async () => ({ available_phone_numbers: nums.map((n) => ({ phone_number: n, friendly_name: n })) }) };
    }
    return { ok: true, json: async () => ({ sid: 'PN1', phone_number: '+1bought' }) };
  };
  return calls;
}

test('702 sold out → buys a 725 number', async () => {
  const calls = stub({ 702: [], 725: ['+17255550100'] });
  await buyLocalNumber('702', 'Test');
  const buy = calls.find((c) => c.method === 'POST');
  assert.ok(buy);
  assert.equal(calls.filter((c) => c.method === 'GET').length, 2);
});

test('both Vegas codes sold out → any Nevada number', async () => {
  const calls = stub({ 702: [], 725: [], 'region:NV': ['+17755550100'] });
  await buyLocalNumber('702');
  assert.ok(calls.some((c) => c.url.includes('InRegion=NV')));
  assert.ok(calls.some((c) => c.method === 'POST'));
});

test('nothing anywhere → clear error, nothing bought', async () => {
  const calls = stub({});
  await assert.rejects(buyLocalNumber('702'), /702 or 725/);
  assert.ok(!calls.some((c) => c.method === 'POST'));
});
