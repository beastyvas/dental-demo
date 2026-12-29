/**
 * POST /api/calendar/book
 * Vapi tool: `bookAppointment`
 *
 * Books a service appointment:
 *   1. Best-effort: creates a Google Calendar event on the client's calendar.
 *   2. Always: logs the booking to the waitlist table so it appears on the
 *      client's dashboard.
 *
 * Calendar sync failures (missing credentials, bad calendar_id, API errors)
 * are logged but never block the dashboard booking or the response to Vapi.
 *
 * Clients with config.booking (lib/booking.js) are strict instead: the time must
 * be one the office set aside, and if the calendar can't be read or written
 * nothing is booked and the AI takes a request.
 */

import { insertTolerant, supabase } from '../supabase.js';
import { verifyVapiRequest }    from '../vapi.js';
import { getClientByAgentId }   from '../clients.js';
import { TIMEZONE }             from '../timezone.js';
import { createCalendarEvent, deleteCalendarEvent, getBusy } from '../googleCalendar.js';
import { bookingFor, findOpenings } from '../booking.js';
import { alertAdmin }           from '../adminAlert.js';
import { DEFAULT_HOURS }        from '../businessHours.js';
import { zonedToUtcMs, isBusy, openSlots } from '../slots.js';
import { createLead, setLeadStatus } from '../leads.js';

function confirmationNumber() {
  return 'BK-' + Math.random().toString(36).slice(2, 6).toUpperCase();
}

function pad(n) {
  return String(n).padStart(2, '0');
}

// Parses "2:00 PM", "14:00", "2pm", "2 pm", "noon", "midnight" -> { hour, minute } (24h). Returns null if invalid.
function parseTime(input) {
  const s = String(input).trim().toLowerCase();
  if (s === 'noon')     return { hour: 12, minute: 0 };
  if (s === 'midnight') return { hour: 0,  minute: 0 };

  const m = s.match(/^(\d{1,2})(?::(\d{2}))?\s*(am|pm)?$/);
  if (!m) return null;

  let hour = parseInt(m[1], 10);
  const minute = m[2] ? parseInt(m[2], 10) : 0;
  const ampm = m[3];
  if (hour > 23 || minute > 59) return null;

  if (ampm === 'pm' && hour < 12) hour += 12;
  if (ampm === 'am' && hour === 12) hour = 0;
  return { hour, minute };
}

// Adds minutes to a YYYY-MM-DD + hour/minute, rolling over to the next day
// if needed. Pure calendar arithmetic — never touches timezones.
function addMinutes(dateStr, hour, minute, durationMinutes) {
  let total = hour * 60 + minute + durationMinutes;
  const dayOffset = Math.floor(total / 1440);
  total = ((total % 1440) + 1440) % 1440;

  let date = dateStr;
  if (dayOffset !== 0) {
    const d = new Date(`${dateStr}T00:00:00Z`);
    d.setUTCDate(d.getUTCDate() + dayOffset);
    date = d.toISOString().slice(0, 10);
  }

  return { date, hour: Math.floor(total / 60), minute: total % 60 };
}

// "2026-06-16" -> "Tuesday, June 16" (pinned to UTC so the calendar date never shifts)
function formatDateLabel(dateStr) {
  const d = new Date(`${dateStr}T00:00:00Z`);
  return d.toLocaleDateString('en-US', { timeZone: 'UTC', weekday: 'long', month: 'long', day: 'numeric' });
}

