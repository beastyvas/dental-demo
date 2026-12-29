// Strict booking for offices that set times aside for the AI (lib/booking.js).
import { test, mock, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { createFakeDb } from './fake-db.js';

let db; let failInsert = false;
const proxy = { from: (t) => db.supabase.from(t) };
mock.module('../lib/supabase.js', {
  namedExports: {
    supabase: proxy,
    insertTolerant: async (t, row) => (failInsert ? { error: { message: 'down' } } : proxy.from(t).insert([row])),
  },
});

const { privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048, privateKeyEncoding: { type: 'pkcs8', format: 'pem' }, publicKeyEncoding: { type: 'spki', format: 'pem' } });
Object.assign(process.env, {
  VAPI_WEBHOOK_SECRET: 'shh', TEXTBELT_API_KEY: 'tb', ADMIN_ALERT_PHONE: '+17025550000',
  RESEND_API_KEY: 're', RESEND_FROM: 'Nick <nick@agency.example>',
  GOOGLE_SERVICE_ACCOUNT_KEY: JSON.stringify({ client_email: 'svc@x.example', private_key: privateKey }),
});
delete process.env.TWILIO_ACCOUNT_SID;

let cal; const texts = []; const emails = [];
globalThis.fetch = async (url, init = {}) => {
  const u = String(url); const ok = (b, s = 200) => new Response(JSON.stringify(b), { status: s });
  if (u.includes('oauth2')) return ok({ access_token: 't', expires_in: 3600 });
  if (u.includes('/freeBusy')) {
    if (cal.readDown) return ok({}, 500);
    const id = JSON.parse(init.body).items[0].id;
    return ok({ calendars: { [id]: { busy: cal.events.map((e) => ({ start: e.start, end: e.end })) } } });
  }
  if (init.method === 'DELETE') { cal.events.pop(); return new Response(null, { status: 204 }); }
  if (u.includes('/events')) {
    if (cal.writeDown) return ok({}, 403);
    const b = JSON.parse(init.body);
    cal.events.push({ start: `${b.start.dateTime}-08:00`, end: `${b.end.dateTime}-08:00`, ...{ summary: b.summary, description: b.description } });
    return ok({ id: `ev${cal.events.length}` });
  }
  if (u.includes('textbelt')) {
    const p = Object.fromEntries(new URLSearchParams(init.body));
    if (cal.textsDown) return ok({ success: false, error: 'Out of quota' });
    texts.push(p); return ok({ success: true, textId: '1', quotaRemaining: 9 });
  }
  if (u.includes('resend')) { emails.push(JSON.parse(init.body)); return ok({ id: 'e' }); }
  throw new Error(`unexpected fetch ${u}`);
};

const { default: tools } = await import('../api/tools/[tool].js');
const { handleEndOfCall } = await import('../api/vapi/events.js');
const { strictSlots, bookingFor, bookingProblems } = await import('../lib/booking.js');
const { renderPrompt } = await import('../lib/prompt.js');
const { assistantBody, validateConfig } = await import('../lib/provision.js');

// Mon Jan 4 2027, 9:00 AM in Las Vegas. Tue Jan 5 and Thu Jan 7 have times set aside.
const NOW = Date.parse('2027-01-04T17:00:00Z');
const BOOKING = { enabled: true, hours: { tue: [['09:00', '11:00'], ['14:00', '15:00']], thu: [['10:00', '11:00']] }, min_notice_hours: 12 };
const CLIENT = {
  id: 'c1', slug: 'test-dental', business_name: 'Test Dental', trade: 'dental', agent_id: 'asst_1', active: true, status: 'live',
  owner_phone: '+17025550101', timezone: 'America/Los_Angeles', calendar_id: 'cal@x.example', twilio_number: null,
  automation: { reminder_offsets_min: [] }, config: { main_phone: '702-555-0100', booking: BOOKING },
};

beforeEach(() => {
  mock.timers.reset(); mock.timers.enable({ apis: ['Date'], now: NOW });
  db = createFakeDb({ clients: [structuredClone(CLIENT)] });
  cal = { events: [] }; texts.length = 0; emails.length = 0; failInsert = false;
});

