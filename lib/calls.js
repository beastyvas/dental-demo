/**
 * Pure call logic for the end-of-call webhook — no I/O, so it's unit-testable.
 *
 *   classifyCall()      → what happened on the call (the dashboard badge + leads-captured count)
 *   shouldTextBack()    → whether the caller gets a missed-call text
 *   ownerSummaryText()  → the text the owner gets after the call
 *   textBackText()      → the text the caller gets when we lost them
 */

import { prettyPhone } from './phone.js';

// endedReasons that are a normal end of a call, not a failure.
const NORMAL_ENDS = new Set([
  'customer-ended-call',
  'assistant-ended-call',
  'assistant-said-end-call-phrase',
  'assistant-forwarded-call',
  'silence-timed-out',
  'exceeded-max-duration',
  'voicemail',
  'manually-canceled',
  'customer-did-not-answer',
  'customer-busy',
]);

export const isErrorEnd = (reason) =>
  Boolean(reason) && !NORMAL_ENDS.has(reason) && /error|fail|fault|crash|timeout|unavailable/i.test(reason);

/** Names of every tool the assistant called during the call. */
export function toolNamesFromArtifact(artifact) {
  const names = new Set();
  for (const m of artifact?.messages ?? []) {
    for (const tc of m.toolCalls ?? m.tool_calls ?? []) {
      const n = tc.function?.name ?? tc.name;
      if (n) names.add(n);
    }
  }
  return names;
}

/**
 * @param {object} p
 * @param {string}   p.endedReason
 * @param {number}   p.durationSeconds
 * @param {object[]} p.leads       waitlist rows created during this call (by vapi_call_id)
 * @param {Set}      p.tools       tool names called (toolNamesFromArtifact)
 * @param {object}   p.structured  analysis.structuredData
 * @param {number}   p.transfers   artifact.transfers.length
 * @returns {'booked'|'emergency'|'lead'|'transferred'|'spam'|'error'|'hangup'|'info'}
 */
export function classifyCall({ endedReason, durationSeconds = 0, leads = [], tools = new Set(), structured = {}, transfers = 0 }) {
  // Trying to book isn't booking: the tool turns down taken times. Without a saved row, trust the transcript.
  const booked = leads.some((l) => /^BOOKED/i.test(l.notes ?? ''))
    || (!leads.length && tools.has('bookAppointment') && structured?.appointment_booked === true);
  if (tools.has('sendEmergencyAlert')) return 'emergency';
  if (booked) return 'booked';
  if (leads.length) return 'lead';
  if (transfers > 0 || endedReason === 'assistant-forwarded-call' || tools.has('transferCall')) return 'transferred';
  if (structured?.is_spam === true) return 'spam';
  if (isErrorEnd(endedReason)) return 'error';
  if (endedReason === 'customer-ended-call' && durationSeconds < 25) return 'hangup';
  if (!structured?.caller_name && !structured?.need && durationSeconds < 25) return 'hangup';
  return 'info';
}

/** Outcomes counted as "leads captured" on the dashboard and monthly scorecard (not a guarantee). */
export const LEAD_OUTCOMES = new Set(['booked', 'emergency', 'lead', 'transferred']);

/**
 * Text the caller back when we lost them: they hung up early or the call
 * errored, and nothing was captured. One text per caller per 24h.
 */
export function shouldTextBack({ outcome, callerPhone, optedOut = false, textedRecently = false }) {
  if (!callerPhone || optedOut || textedRecently) return false;
  return outcome === 'hangup' || outcome === 'error';
}

/** Skip the owner text for robocalls and pocket dials. */
export const shouldNotifyOwner = ({ outcome, durationSeconds = 0 }) =>
  outcome !== 'spam' && !(outcome === 'hangup' && durationSeconds < 5);

const LABEL = {
  booked:      '✅ JOB BOOKED',
  emergency:   '🚨 URGENT CALL',
  lead:        '📝 NEW LEAD',
  transferred: '📲 TRANSFERRED TO YOU',
  error:       '⚠️ CALL DROPPED',
  hangup:      '☎️ MISSED — CALLER HUNG UP',
  info:        '💬 QUESTION ANSWERED',
  spam:        '🚫 SPAM',
};

// A dental office gets requests and patients, not jobs and leads.
const TRADE_LABEL = {
  dental: { booked: '✅ APPOINTMENT', lead: '📝 NEW REQUEST' },
};