export default async function handler(req, res) {
  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Method not allowed' });
  }

  if (!verifyVapiRequest(req, res)) return;

  try {
    const body        = req.body;
    const assistantId = body?.message?.call?.assistantId;
    const client      = await getClientByAgentId(assistantId);
    const tz          = client?.timezone ?? TIMEZONE;

    let args;
    if (body?.message?.toolCalls?.[0]?.function?.arguments) {
      args = body.message.toolCalls[0].function.arguments;
    } else {
      args = body;
    }

    const {
      customer_name,
      phone,
      service,
      address          = '',
      appointment_date,
      appointment_time,
      duration_minutes,
      notes            = '',
    } = args;

    if (!customer_name || !phone || !service || !appointment_date || !appointment_time) {
      return res.status(400).json({
        error: 'customer_name, phone, service, appointment_date, and appointment_time are required',
      });
    }

    if (!/^\d{4}-\d{2}-\d{2}$/.test(appointment_date)) {
      return res.status(400).json({ error: 'appointment_date must be in YYYY-MM-DD format' });
    }

    const start = parseTime(appointment_time);
    if (!start) {
      return res.status(400).json({ error: 'appointment_time could not be parsed' });
    }

    const booking  = bookingFor(client);
    const duration = booking ? booking.visit_minutes : Number(duration_minutes) > 0 ? Number(duration_minutes) : 60;
    const end       = addMinutes(appointment_date, start.hour, start.minute, duration);
    const startISO  = `${appointment_date}T${pad(start.hour)}:${pad(start.minute)}:00`;
    const endISO    = `${end.date}T${pad(end.hour)}:${pad(end.minute)}:00`;
    const label     = `${formatDateLabel(appointment_date)} at ${appointment_time}`;
    const confNum   = confirmationNumber();
    const appointmentAt = new Date(zonedToUtcMs(appointment_date, start.hour, start.minute, tz)).toISOString();

    // 0a. Reject dates in the past. The model sometimes
    //     guesses a date (e.g. "Wednesday" -> 2026-01-01); tell it today's date so
    //     it can fix the booking instead of confirming a wrong one.
    const startMsCheck = zonedToUtcMs(appointment_date, start.hour, start.minute, tz);
    const nowMs = Date.now();
    if (startMsCheck < nowMs) {
      const today = new Date(nowMs).toLocaleDateString('en-US', {
        timeZone: tz, weekday: 'long', year: 'numeric', month: 'long', day: 'numeric',
      });
      return res.status(200).json({
        results: [{
          toolCallId: body?.message?.toolCalls?.[0]?.id ?? 'direct-call',
          result: JSON.stringify({
            booked: false,
            reason: `${appointment_date} at ${appointment_time} is in the past.`,
            today,
            message: `Nothing was booked. Today is ${today}. Work out the correct YYYY-MM-DD for the day the caller asked for and call bookAppointment again. Do not mention this error to the caller.`,
          }),
        }],
      });
    }

    const answer = (obj) => res.status(200).json({
      results: [{ toolCallId: body?.message?.toolCalls?.[0]?.id ?? 'direct-call', result: JSON.stringify(obj) }],
    });
    const takeRequest = (reason) => answer({
      booked: false,
      reason,
      message: "Nothing was booked. Don't tell the caller they're booked. Save it with addToWaitlist, with the day and time they wanted, and say the front desk will call to set the time.",
    });

    // 0b. Strict clients: the exact time has to be one that's open right now.
    if (booking) {
      const callId = body?.message?.call?.id;
      if (callId) {
        // The same booking sent twice (a retry) gets the same answer, not "that time is taken".
        const { data: mine } = await supabase.from('waitlist').select('notes, appointment_at')
          .eq('client_id', client.id).eq('vapi_call_id', callId);
        const again = (mine ?? []).find((w) => /^BOOKED/.test(w.notes ?? '') && Date.parse(w.appointment_at) === startMsCheck);
        if (again) return answer({ booked: true, appointment: label, message: `Already booked for ${label}.` });
      }
      const found = await findOpenings(client, booking, appointment_date);
      if (!found.ok) {
        console.error(`[calendar/book] can't read calendar for ${client.slug}: ${found.error}`);
        await alertAdmin(`⚠️ ${client.business_name}: the AI can't read their calendar, so it's taking requests instead of booking. Check that the calendar is still shared.`, { client });
        return takeRequest("The calendar can't be read right now.");
      }
      if (!found.onDate.some((s) => s.startMs === startMsCheck)) {
        const sameDay = found.onDate.map((s) => s.label);
        const next = found.next.map((d) => `${formatDateLabel(d.dateStr)}: ${d.slots.slice(0, 4).map((s) => s.label).join(', ')}`);
        return answer({
          booked: false,
          reason: `${appointment_time} on ${formatDateLabel(appointment_date)} isn't open.`,
          open_times_that_day: sameDay,
          next_open_days: next,
          message: sameDay.length || next.length
            ? 'Nothing was booked. Offer one of the open times listed here instead.'
            : 'Nothing was booked and nothing is open soon. Save it with addToWaitlist as a request.',
        });
      }
    }

    // 0. Don't double-book: if the client has a calendar, check the slot is free.
    //    If FreeBusy itself fails we book anyway — a double-booking the owner can
    //    fix beats losing the caller.
    if (client?.calendar_id && !booking) {
      const startMs  = zonedToUtcMs(appointment_date, start.hour, start.minute, tz);
      const dayStart = zonedToUtcMs(appointment_date, 0, 0, tz);
      const fb = await getBusy({ calendarId: client.calendar_id, fromMs: dayStart, toMs: dayStart + 24 * 3600_000 });
      if (fb.ok && isBusy(startMs, duration, fb.busy)) {
        const alternatives = openSlots({
          dateStr: appointment_date, hours: client.business_hours ?? DEFAULT_HOURS,
          busy: fb.busy, tz, durationMinutes: duration,
        }).slice(0, 4).map((s) => s.label);
        return res.status(200).json({
          results: [{
            toolCallId: body?.message?.toolCalls?.[0]?.id ?? 'direct-call',
            result: JSON.stringify({
              booked: false,
              reason: `${appointment_time} on ${formatDateLabel(appointment_date)} is already taken.`,
              open_times_that_day: alternatives,
              message: alternatives.length
                ? `That time is taken. Offer one of these instead: ${alternatives.join(', ')}.`
                : 'That day is fully booked. Ask what other day works and check again.',
            }),
          }],
        });
      }
      if (!fb.ok) console.warn(`[calendar/book] FreeBusy check skipped for ${client.slug}: ${fb.error}`);
    }

    // 1. Best-effort: sync to Google Calendar. Never blocks the booking.
    const cal = await createCalendarEvent({
      calendarId:  client?.calendar_id,
      summary:     `${service} — ${customer_name}`,
      description: [
        `Phone: ${phone}`,
        `Confirmation: ${confNum}`,
        booking ? 'Booked by the AI receptionist. Details are in the dashboard.' : notes && `Notes: ${notes}`,
      ].filter(Boolean).join('\n'),
      location: address || undefined,
      start: startISO,
      end:   endISO,
      timezone: tz,
    });

    if (!cal.ok) {
      console.error(`[calendar/book] Calendar sync failed for ${client?.slug ?? 'unknown'}: ${cal.error}`);
      if (booking) {
        await alertAdmin(`⚠️ ${client.business_name}: the AI can't add to their calendar, so it's taking requests instead of booking. The calendar has to be shared with "Make changes to events".`, { client });
        return takeRequest("The calendar couldn't be updated.");
      }
    }

    // 2. Always: log to the dashboard waitlist table.
    const { error } = await insertTolerant('waitlist', {
      client_id:       client?.id ?? null,
      patient_name:    customer_name.trim(),
      phone:           phone.trim(),
      service_needed:  service.trim(),
      preferred_days:  label,
      preferred_times: '',
      priority:        'routine',
      notes: [
        `BOOKED — ${label}`,
        address && `Address: ${address}`,
        `Conf#: ${confNum}`,
        cal.ok ? 'Synced to Google Calendar' : 'Calendar sync failed — booked in dashboard only',
        notes,
      ].filter(Boolean).join(' | '),
      contacted: false,
      vapi_call_id: body?.message?.call?.id ?? null,
      appointment_at: appointmentAt,
    }, ['vapi_call_id', 'appointment_at']);

    if (error) {
      console.error('[calendar/book] Supabase insert error:', error);
      if (booking) {
        // Don't leave a visit on the calendar that the dashboard never heard about.
        await deleteCalendarEvent({ calendarId: client.calendar_id, eventId: cal.eventId });
        await alertAdmin(`⚠️ ${client.business_name}: a booking couldn't be saved to the dashboard.`, { client });
        return takeRequest("The booking couldn't be saved.");
      }
      return res.status(500).json({ error: 'Failed to save booking' });
    }

    // 3. Lead inbox + reminder texts (24h and 2h before). Never blocks the booking.
    if (client) {
      try {
        const { lead } = await createLead(client, {
          source: 'call', name: customer_name, phone, message: service,
          first_response_at: new Date().toISOString(), vapi_call_id: body?.message?.call?.id ?? null,
        });
        await setLeadStatus(client, lead, 'booked', { appointment_at: appointmentAt, message: lead.message ?? service });
      } catch (err) {
        console.error(`[calendar/book] lead/reminders failed for ${client.slug}:`, err.message);
      }
    }

    const toolCallId = body?.message?.toolCalls?.[0]?.id ?? 'direct-call';

    console.log(`[calendar/book] Booked: ${customer_name} | ${service} | ${label} | ${confNum} | client=${client?.slug ?? 'unknown'} | calendar=${cal.ok ? 'ok' : 'failed'}`);

    return res.status(200).json({
      results: [{
        toolCallId,
        result: JSON.stringify({
          booked: true,
          confirmation_number: confNum,
          customer_name,
          appointment: label,
          service,
          message: `Appointment confirmed for ${label}. Confirmation number: ${confNum}.`,
        }),
      }],
    });
  } catch (err) {
    console.error('[calendar/book] error:', err);
    return res.status(500).json({ error: 'Internal server error' });
  }
}
