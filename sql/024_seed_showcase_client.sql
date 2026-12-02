-- Showcase account: a made-up HVAC company with ~5 weeks of realistic
-- activity, so you can log in and see what a successful client's dashboard
-- looks like (scorecard, lead inbox, call log, bookings, reviews).
--
-- Login password: showcase2026
--
-- Every timestamp is relative to NOW(), so re-run this file right before a
-- demo to make the data look fresh. Safe to re-run: it wipes and re-creates
-- only the showcase client's rows.
--
-- Nothing here can text or call anyone:
--   * no twilio_number / owner_phone / front_desk_phone / doctor_phone
--   * agent_id is not a real Vapi assistant
--   * every follow-up is already 'sent' (nothing 'pending' for the cron)
--   * all customer phones are 555-01xx fictional numbers
-- Run in Supabase SQL Editor AFTER 023_lock_down_rls.sql.

BEGIN;

-- ── The client ──────────────────────────────────────────────────────────────
INSERT INTO clients (
  slug, business_name, agent_id, dashboard_password, timezone, active, status,
  trade, agent_name, plan, included_minutes, service_area,
  review_funnel_enabled, google_review_link, assistant_active,
  automation, config, started_at, mrr
) VALUES (
  'showcase', 'Copper Ridge Heating & Air', 'showcase-no-agent', 'showcase2026',
  'America/Los_Angeles', TRUE, 'live',
  'hvac', 'Ava', 'booked_jobs', 500, 'Las Vegas, Henderson, Summerlin',
  TRUE, 'https://www.google.com/maps', TRUE,
  '{"avg_job_value": 650}'::jsonb,
  '{"owner_name": "Marcus", "showcase": true}'::jsonb,
  NOW() - INTERVAL '75 days', 497
)
ON CONFLICT (slug) DO UPDATE SET
  business_name = EXCLUDED.business_name, dashboard_password = EXCLUDED.dashboard_password,
  active = TRUE, status = 'live', trade = EXCLUDED.trade, agent_name = EXCLUDED.agent_name,
  plan = EXCLUDED.plan, included_minutes = EXCLUDED.included_minutes,
  service_area = EXCLUDED.service_area, review_funnel_enabled = TRUE,
  google_review_link = EXCLUDED.google_review_link, assistant_active = TRUE,
  automation = EXCLUDED.automation, config = EXCLUDED.config,
  owner_phone = NULL, front_desk_phone = NULL, doctor_phone = NULL, transfer_phone = NULL,
  twilio_number = NULL, vapi_phone_number_id = NULL;

-- ── Wipe previous showcase data ─────────────────────────────────────────────
DELETE FROM followups       WHERE client_id = (SELECT id FROM clients WHERE slug = 'showcase');
DELETE FROM client_leads    WHERE client_id = (SELECT id FROM clients WHERE slug = 'showcase');
DELETE FROM messages        WHERE client_id = (SELECT id FROM clients WHERE slug = 'showcase');
DELETE FROM calls           WHERE client_id = (SELECT id FROM clients WHERE slug = 'showcase');
DELETE FROM review_requests WHERE client_id = (SELECT id FROM clients WHERE slug = 'showcase');
DELETE FROM waitlist        WHERE client_id = (SELECT id FROM clients WHERE slug = 'showcase');