export function ownerSummaryText({ businessName, trade, outcome, callerName, callerPhone, need, when, wants, summary, afterHours, textedBack, dashboardUrl }) {
  const lines = [
    `${TRADE_LABEL[trade]?.[outcome] ?? LABEL[outcome] ?? '📞 CALL'} — ${businessName}${afterHours ? ' (after hours)' : ''}`,
    `${callerName || 'Caller'} · ${prettyPhone(callerPhone) || 'no caller ID'}`,
  ];
  if (when) lines.push(`When: ${when}`);
  if (need) lines.push(`Needs: ${need}`);
  if (wants && !when) lines.push(`Wants: ${wants}`);
  if (summary) lines.push(summary.length > 280 ? `${summary.slice(0, 277)}…` : summary);
  if (when && trade === 'dental') lines.push('Please add it to your schedule.');
  if (textedBack) lines.push('We texted them back automatically.');
  if (dashboardUrl) lines.push(dashboardUrl);
  return lines.join('\n');
}

/** "Any weekday, after 2:30 PM": the days and times a caller asked for, from their saved request. */
export const requestedTimes = (lead) =>
  [lead?.preferred_days, lead?.preferred_times].map((s) => String(s ?? '').trim()).filter(Boolean).join(', ').slice(0, 120) || null;

/**
 * Text the caller that their request came in. Needs the business's own texting
 * number, so replies and STOP reach us.
 */
export const shouldConfirmRequest = ({ enabled, outcome, leads = [], callerPhone }) =>
  Boolean(enabled && callerPhone && leads.length && (outcome === 'lead' || outcome === 'emergency'));

/** `canReply` false: the text goes out from a shared number nobody reads, so ask for a call instead. */
export function textBackText({ businessName, callbackNumber, canReply = true }) {
  if (!canReply) {
    return `Hi, this is ${businessName} — sorry we didn't get to finish your call.${callbackNumber ? ` Please call us back at ${prettyPhone(callbackNumber)}.` : ' Please give us another call.'}`;
  }
  const back = callbackNumber ? ` or call us back at ${prettyPhone(callbackNumber)}` : '';
  return `Hi, this is ${businessName} — sorry we didn't get to finish your call. What can we help you with? Just reply here${back}. Reply STOP to opt out.`;
}

/** Analysis plan pushed to every assistant: Vapi fills structuredData from the transcript. */
export const ANALYSIS_PLAN = {
  summaryPlan: {
    enabled: true,
    messages: [
      { role: 'system', content: 'Summarize this receptionist call for a busy contractor in 1–2 short sentences: who called, what they need, what was arranged. Plain text, no preamble.' },
      { role: 'user', content: 'Here is the transcript:\n\n{{transcript}}\n\n' },
    ],
  },
  structuredDataPlan: {
    enabled: true,
    schema: {
      type: 'object',
      properties: {
        caller_name:        { type: 'string', description: "Caller's name, if given" },
        need:               { type: 'string', description: 'What the caller needs, in under 10 words (e.g. "AC not cooling", "roof leak in bedroom", "kitchen remodel estimate")' },
        urgency:            { type: 'string', enum: ['emergency', 'urgent', 'routine', 'none'] },
        service_address:    { type: 'string', description: 'Service address, if given' },
        appointment_booked: { type: 'boolean' },
        is_spam:            { type: 'boolean', description: 'True for robocalls, sales pitches to the business, or wrong numbers' },
      },
    },
  },
};

/** The analysis plan, worded for the business. Dental summaries carry no clinical detail beyond the reason for the call. */
export function analysisPlanFor(trade, { books = false } = {}) {
  if (trade !== 'dental') return ANALYSIS_PLAN;
  const plan = structuredClone(ANALYSIS_PLAN);
  plan.summaryPlan.messages[0].content = 'Summarize this call for a dental front desk in 1–2 short sentences: who called, whether they are a new or existing patient (only if they said so; never guess), what they need, and when to call back. Give the reason for the visit but no other health details. A request is not a booked appointment. Plain text, no preamble.';
  const props = plan.structuredDataPlan.schema.properties;
  props.need.description = 'What the caller needs, in under 10 words (e.g. "new patient cleaning", "tooth pain", "reschedule Tuesday visit")';
  if (books) {
    plan.summaryPlan.messages[0].content = plan.summaryPlan.messages[0].content
      .replace('and when to call back.', 'and the day and time booked, or when to call back.')
      .replace('A request is not a booked appointment.', 'Only call it booked if the assistant told the caller they were booked.');
  }
  props.appointment_booked.description = books
    ? 'True only if the assistant told the caller they are booked for a specific day and time. A request is false.'
    : 'Always false: this assistant only takes requests';
  delete props.service_address;
  return plan;
}
