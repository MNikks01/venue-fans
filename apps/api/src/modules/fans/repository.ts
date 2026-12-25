import type pg from "pg";
import { transaction } from "../../lib/tx.js";
import { REACHABLE, segmentWhere, type Rules } from "../segments/rules.js";
import type { Problem, TicketRow } from "./tickets.js";

export interface Fan {
  id: number;
  phone: string;
  name: string | null;
  email: string | null;
  city: string | null;
  eventsAttended: number;
  tickets: number;
  spend: number;
  firstAttended: string | null;
  lastAttended: string | null;
  /** WhatsApp may be sent: opted in and has not sent STOP. */
  reachable: boolean;
  optedOut: boolean;
}
export interface ImportResult {
  id: number;
  filename: string;
  rows: number;
  fansAdded: number;
  fansUpdated: number;
  ticketsAdded: number;
  duplicates: number;
  skipped: number;
  problems: Problem[];
  createdAt: string;
}

interface FanRow {
  id: string;
  phone: string;
  name: string | null;
  email: string | null;
  city: string | null;
  events_attended: number;
  tickets: number;
  spend_paise: string;
  first_attended: string | null;
  last_attended: string | null;
  reachable: boolean;
  opted_out: boolean;
}
interface ImportRow {
  id: string;
  filename: string;
  rows: number;
  fans_added: number;
  fans_updated: number;
  tickets_added: number;
  duplicates: number;
  skipped: number;
  problems: Problem[];
  created_at: Date;
}

const FAN_COLUMNS = `f.id, f.phone, f.name, f.email, f.city, f.events_attended, f.tickets, f.spend_paise,
  to_char(f.first_attended, 'YYYY-MM-DD') AS first_attended, to_char(f.last_attended, 'YYYY-MM-DD') AS last_attended,
  (${REACHABLE}) AS reachable, f.opted_out_at IS NOT NULL AS opted_out`;

const toFan = (r: FanRow): Fan => ({
  id: Number(r.id),
  phone: r.phone,
  name: r.name,
  email: r.email,
  city: r.city,
  eventsAttended: r.events_attended,
  tickets: r.tickets,
  spend: Number(r.spend_paise) / 100,
  firstAttended: r.first_attended,
  lastAttended: r.last_attended,
  reachable: r.reachable,
  optedOut: r.opted_out,
});
const toImport = (r: ImportRow): ImportResult => ({
  id: Number(r.id),
  filename: r.filename,
  rows: r.rows,
  fansAdded: r.fans_added,
  fansUpdated: r.fans_updated,
  ticketsAdded: r.tickets_added,
  duplicates: r.duplicates,
  skipped: r.skipped,
  problems: r.problems,
  createdAt: r.created_at.toISOString(),
});

export class FanRepository {
  constructor(private readonly pool: pg.Pool) {}