-- ── Call log: 72 calls over the last 35 days ───────────────────────────────
-- 18 call "templates", cycled with varied times. Calls 1–10 land in the last
-- ~2 days so the top of the log and "this month" always have activity.
WITH c AS (SELECT id FROM clients WHERE slug = 'showcase'),
t(k, name, need, outcome, dur, summary) AS (VALUES
  (0,  'Linda Torres',    'AC not cooling',            'booked',      214, 'Upstairs unit blowing warm air. Booked a diagnostic visit for tomorrow 8–10am. Has a 2-story home in Summerlin.'),
  (1,  'Kevin Pham',      'Furnace making noise',      'booked',      187, 'Loud banging when heat kicks on. Booked furnace inspection Thursday afternoon.'),
  (2,  'Rachel Moore',    'New system quote',          'lead',        263, 'Wants a quote to replace a 17-year-old 3-ton system. Asked about financing. Owner to call back with estimate times.'),
  (3,  'Dan Whitaker',    'No heat — elderly parent',  'emergency',   142, 'No heat at mother''s house, 80+ y/o. Flagged urgent and texted owner; tech dispatched within the hour.'),
  (4,  'Maria Gonzalez',  'Tune-up',                   'booked',      121, 'Annual heating tune-up. Booked Saturday 10am. Existing customer.'),
  (5,  NULL,              NULL,                        'hangup',       11, 'Caller hung up before speaking. Missed-call text sent.'),
  (6,  'Steve Allen',     'Thermostat blank',          'booked',      176, 'Thermostat screen went dark, no heat. Booked same-day service call.'),
  (7,  'Priya Shah',      'Duct cleaning question',    'info',         98, 'Asked what duct cleaning costs and how long it takes. Gave price range, she''ll call back to book.'),
  (8,  'Tom Becker',      'Heat pump install quote',   'lead',        241, 'Interested in a heat pump to cut power bills. Wants an in-home estimate next week.'),
  (9,  'Angela Reyes',    'Water leaking from unit',   'booked',      159, 'Water pooling under air handler in garage. Booked for tomorrow morning; told her to shut the system off.'),
  (10, 'Jason Kim',       'Commercial — restaurant',   'transferred', 133, 'Restaurant owner, rooftop unit down. Transferred live to Marcus.'),
  (11, NULL,              NULL,                        'spam',         19, 'Robocall about extended warranty.'),
  (12, 'Brenda Lewis',    'Carbon monoxide alarm',     'emergency',   118, 'CO alarm going off. Told her to leave the house and call 911; owner alerted immediately.'),
  (13, 'Chris Nolan',     'Second opinion on quote',   'lead',        205, 'Got a $14k quote elsewhere and wants a second opinion. Estimate requested.'),
  (14, 'Ashley Ford',     'AC tune-up before summer',  'booked',      109, 'Booked spring AC tune-up for both units.'),
  (15, 'Robert Diaz',     'Burning smell from vents',  'booked',      168, 'Burning dust smell first time running heat. Reassured, but booked a safety check to be sure.'),
  (16, NULL,              NULL,                        'hangup',        8, 'Hung up during greeting. Missed-call text sent; caller replied and booked.'),
  (17, 'Megan Hill',      'Mini-split for garage',     'lead',        227, 'Wants a ductless mini-split for a garage gym. Estimate requested.')
),
s AS (
  SELECT n,
    CASE WHEN n <= 10 THEN NOW() - (n * INTERVAL '4 hours') - ((n * 17) % 50) * INTERVAL '1 minute'
         ELSE NOW() - INTERVAL '2 days' - ((n - 10) * INTERVAL '11.5 hours') - ((n * 37) % 120) * INTERVAL '1 minute'
    END AS started
  FROM generate_series(1, 72) n
)
INSERT INTO calls (client_id, vapi_call_id, caller_phone, caller_name, started_at, ended_at,
                   duration_seconds, ended_reason, outcome, summary, need, after_hours,
                   owner_notified, text_back_sent, created_at)
SELECT c.id, 'showcase-call-' || s.n,
       '+1702555' || LPAD((100 + (s.n * 7) % 100)::text, 4, '0'),
       t.name, s.started, s.started + t.dur * INTERVAL '1 second',
       t.dur + (s.n % 5) * 6, 'customer-ended-call', t.outcome, t.summary, t.need,
       -- after hours = before 8am or after 5pm Pacific, or a Sunday
       (EXTRACT(HOUR FROM s.started AT TIME ZONE 'America/Los_Angeles') NOT BETWEEN 8 AND 16
        OR EXTRACT(DOW FROM s.started AT TIME ZONE 'America/Los_Angeles') = 0),
       t.outcome IN ('booked', 'lead', 'emergency', 'transferred'),
       t.outcome = 'hangup',
       s.started
FROM s CROSS JOIN c JOIN t ON t.k = (s.n - 1) % 18;

