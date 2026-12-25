import type pg from "pg";
import { transaction } from "../../lib/tx.js";
import { REACHABLE, Rules, segmentWhere } from "../segments/rules.js";

export const STATUSES = ["queued", "sending", "unconfirmed", "sent", "delivered", "read", "skipped", "cancelled", "failed"] as const;
export type Delivery = (typeof STATUSES)[number];

export interface CampaignIn {
  name: string;
  segmentId: number;
  templateName: string;
  templateLanguage: string;
  copy: string;
  copyBy: "claude" | "rules" | "person";
}
export interface Campaign extends Omit<CampaignIn, "segmentId"> {
  id: number;
  segment: { id: number; name: string };
  /** draft until sent; sending while any message is still queued or going out; then sent. */
  status: "draft" | "sending" | "sent";
  recipients: number | null;
  /** Messages by delivery status. */
  counts: Record<Delivery, number>;
  sentAt: string | null;
  createdAt: string;
}
export interface Recipient {
  fanId: number;
  name: string | null;
  phone: string;
  status: Delivery;
  error: string | null;
}

interface Row {
  id: string;
  name: string;
  segment_id: string;
  segment_name: string;
  template_name: string;
  template_language: string;
  copy: string;
  copy_by: CampaignIn["copyBy"];
  recipients: number | null;
  counts: Partial<Record<Delivery, number>> | null;
  sent_at: Date | null;
  created_at: Date;
}

const SELECT = `SELECT c.id, c.name, c.segment_id, s.name AS segment_name, c.template_name, c.template_language, c.copy, c.copy_by,
  c.recipients, c.sent_at, c.created_at,
  (SELECT jsonb_object_agg(status, n) FROM (SELECT status, count(*)::int AS n FROM messages m WHERE m.campaign_id = c.id GROUP BY status) x) AS counts
  FROM campaigns c JOIN segments s ON s.id = c.segment_id`;

function toCampaign(r: Row): Campaign {
  const counts = Object.fromEntries(STATUSES.map((s) => [s, r.counts?.[s] ?? 0])) as Record<Delivery, number>;
  return {
    id: Number(r.id),
    name: r.name,
    segment: { id: Number(r.segment_id), name: r.segment_name },
    templateName: r.template_name,
    templateLanguage: r.template_language,
    copy: r.copy,
    copyBy: r.copy_by,
    status: !r.sent_at ? "draft" : counts.queued + counts.sending > 0 ? "sending" : "sent",
    recipients: r.recipients,
    counts,
    sentAt: r.sent_at?.toISOString() ?? null,
    createdAt: r.created_at.toISOString(),
  };
}

export class CampaignRepository {
  constructor(private readonly pool: pg.Pool) {}

  /** Undefined if the segment is not this venue's. */
  async create(owner: number, c: CampaignIn): Promise<Campaign | undefined> {
    const { rows } = await this.pool.query<{ id: string }>(
      `INSERT INTO campaigns (api_key_id, segment_id, name, template_name, template_language, copy, copy_by)
       SELECT $1, s.id, $3, $4, $5, $6, $7 FROM segments s WHERE s.id = $2 AND s.api_key_id = $1
       RETURNING id`,
      [owner, c.segmentId, c.name, c.templateName, c.templateLanguage, c.copy, c.copyBy],
    );
    return rows[0] && this.get(owner, Number(rows[0].id));
  }

  async get(owner: number, id: number): Promise<Campaign | undefined> {
    const { rows } = await this.pool.query<Row>(`${SELECT} WHERE c.api_key_id = $1 AND c.id = $2`, [owner, id]);
    return rows[0] && toCampaign(rows[0]);
  }

  async list(owner: number, limit: number, offset: number): Promise<{ campaigns: Campaign[]; total: number }> {
    const { rows } = await this.pool.query<Row & { total: string }>(
      `${SELECT.replace("c.created_at,", "c.created_at, count(*) OVER () AS total,")} WHERE c.api_key_id = $1
       ORDER BY c.id DESC LIMIT $2 OFFSET $3`,
      [owner, limit, offset],
    );
    return { campaigns: rows.map(toCampaign), total: Number(rows[0]?.total ?? 0) };
  }

  /**
   * Queues one message for every reachable fan in the segment, as it stands now. The campaign row is locked and its
   * sent_at set in the same transaction, so a campaign is only ever sent once.
   */
  async send(owner: number, id: number): Promise<Campaign | "missing" | "already_sent" | "no_number" | "nobody"> {
    const outcome = await transaction(this.pool, async (c) => {
      const { rows } = await c.query<{ sent_at: Date | null; rules: unknown; number: string | null }>(
        `SELECT c.sent_at, s.rules, v.wa_phone_number_id AS number FROM campaigns c JOIN segments s ON s.id = c.segment_id
         LEFT JOIN venues v ON v.api_key_id = c.api_key_id
         WHERE c.api_key_id = $1 AND c.id = $2 FOR UPDATE OF c`,
        [owner, id],
      );
      const row = rows[0];
      if (!row) return "missing";
      if (row.sent_at) return "already_sent";
      if (!row.number) return "no_number";
      const where = segmentWhere(owner, Rules.parse(row.rules), 1);
      const queued = await c.query(
        `INSERT INTO messages (campaign_id, api_key_id, fan_id)
         SELECT $1, f.api_key_id, f.id FROM fans f WHERE ${where.sql} AND ${REACHABLE}
         ON CONFLICT DO NOTHING`,
        [id, ...where.params],
      );
      if (!queued.rowCount) return "nobody";
      await c.query("UPDATE campaigns SET sent_at = now(), recipients = $2 WHERE id = $1", [id, queued.rowCount]);
      return "sent";
    });
    return outcome === "sent" ? (await this.get(owner, id))! : outcome;
  }

  async recipients(owner: number, id: number, limit: number, offset: number): Promise<{ recipients: Recipient[]; total: number }> {
    const { rows } = await this.pool.query<{
      fan_id: string;
      name: string | null;
      phone: string;
      status: Delivery;
      error: string | null;
      total: string;
    }>(
      `SELECT m.fan_id, f.name, f.phone, m.status, m.error, count(*) OVER () AS total
       FROM messages m JOIN fans f ON f.id = m.fan_id WHERE m.api_key_id = $1 AND m.campaign_id = $2
       ORDER BY m.id LIMIT $3 OFFSET $4`,
      [owner, id, limit, offset],
    );
    return {
      recipients: rows.map((r) => ({ fanId: Number(r.fan_id), name: r.name, phone: r.phone, status: r.status, error: r.error })),
      total: Number(rows[0]?.total ?? 0),
    };
  }
}