const res = () => { const r = { statusCode: 200 }; r.status = (c) => { r.statusCode = c; return r; }; r.json = (b) => { r.body = b; return r; }; r.setHeader = () => {}; return r; };
async function call(tool, args, callId = 'call_1') {
  const r = res();
  await tools({ method: 'POST', query: { tool }, headers: { 'x-vapi-secret': 'shh' },
    body: { message: { call: { id: callId, assistantId: 'asst_1' }, toolCalls: [{ id: 't', function: { arguments: args } }] } } }, r);
  assert.equal(r.statusCode, 200, JSON.stringify(r.body));
  return JSON.parse(r.body.results[0].result);
}
const VISIT = { customer_name: 'Jane Doe', phone: '702-555-3333', service: 'Cleaning', appointment_date: '2027-01-05', appointment_time: '2:00 PM', notes: 'New patient, Cigna' };

test('only times the office set aside are offered, minus what is busy', async () => {
  cal.events.push({ start: '2027-01-05T09:00:00-08:00', end: '2027-01-05T10:00:00-08:00' });
  const out = await call('calendar-availability', { date: '2027-01-05' });
  assert.deepEqual(out.open_times, ['10:00 AM', '2:00 PM']);
  const wed = await call('calendar-availability', { date: '2027-01-06' });
  assert.deepEqual(wed.open_times, []);
  assert.equal(wed.next_open_days[0].date, '2027-01-07');
});

test('short notice, closed dates and far-off dates are left out', () => {
  const b = bookingFor({ config: { booking: { ...BOOKING, min_notice_hours: 24, closed_dates: ['2027-01-07'] } } });
  const on = (dateStr) => strictSlots({ booking: b, dateStr, busy: [], tz: 'America/Los_Angeles', nowMs: NOW }).map((s) => s.label);
  assert.deepEqual(on('2027-01-05'), ['9:00 AM', '10:00 AM', '2:00 PM']);
  assert.deepEqual(on('2027-01-07'), []);
  assert.deepEqual(on('2027-06-01'), []);
});

test('a booking lands on the calendar and the dashboard, and patients get no automatic texts', async () => {
  const out = await call('calendar-book', VISIT);
  assert.equal(out.booked, true);
  assert.equal(cal.events.length, 1);
  assert.doesNotMatch(cal.events[0].description, /Cigna/);
  assert.match(db.tables.waitlist[0].notes, /^BOOKED .*Cigna/);
  assert.equal(db.tables.client_leads[0].status, 'booked');
  assert.equal(db.tables.followups?.length ?? 0, 0);
  assert.equal(texts.length, 0);
});

test('a time outside what was set aside, or already taken, is not booked', async () => {
  const odd = await call('calendar-book', { ...VISIT, appointment_time: '4:00 PM' });
  assert.equal(odd.booked, false);
  assert.deepEqual(odd.open_times_that_day, ['9:00 AM', '10:00 AM', '2:00 PM']);
  await call('calendar-book', VISIT);
  const taken = await call('calendar-book', { ...VISIT, customer_name: 'Bob' }, 'call_2');
  assert.equal(taken.booked, false);
  assert.equal(cal.events.length, 1);
  assert.equal(db.tables.waitlist.length, 1);
});

test('the same booking sent twice is booked once', async () => {
  await call('calendar-book', VISIT);
  assert.equal((await call('calendar-book', VISIT)).booked, true);
  assert.equal(cal.events.length, 1);
});

test("if the calendar can't be read or written, nothing is booked and NickBuilds is told", async () => {
  cal.readDown = true;
  assert.equal((await call('calendar-availability', { date: '2027-01-05' })).can_book, false);
  const out = await call('calendar-book', VISIT);
  assert.equal(out.booked, false);
  assert.match(out.message, /addToWaitlist/);
  cal.readDown = false; cal.writeDown = true;
  assert.equal((await call('calendar-book', VISIT)).booked, false);
  assert.equal(db.tables.waitlist?.length ?? 0, 0);
  assert.equal(texts.length, 2);
  for (const t of texts) { assert.equal(t.phone, '+17025550000'); assert.doesNotMatch(t.message, /Jane|3333/); }
});

