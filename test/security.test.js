import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isValidVapiSecret } from '../lib/vapi.js';

test('vapi secret: rejects everything when VAPI_WEBHOOK_SECRET is unset (fail closed)', () => {
  assert.equal(isValidVapiSecret(undefined, undefined), false);
  assert.equal(isValidVapiSecret('', ''), false);
  assert.equal(isValidVapiSecret('anything', undefined), false);
});

test('vapi secret: accepts only an exact match', () => {
  assert.equal(isValidVapiSecret('shh', 'shh'), true);
  assert.equal(isValidVapiSecret('shh!', 'shh'), false);
  assert.equal(isValidVapiSecret('sh', 'shh'), false);
  assert.equal(isValidVapiSecret(['shh'], 'shh'), false);
});