  /**
   * Adds a ticketing export in one transaction: events, then fans (merged by phone), then tickets (dropped if their
   * ref was imported before), then each touched fan's counts. Imports for one venue run one at a time.
   */
  async import(
    owner: number,
    filename: string,
    read: { tickets: TicketRow[]; rows: number; problems: Problem[]; skipped: number },
  ): Promise<ImportResult> {
    return transaction(this.pool, async (c) => {
      await c.query("SELECT pg_advisory_xact_lock(hashtext('venue-fans:import'), $1::int)", [owner]);
      const t = read.tickets;
      const {
        rows: [imp],
      } = await c.query<{ id: string }>(
        `INSERT INTO imports (api_key_id, filename, rows, fans_added, fans_updated, tickets_added, duplicates, skipped, problems)
         VALUES ($1, $2, $3, 0, 0, 0, 0, $4, $5) RETURNING id`,
        [owner, filename, read.rows, read.skipped, JSON.stringify(read.problems)],
      );
      const importId = Number(imp!.id);

      await c.query(
        `INSERT INTO events (api_key_id, name, starts_on)
         SELECT DISTINCT $1::bigint, n, d FROM unnest($2::text[], $3::date[]) AS u(n, d)
         ON CONFLICT DO NOTHING`,
        [owner, t.map((x) => x.event), t.map((x) => x.date)],
      );
      const { rows: events } = await c.query<{ id: string; name: string; starts_on: string }>(
        `SELECT e.id, e.name, to_char(e.starts_on, 'YYYY-MM-DD') AS starts_on FROM events e
         JOIN (SELECT DISTINCT n, d FROM unnest($2::text[], $3::date[]) AS u(n, d)) u ON u.n = e.name AND u.d = e.starts_on
         WHERE e.api_key_id = $1`,
        [owner, t.map((x) => x.event), t.map((x) => x.date)],
      );
      const eventId = new Map(events.map((e) => [`${e.name}|${e.starts_on}`, e.id]));

      // One row per phone: the latest name, email and city in the file win; any row saying yes is consent.
      const people = new Map<string, { name: string | null; email: string | null; city: string | null; optedIn: boolean }>();
      for (const x of t) {
        const p = people.get(x.phone);
        people.set(x.phone, {
          name: x.name ?? p?.name ?? null,
          email: x.email ?? p?.email ?? null,
          city: x.city ?? p?.city ?? null,
          optedIn: x.optedIn || (p?.optedIn ?? false),
        });
      }
      const phones = [...people.keys()];
      const { rows: fans } = await c.query<{ id: string; phone: string; inserted: boolean }>(
        `INSERT INTO fans (api_key_id, phone, name, email, city, opted_in_at)
         SELECT $1, phone, name, email, city, CASE WHEN opted THEN now() END
         FROM unnest($2::text[], $3::text[], $4::text[], $5::text[], $6::boolean[]) AS u(phone, name, email, city, opted)
         ON CONFLICT (api_key_id, phone) DO UPDATE SET
           name = COALESCE(EXCLUDED.name, fans.name), email = COALESCE(EXCLUDED.email, fans.email),
           city = COALESCE(EXCLUDED.city, fans.city), opted_in_at = COALESCE(fans.opted_in_at, EXCLUDED.opted_in_at),
           updated_at = now()
         RETURNING id, phone, xmax = 0 AS inserted`,
        [
          owner,
          phones,
          phones.map((p) => people.get(p)!.name),
          phones.map((p) => people.get(p)!.email),
          phones.map((p) => people.get(p)!.city),
          phones.map((p) => people.get(p)!.optedIn),
        ],
      );
      const fanId = new Map(fans.map((f) => [f.phone, f.id]));

      const { rows: added } = await c.query<{ fan_id: string }>(
        `INSERT INTO tickets (api_key_id, fan_id, event_id, import_id, ref, quantity, amount_paise)
         SELECT $1, f, e, $2, r, q, a FROM unnest($3::text[], $4::bigint[], $5::bigint[], $6::int[], $7::bigint[]) AS u(r, f, e, q, a)
         ON CONFLICT (api_key_id, ref) DO NOTHING
         RETURNING fan_id`,
        [
          owner,
          importId,
          t.map((x) => x.ref),
          t.map((x) => fanId.get(x.phone)!),
          t.map((x) => eventId.get(`${x.event}|${x.date}`)!),
          t.map((x) => x.quantity),
          t.map((x) => x.amountPaise),
        ],
      );
      await c.query(
        `UPDATE fans f SET events_attended = a.events, tickets = a.tickets, spend_paise = a.spend,
                first_attended = a.first, last_attended = a.last
         FROM (SELECT t.fan_id, count(DISTINCT t.event_id)::int AS events, sum(t.quantity)::int AS tickets,
                      sum(t.amount_paise) AS spend, min(e.starts_on) AS first, max(e.starts_on) AS last
               FROM tickets t JOIN events e ON e.id = t.event_id
               WHERE t.fan_id = ANY($1::bigint[]) GROUP BY t.fan_id) a
         WHERE f.id = a.fan_id`,
        [[...new Set(added.map((a) => a.fan_id))]],
      );
      const fansAdded = fans.filter((f) => f.inserted).length;
      const { rows } = await c.query<ImportRow>(
        `UPDATE imports SET fans_added = $2, fans_updated = $3, tickets_added = $4, duplicates = $5 WHERE id = $1
         RETURNING id, filename, rows, fans_added, fans_updated, tickets_added, duplicates, skipped, problems, created_at`,
        [importId, fansAdded, fans.length - fansAdded, added.length, t.length - added.length],
      );
      return toImport(rows[0]!);
    });
  }

