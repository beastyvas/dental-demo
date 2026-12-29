/**
 * Strict booking, for offices whose real schedule we can't see (dental).
 *
 * The office sets aside times for the AI in clients.config.booking and shares
 * a calendar. The AI may only book inside those times, only when the calendar
 * was actually read, and only when the event was actually written. Anything
 * else becomes a request for the front desk to confirm.
 *
 *   config.booking = {
 *     enabled: true,
 *     hours: { tue: [['09:00','11:00'], ['14:00','15:00']], ... },  // required
 *     visit_minutes: 60, min_notice_hours: 24, max_days: 60,
 *     closed_dates: ['2027-01-18'],
 *     visits: ['cleanings and checkups', 'new patient exams'],
 *   }
 */

import { openSlots, zonedToUtcMs, dayKey } from './slots.js';
import { getBusy } from './googleCalendar.js';
import { TIMEZONE } from './timezone.js';

const HOUR_MS = 3600_000;
const DAY_KEYS = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'];
const isSpan = (s) => Array.isArray(s) && s.length === 2 && s.every((t) => /^\d{2}:\d{2}$/.test(t)) && s[0] < s[1];

/** The booking settings with defaults filled in, or null when strict booking is off. */
export function bookingFor(source) {
  const b = source?.config?.booking ?? source?.booking;
  if (!b?.enabled) return null;
  return {
    ...b,
    hours: b.hours ?? {},
    visit_minutes: Number(b.visit_minutes) > 0 ? Number(b.visit_minutes) : 60,
    min_notice_hours: Number(b.min_notice_hours) >= 0 ? Number(b.min_notice_hours) : 24,
    max_days: Number(b.max_days) > 0 ? Number(b.max_days) : 60,
    closed_dates: b.closed_dates ?? [],
    visits: b.visits?.length ? b.visits : ['cleanings and checkups', 'new patient exams'],
  };
}

/** What's missing before booking can be switched on ([] = ready). */
export function bookingProblems(cfg) {
  const b = bookingFor(cfg);
  if (!b) return [];
  const problems = [];
  if (!cfg.calendar_id) problems.push('booking needs a "calendar_id"');
  const spans = DAY_KEYS.flatMap((d) => b.hours[d] ?? []);
  if (!spans.length) problems.push('booking needs "hours": the times the office sets aside');
  else if (!spans.every(isSpan)) problems.push('booking "hours" must look like { "tue": [["09:00","11:00"]] }');
  return problems;
}

export const addDays = (dateStr, n) =>
  new Date(Date.parse(`${dateStr}T12:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

export const todayIn = (tz, nowMs = Date.now()) =>
  new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(nowMs));

/** Bookable starts on one day, given what's busy. Pure. */
export function strictSlots({ booking, dateStr, busy, tz, nowMs = Date.now() }) {
  if (booking.closed_dates.includes(dateStr)) return [];
  const earliest = nowMs + booking.min_notice_hours * HOUR_MS;
  const latest = nowMs + booking.max_days * 24 * HOUR_MS;
  const key = dayKey(dateStr);
  return (booking.hours[key] ?? [])
    .flatMap((span) => openSlots({
      dateStr, hours: { [key]: span }, busy, tz, nowMs,
      durationMinutes: booking.visit_minutes, stepMinutes: booking.visit_minutes,
    }))
    .filter((s) => s.startMs >= earliest && s.startMs <= latest);
}

/**
 * Open times from `fromDate` on: that day, plus the next days that have any.
 * Returns { ok, onDate: slots, next: [{ dateStr, slots }] }, or { ok: false }
 * when the calendar couldn't be read, in which case nothing may be booked.
 */
export async function findOpenings(client, booking, fromDate, { nowMs = Date.now(), searchDays = 21, maxNext = 3 } = {}) {
  const tz = client.timezone ?? TIMEZONE;
  const today = todayIn(tz, nowMs);
  const start = fromDate < today ? today : fromDate;
  const fromMs = zonedToUtcMs(start, 0, 0, tz);
  const fb = await getBusy({ calendarId: client.calendar_id, fromMs, toMs: zonedToUtcMs(addDays(start, searchDays + 1), 0, 0, tz) });
  if (!fb.ok) return { ok: false, error: fb.error };
  const slotsOn = (dateStr) => strictSlots({ booking, dateStr, busy: fb.busy, tz, nowMs });
  const next = [];
  for (let i = 1; i <= searchDays && next.length < maxNext; i++) {
    const dateStr = addDays(start, i);
    const slots = slotsOn(dateStr);
    if (slots.length) next.push({ dateStr, slots });
  }
  return { ok: true, onDate: fromDate < today ? [] : slotsOn(start), next };
}
