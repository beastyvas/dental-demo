/**
 * "Have it call me": someone on nickbuilds.org asked the demo receptionist to
 * ring them right now. The CRM (api/inbound.js) has already checked and logged
 * their consent and applied the daily limits; this only places the one call.
 *
 * Off switch: DEMO_CALLS=off.
 */

import { toE164 } from './phone.js';

// The public demo line, (725) 209-2163. IDs, not secrets.
const ASSISTANT = () => process.env.DEMO_ASSISTANT_ID || '73ce919c-a2f9-420e-bb7f-323a79fdac69';
const PHONE     = () => process.env.DEMO_PHONE_NUMBER_ID || '0dfff038-1d22-4a49-a788-10c6b44a7f70';

// +1 numbers that aren't billed like a US call (Caribbean, premium rate).
const NOT_US = new Set(['900', '976', '242', '246', '264', '268', '284', '345', '441', '473', '649', '658',
  '664', '721', '758', '767', '784', '809', '829', '849', '868', '869', '876']);

/** E.164 when it's a US number we're willing to dial, else null. */
export function dialableUS(input) {
  const m = toE164(input)?.match(/^\+1([2-9]\d{2})[2-9]\d{6}$/);
  return m && !NOT_US.has(m[1]) ? m[0] : null;
}

// Read aloud by the AI, so only plain name characters get through.
const firstName = (name) => String(name ?? '').trim().split(/\s+/)[0].replace(/[^\p{L}'-]/gu, '').slice(0, 30);

export function demoCallBody({ phone, name }) {
  const first = firstName(name);
  return {
    name: 'Website: call me now',
    assistantId: ASSISTANT(),
    phoneNumberId: PHONE(),
    customer: { number: phone },
    assistantOverrides: {
      firstMessage: `Hi${first ? ` ${first}` : ''}, it's Arianna, the AI receptionist from NickBuilds. You just asked me to call, `
        + 'and this call may be recorded. Want to try me out? Pretend you\'re one of your own customers calling with a job. What\'s going on?',
      maxDurationSeconds: 300,
      voicemailDetection: { provider: 'vapi' }, // no voicemailMessage: hang up, never leave a recording
    },
  };
}

export async function placeDemoCall({ phone, name }, { place } = {}) {
  if (process.env.DEMO_CALLS === 'off') throw Object.assign(new Error('Demo calls are off'), { status: 503 });
  const to = dialableUS(phone);
  if (!to) throw Object.assign(new Error('Not a US number we can call'), { status: 400 });
  const call = await (place ?? (await import('./vapi.js')).createCall)(demoCallBody({ phone: to, name }));
  return { call_id: call?.id ?? null };
}
