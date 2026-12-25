import { z } from "zod";
import { line } from "../../lib/params.js";

const days = z.number().int().min(1).max(3650);

/** Who is in a segment. Every part is optional and they all have to hold; no parts means every fan. */
export const Rules = z
  .object({
    /** Came to at least this many different events. */
    minEvents: z.number().int().min(1).max(1000).optional(),
    /** Came to something in the last N days. */
    attendedWithinDays: days.optional(),
    /** Has not come to anything in the last N days: lapsed fans. */
    notAttendedWithinDays: days.optional(),
    cities: z.array(line(80)).min(1).max(20).optional(),
    /** Bought a ticket to any of these events. */
    eventIds: z.array(z.number().int().positive().max(Number.MAX_SAFE_INTEGER)).min(1).max(50).optional(),
    /** Spent at least this many rupees in all. */
    minSpend: z.number().min(0).max(10_000_000).optional(),
  })
  .strict()
  .refine(
    (r) => r.attendedWithinDays === undefined || r.notAttendedWithinDays === undefined || r.attendedWithinDays > r.notAttendedWithinDays,
    "attendedWithinDays must be longer than notAttendedWithinDays, or nobody can match both",
  );
export type Rules = z.infer<typeof Rules>;

/** Fans a venue may message: WhatsApp needs their opt-in, and STOP ends it. */
export const REACHABLE = "f.opted_in_at IS NOT NULL AND f.opted_out_at IS NULL";

/**
 * The SQL condition for a segment over `fans f`, with its parameters numbered after the ones already used. Values
 * only ever go in as parameters.
 */
export function segmentWhere(owner: number, rules: Rules, used = 0): { sql: string; params: unknown[] } {
  const params: unknown[] = [owner];
  const p = (v: unknown) => `$${used + params.push(v)}`;
  const conds = [`f.api_key_id = $${used + 1}`];
  if (rules.minEvents !== undefined) conds.push(`f.events_attended >= ${p(rules.minEvents)}`);
  if (rules.attendedWithinDays !== undefined) conds.push(`f.last_attended >= current_date - ${p(rules.attendedWithinDays)}::int`);
  if (rules.notAttendedWithinDays !== undefined) conds.push(`f.last_attended < current_date - ${p(rules.notAttendedWithinDays)}::int`);
  if (rules.cities) conds.push(`lower(f.city) = ANY(${p(rules.cities.map((c) => c.toLowerCase()))}::text[])`);
  if (rules.eventIds)
    conds.push(`EXISTS (SELECT 1 FROM tickets t WHERE t.fan_id = f.id AND t.event_id = ANY(${p(rules.eventIds)}::bigint[]))`);
  if (rules.minSpend !== undefined) conds.push(`f.spend_paise >= ${p(Math.round(rules.minSpend * 100))}`);
  return { sql: conds.join(" AND "), params };
}