-- ── Lead inbox: 46 leads from every channel ────────────────────────────────
WITH c AS (SELECT id FROM clients WHERE slug = 'showcase'),
t(k, source, name, message, status) AS (VALUES
  (0,  'form',      'Olivia Bennett',  'Looking for a quote on a new 4-ton AC + furnace. House is 2,400 sq ft.', 'estimate_sent'),
  (1,  'angi',      'Marcus Webb',     'AC unit not turning on. Need someone this week.',                          'booked'),
  (2,  'call',      'Linda Torres',    'AC not cooling — upstairs unit.',                                          'booked'),
  (3,  'thumbtack', 'Sofia Ramirez',   'Furnace repair, pilot keeps going out.',                                   'won'),
  (4,  'meta',      'Derek Chang',     'Saw your ad — how much for a tune-up special?',                            'replied'),
  (5,  'form',      'Hannah Price',    'Need ducts sealed, upstairs is always 10 degrees hotter.',                 'estimate_sent'),
  (6,  'email',     'Greg Foster',     'Property manager — 6 units need annual maintenance.',                      'contacted'),
  (7,  'call',      'Rachel Moore',    'Replace 17-year-old 3-ton system, asked about financing.',                 'estimate_sent'),
  (8,  'angi',      'Tina Morales',    'Heat pump making grinding noise.',                                         'job_done'),
  (9,  'thumbtack', 'Brian O''Neal',   'Install smart thermostat (Ecobee) and check system.',                      'won'),
  (10, 'form',      'Nicole Adams',    'Second opinion on a replacement quote.',                                   'replied'),
  (11, 'reactivation','Paul Jensen',   'YES — schedule my tune-up.',                                               'booked'),
  (12, 'meta',      'Carmen Silva',    'Do you offer financing on new units?',                                     'new'),
  (13, 'call',      'Tom Becker',      'Heat pump install estimate.',                                              'estimate_sent'),
  (14, 'angi',      'Victor Hughes',   'No heat, have a newborn at home.',                                         'job_done'),
  (15, 'form',      'Emily Carter',    'Air quality — interested in a whole-home air purifier.',                   'contacted'),
  (16, 'reactivation','Janet Cole',    'YES please, before it gets cold.',                                         'booked'),
  (17, 'thumbtack', 'Andre Wallace',   'Mini-split install for a home office.',                                    'lost'),
  (18, 'call',      'Megan Hill',      'Ductless mini-split for garage gym.',                                      'replied'),
  (19, 'form',      'Ryan Brooks',     'Thermostat says "aux heat" all the time — normal?',                        'won'),
  (20, 'email',     'Lisa Grant',      'Need a quote for a rental property AC replacement.',                       'estimate_sent'),
  (21, 'angi',      'Omar Haddad',     'Furnace short cycling.',                                                   'won'),
  (22, 'reactivation','Frank Russo',   'YES',                                                                      'job_done')
)
INSERT INTO client_leads (client_id, source, name, phone, email, message, status,
                          appointment_at, received_at, first_response_at, created_at, updated_at)
