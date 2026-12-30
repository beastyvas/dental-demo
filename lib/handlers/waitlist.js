/**
 * POST /api/waitlist
 * Called by Vapi as the `addToWaitlist` server-side tool.
 * Multi-tenant: resolves client from assistantId, stamps client_id on the row.
 */

import { insertTolerant }    from '../supabase.js';
import { formatLasVegas }    from '../timezone.js';
import { verifyVapiRequest } from '../vapi.js';
import { getClientByAgentId } from '../clients.js';
import { withSpelledLastName } from '../names.js';

export default async function handler(req, res) {
  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Method not allowed' });
  }

  if (!verifyVapiRequest(req, res)) return;

  try {
    const body = req.body;

    // Identify which client this call belongs to
    const assistantId = body?.message?.call?.assistantId;
    const client      = await getClientByAgentId(assistantId);
    if (!client) {
      console.warn(`[waitlist] Unknown assistantId: ${assistantId}`);
    }

    // Support both Vapi tool-call envelope and direct test calls
    let args;
    if (body?.message?.toolCalls?.[0]?.function?.arguments) {
      args = body.message.toolCalls[0].function.arguments;
    } else {
      args = body;
    }

    const {
      patient_name: heardName,
      last_name_spelled,
      phone,
      preferred_days  = '',
      preferred_times = '',
      service_needed,
      priority = 'routine',
      notes: givenNotes = '',
    } = args;

    if (!heardName || !phone || !service_needed) {
      return res.status(400).json({
        error: 'patient_name, phone, and service_needed are required',
      });
    }

    // The phone mishears names, so a spelled last name wins. Keep what was heard in case the spelling was off.
    const patient_name = withSpelledLastName(heardName, last_name_spelled);
    const notes = patient_name === heardName.trim() ? givenNotes : `${givenNotes.trim()} (Name first heard as "${heardName.trim()}")`;

    const { data, error } = await insertTolerant('waitlist', {
        client_id:       client?.id ?? null,
        patient_name,
        phone:           phone.trim(),
        preferred_days:  preferred_days.trim(),
        preferred_times: preferred_times.trim(),
        service_needed:  service_needed.trim(),
        priority:        ['urgent', 'routine'].includes(priority) ? priority : 'routine',
        notes:           notes.trim(),
        contacted:       false,
        vapi_call_id:    body?.message?.call?.id ?? null,
      }, ['vapi_call_id'], { select: true });

    if (error) {
      console.error('Supabase insert error:', error);
      return res.status(500).json({ error: 'Failed to save to waitlist' });
    }

    console.log(`[${formatLasVegas()}] Waitlist entry created: ${data.id} — ${patient_name} (${priority}) client=${client?.slug ?? 'unknown'}`);

    return res.status(200).json({
      results: [{
        toolCallId: body?.message?.toolCalls?.[0]?.id ?? 'direct-call',
        result: `Saved ${patient_name}'s request. The team will call them back${priority === 'urgent' ? ' as soon as possible' : ` ${client?.config?.callback_promise || 'within one business day'}`}.`,
      }],
    });
  } catch (err) {
    console.error('Waitlist handler error:', err);
    return res.status(500).json({ error: 'Internal server error' });
  }
}
