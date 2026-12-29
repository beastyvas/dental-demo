/**
 * Tells NickBuilds that something broke for a client: a text, or an email if
 * the text can't go out. Keep caller details out of these. Never throws.
 */

import { sendSMS } from './sms.js';
import { sendEmail, emailConfigured } from './email.js';

const adminEmail = () =>
  process.env.ADMIN_ALERT_EMAIL || (process.env.RESEND_FROM ?? '').match(/[^\s<>]+@[^\s<>]+/)?.[0] || null;

export async function alertAdmin(body, { client = null } = {}) {
  try {
    if (!process.env.ADMIN_ALERT_PHONE) throw new Error('ADMIN_ALERT_PHONE is not set');
    await sendSMS(process.env.ADMIN_ALERT_PHONE, body, {
      kind: 'admin_alert', skipOptOutCheck: true, from: process.env.TWILIO_DEFAULT_FROM || client?.twilio_number || null,
    });
    return 'text';
  } catch (err) {
    console.error('[adminAlert] text failed:', err.message);
  }
  try {
    const to = adminEmail();
    if (!to || !emailConfigured()) return null;
    await sendEmail({ to, subject: `Receptionist problem: ${client?.business_name ?? 'unknown client'}`, text: body });
    return 'email';
  } catch (err) {
    console.error('[adminAlert] email failed:', err.message);
    return null;
  }
}