SELECT c.id, t.source, t.name,
       '+1702555' || LPAD((100 + (n * 13) % 100)::text, 4, '0'),
       LOWER(REPLACE(SPLIT_PART(t.name, ' ', 1), '''', '')) || '@example.com',
       t.message, t.status,
       CASE WHEN t.status = 'booked' THEN NOW() + ((n % 6) + 1) * INTERVAL '1 day' + INTERVAL '9 hours' END,
       r.received,
       -- AI texts outside leads back in 15–80 seconds
       CASE WHEN t.status = 'new' THEN r.received + INTERVAL '22 seconds'
            ELSE r.received + (15 + (n * 23) % 65) * INTERVAL '1 second' END,
       r.received, r.received
FROM generate_series(1, 46) n
CROSS JOIN c
JOIN t ON t.k = (n - 1) % 23
CROSS JOIN LATERAL (SELECT
  CASE WHEN n <= 6 THEN NOW() - (n * INTERVAL '6 hours') - ((n * 11) % 40) * INTERVAL '1 minute'
       ELSE NOW() - INTERVAL '1 day 12 hours' - ((n - 6) * INTERVAL '20 hours') - ((n * 29) % 90) * INTERVAL '1 minute'
  END AS received) r;

-- ── Estimate follow-ups the system sent (all already 'sent') ──────────────
INSERT INTO followups (client_id, lead_id, kind, step, to_phone, body, send_at, status, sent_at, created_at)
SELECT l.client_id, l.id, 'estimate', st.step, l.phone,
       'Hi ' || SPLIT_PART(l.name, ' ', 1) || ', it''s Marcus with Copper Ridge Heating & Air. Just checking you got the estimate okay — any questions I can answer?',
       l.received_at + st.days * INTERVAL '1 day', 'sent',
       l.received_at + st.days * INTERVAL '1 day', l.received_at
FROM client_leads l
JOIN clients cl ON cl.id = l.client_id AND cl.slug = 'showcase'
CROSS JOIN (VALUES (1, 2), (2, 5)) st(step, days)
WHERE l.status IN ('estimate_sent', 'replied', 'won', 'booked', 'job_done')
  AND l.source <> 'reactivation'
  AND l.received_at + st.days * INTERVAL '1 day' < NOW();

-- ── Review requests: 28, mostly 5★ ────────────────────────────────────────
WITH c AS (SELECT id FROM clients WHERE slug = 'showcase'),
t(k, name, rating, feedback) AS (VALUES
  (0, 'Sofia Ramirez',  5, NULL), (1, 'Brian O''Neal', 5, NULL), (2, 'Tina Morales', 5, NULL),
  (3, 'Victor Hughes',  5, NULL), (4, 'Ryan Brooks',   4, NULL), (5, 'Omar Haddad',  5, NULL),
  (6, 'Frank Russo',    5, NULL), (7, 'Maria Gonzalez', NULL, NULL),
  (8, 'Steve Allen',    3, 'Tech was great but showed up an hour late.'), (9, 'Angela Reyes', 5, NULL)
)
INSERT INTO review_requests (client_id, patient_name, patient_phone, sent_at, clicked, rating, feedback)
SELECT c.id, t.name, '+1702555' || LPAD((100 + (n * 19) % 100)::text, 4, '0'),
       NOW() - (n * INTERVAL '29 hours') - ((n * 7) % 60) * INTERVAL '1 minute',
       t.rating IS NOT NULL OR n % 3 = 0, t.rating, t.feedback
FROM generate_series(1, 28) n CROSS JOIN c JOIN t ON t.k = (n - 1) % 10;

-- ── Upcoming bookings (the "leads / waitlist" table) ───────────────────────
INSERT INTO waitlist (client_id, patient_name, phone, preferred_days, preferred_times,
                      service_needed, priority, notes, contacted, appointment_at, created_at)
SELECT c.id, v.name, v.phone, v.days, v.times, v.service, v.priority, v.notes, FALSE,
       NOW() + v.appt, NOW() - v.ago
FROM (SELECT id FROM clients WHERE slug = 'showcase') c,
(VALUES
  ('Linda Torres',   '+17025550142', 'Tomorrow',  '8–10am',  'AC diagnostic',        'routine', 'Upstairs unit blowing warm. Gate code 4417.', INTERVAL '1 day 9 hours',  INTERVAL '3 hours'),
  ('Dan Whitaker',   '+17025550118', 'Today',     'ASAP',    'No heat — repair',     'urgent',  'Elderly mother at home. Tech en route.',      INTERVAL '2 hours',        INTERVAL '5 hours'),
  ('Angela Reyes',   '+17025550163', 'Tomorrow',  'Morning', 'Water leak at air handler', 'routine', 'System shut off until visit.',          INTERVAL '1 day 8 hours',  INTERVAL '9 hours'),
  ('Kevin Pham',     '+17025550177', 'Thursday',  '1–3pm',   'Furnace inspection',   'routine', 'Banging noise on startup.',                   INTERVAL '2 days 13 hours', INTERVAL '14 hours'),
  ('Maria Gonzalez', '+17025550105', 'Saturday',  '10am',    'Heating tune-up',      'routine', 'Existing customer — 2 units.',                INTERVAL '4 days 10 hours', INTERVAL '20 hours'),
  ('Brenda Lewis',   '+17025550191', 'Today',     'ASAP',    'CO alarm — safety check', 'urgent', 'Fire dept cleared the house; check furnace heat exchanger.', INTERVAL '3 hours', INTERVAL '1 hour')
) v(name, phone, days, times, service, priority, notes, appt, ago);

COMMIT;