  async imports(owner: number, limit: number): Promise<ImportResult[]> {
    const { rows } = await this.pool.query<ImportRow>(
      `SELECT id, filename, rows, fans_added, fans_updated, tickets_added, duplicates, skipped, problems, created_at
       FROM imports WHERE api_key_id = $1 ORDER BY id DESC LIMIT $2`,
      [owner, limit],
    );
    return rows.map(toImport);
  }

  /** Fans, most recent attendees first, optionally only a segment's and matching a name or number. */
  async list(owner: number, o: { rules?: Rules; q?: string; limit: number; offset: number }): Promise<{ fans: Fan[]; total: number }> {
    const where = segmentWhere(owner, o.rules ?? {});
    const params = [...where.params];
    let sql = where.sql;
    if (o.q) {
      params.push(`%${o.q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`, o.q.replace(/\D/g, "") || "-");
      sql += ` AND (f.name ILIKE $${params.length - 1} OR f.phone LIKE '%' || $${params.length} || '%')`;
    }
    // Two queries, not count(*) OVER (): the page reads 25 rows from the index instead of every matching fan.
    const [page, total] = await Promise.all([
      this.pool.query<FanRow>(
        `SELECT ${FAN_COLUMNS} FROM fans f WHERE ${sql}
         ORDER BY f.last_attended DESC NULLS LAST, f.id DESC LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
        [...params, o.limit, o.offset],
      ),
      this.pool.query<{ n: number }>(`SELECT count(*)::int AS n FROM fans f WHERE ${sql}`, params),
    ]);
    return { fans: page.rows.map(toFan), total: total.rows[0]!.n };
  }

  /** How many fans a segment holds, and how many of them can be messaged. */
  async count(owner: number, rules: Rules): Promise<{ fans: number; reachable: number }> {
    const where = segmentWhere(owner, rules);
    const { rows } = await this.pool.query<{ fans: number; reachable: number }>(
      `SELECT count(*)::int AS fans, count(*) FILTER (WHERE ${REACHABLE})::int AS reachable FROM fans f WHERE ${where.sql}`,
      where.params,
    );
    return rows[0]!;
  }

  async events(owner: number): Promise<{ id: number; name: string; date: string; fans: number }[]> {
    const { rows } = await this.pool.query<{ id: string; name: string; date: string; fans: number }>(
      `SELECT e.id, e.name, to_char(e.starts_on, 'YYYY-MM-DD') AS date, count(DISTINCT t.fan_id)::int AS fans
       FROM events e LEFT JOIN tickets t ON t.event_id = e.id
       WHERE e.api_key_id = $1 GROUP BY e.id ORDER BY e.starts_on DESC, e.id DESC LIMIT 200`,
      [owner],
    );
    return rows.map((r) => ({ ...r, id: Number(r.id) }));
  }

  /**
   * A fan sent STOP, or WhatsApp says they stopped this business's messages: no more campaigns, and anything still
   * queued for them is cancelled.
   */
  async optOut(owner: number, phone: string): Promise<boolean> {
    return transaction(this.pool, async (c) => {
      const { rows } = await c.query<{ id: string }>(
        "UPDATE fans SET opted_out_at = COALESCE(opted_out_at, now()), updated_at = now() WHERE api_key_id = $1 AND phone = $2 RETURNING id",
        [owner, phone],
      );
      if (!rows[0]) return false;
      await c.query("UPDATE messages SET status = 'cancelled', error = 'The fan opted out' WHERE fan_id = $1 AND status = 'queued'", [
        rows[0].id,
      ]);
      return true;
    });
  }
}