test("a booking the dashboard can't save comes back off the calendar", async () => {
  failInsert = true;
  assert.equal((await call('calendar-book', VISIT)).booked, false);
  assert.equal(cal.events.length, 0);
});

const report = (over = {}) => ({ type: 'end-of-call-report', endedReason: 'customer-ended-call', durationSeconds: 90,
  call: { id: 'call_1', assistantId: 'asst_1' }, customer: { number: '+17025550100' },
  analysis: { summary: 'Jane booked a cleaning.', structuredData: { caller_name: 'Jane Doe', need: 'cleaning' } },
  artifact: { messages: [{ toolCalls: [{ function: { name: 'bookAppointment' } }] }] }, ...over });

test("the office's text says when, and shows the caller's number, not the office's own", async () => {
  await call('calendar-book', VISIT);
  const out = await handleEndOfCall(report());
  assert.equal(out.outcome, 'booked');
  assert.equal(texts[0].phone, '+17025550101');
  assert.match(texts[0].message, /APPOINTMENT/);
  assert.match(texts[0].message, /When: Tuesday, January 5 at 2:00 PM/);
  assert.match(texts[0].message, /\(702\) 555-3333/);
  assert.match(texts[0].message, /add it to your schedule/);
  assert.equal(db.tables.client_leads.length, 1);
});

test('a booking that was turned down is not reported as booked', async () => {
  const out = await handleEndOfCall(report());
  assert.notEqual(out.outcome, 'booked');
});

test('a dropped call never texts the office line back', async () => {
  const out = await handleEndOfCall(report({ durationSeconds: 8, analysis: {}, artifact: {} }));
  assert.equal(out.textedBack, false);
});

test("if texts are down, NickBuilds gets an email without the patient's details", async () => {
  cal.textsDown = true;
  await call('calendar-book', VISIT);
  const out = await handleEndOfCall(report());
  assert.equal(out.ownerNotified, false);
  assert.deepEqual(emails[0].to, ['nick@agency.example']);
  assert.doesNotMatch(emails[0].text, /Jane|3333|cleaning/i);
});

const cfg = { slug: 'd', business_name: 'Test Dental', trade: 'dental', agent_name: 'Jessica', owner_name: 'Dr. Test', owner_phone: '702-555-0101', main_phone: '702-555-0100', transfer_phone: null };

test('switching booking on needs a calendar and set-aside times', () => {
  assert.equal(bookingProblems(cfg).length, 0);
  assert.equal(validateConfig({ ...cfg, booking: { enabled: true } }).length, 2);
  assert.match(validateConfig({ ...cfg, calendar_id: 'a', booking: { enabled: true, hours: { tue: ['09:00', '11:00'] } } })[0], /must look like/);
  assert.deepEqual(validateConfig({ ...cfg, calendar_id: 'a', booking: BOOKING }), []);
});

test('the dental script and tools switch between requests and booking', () => {
  const on = { ...cfg, calendar_id: 'a', booking: BOOKING };
  const p = renderPrompt(on);
  assert.doesNotMatch(p, /\{\{\w+\}\}/);
  assert.doesNotMatch(p, /cannot book/);
  assert.match(p, /cleanings and checkups, new patient exams/);
  assert.match(p, /unless bookAppointment returned booked true/);
  assert.ok(p.indexOf('call 911') < p.indexOf('## 3. APPOINTMENTS'));
  const names = (c) => assistantBody(c, { model: {} }, { baseUrl: 'https://rx.example', secret: 's' }).model.tools.map((t) => t.function.name).sort();
  assert.deepEqual(names(on), ['addToWaitlist', 'bookAppointment', 'checkAvailability', 'sendEmergencyAlert']);
  assert.deepEqual(names(cfg), ['addToWaitlist', 'sendEmergencyAlert']);
});
