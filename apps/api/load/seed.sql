-- Load-test data on a scratch database: one venue (key vf_load_test_key, WhatsApp number 555000111) with 50,000 fans,
-- 20 shows, 150,000 tickets, 10 segments, and a sent campaign of 20,000 messages whose ids the webhook scenario reports
-- statuses for.
INSERT INTO api_keys (name, key_hash) VALUES ('load', encode(sha256('vf_load_test_key'::bytea), 'hex'));
INSERT INTO venues (api_key_id, name, city, wa_phone_number_id) SELECT id, 'Load Venue', 'Bengaluru', '555000111' FROM api_keys WHERE name = 'load';
INSERT INTO imports (api_key_id, filename, rows, fans_added, fans_updated, tickets_added, duplicates, skipped)
SELECT id, 'seed.csv', 150000, 50000, 0, 150000, 0, 0 FROM api_keys WHERE name = 'load';
INSERT INTO events (api_key_id, name, starts_on)
SELECT k.id, 'Show ' || g, date '2026-01-10' + g * 17 FROM api_keys k, generate_series(1, 20) g WHERE k.name = 'load';
INSERT INTO fans (api_key_id, phone, name, city, opted_in_at)
SELECT k.id, '91' || (9000000000 + g), 'Fan ' || g, (ARRAY['Bengaluru', 'Pune', 'Mumbai', 'Chennai'])[1 + g % 4], CASE WHEN g % 3 <> 0 THEN now() END
FROM api_keys k, generate_series(1, 50000) g WHERE k.name = 'load';
INSERT INTO tickets (api_key_id, fan_id, event_id, import_id, ref, quantity, amount_paise)
SELECT f.api_key_id, f.id, e.id, i.id, 'b:seed' || f.id || '-' || n, 1, 79900
FROM fans f CROSS JOIN generate_series(0, 2) n
JOIN events e ON e.api_key_id = f.api_key_id AND e.name = 'Show ' || (1 + (f.id * 7 + n * 5) % 20)
JOIN imports i ON i.api_key_id = f.api_key_id
WHERE f.api_key_id = (SELECT id FROM api_keys WHERE name = 'load')
ON CONFLICT DO NOTHING;
UPDATE fans f SET events_attended = a.events, tickets = a.tickets, spend_paise = a.spend, first_attended = a.first, last_attended = a.last
FROM (SELECT t.fan_id, count(DISTINCT t.event_id)::int AS events, sum(t.quantity)::int AS tickets, sum(t.amount_paise) AS spend,
             min(e.starts_on) AS first, max(e.starts_on) AS last
      FROM tickets t JOIN events e ON e.id = t.event_id GROUP BY t.fan_id) a
WHERE f.id = a.fan_id;
INSERT INTO segments (api_key_id, name, rules)
SELECT k.id, 'Segment ' || g, (ARRAY['{}', '{"minEvents":2}', '{"cities":["Pune"]}', '{"minSpend":2000}', '{"notAttendedWithinDays":60}'])[1 + g % 5]::jsonb
FROM api_keys k, generate_series(1, 10) g WHERE k.name = 'load';
INSERT INTO campaigns (api_key_id, segment_id, name, template_name, template_language, copy, copy_by, recipients, sent_at)
SELECT k.id, s.id, 'Load campaign', 'gig_update', 'en', 'Doors at 8.', 'person', 20000, now()
FROM api_keys k JOIN segments s ON s.api_key_id = k.id AND s.name = 'Segment 1' WHERE k.name = 'load';
INSERT INTO messages (campaign_id, api_key_id, fan_id, status, attempts, provider_id)
SELECT c.id, c.api_key_id, f.id, 'sent', 1, 'wamid.load' || f.id
FROM campaigns c JOIN fans f ON f.api_key_id = c.api_key_id WHERE c.name = 'Load campaign' AND f.id <= (SELECT min(id) FROM fans) + 19999;
ANALYZE;
