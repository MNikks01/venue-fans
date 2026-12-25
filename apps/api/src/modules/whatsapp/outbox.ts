import type pg from "pg";
import type { Delivery } from "../campaigns/repository.js";

export interface OutMessage {
  id: number;
  owner: number;
  attempts: number;
  to: string;
  firstName: string;
  /** The venue's WhatsApp Business number; null if it was removed after the campaign was sent. */
  phoneNumberId: string | null;
  template: string;
  language: string;
  copy: string;
}

type Status = "sent" | "delivered" | "read" | "failed";
const RANK: Record<Status, number> = { sent: 1, failed: 2, delivered: 3, read: 4 };

/** A status may only move a message forward: WhatsApp can deliver "read" before "delivered". */
const BEFORE: Record<Status, Delivery[]> = {
  sent: ["queued", "sending", "unconfirmed"],
  delivered: ["queued", "sending", "unconfirmed", "sent", "failed"],
  read: ["queued", "sending", "unconfirmed", "sent", "delivered", "failed"],
  failed: ["queued", "sending", "unconfirmed", "sent"],
};

/** The first word of the fan's name, as the template greets them; "there" when the export had no name. */
export const firstName = (name: string | null) => name?.trim().split(/\s+/)[0]?.slice(0, 40) || "there";

/** Campaign messages waiting for the worker. Claimed with SKIP LOCKED, so workers never take the same one. */
export class OutboxRepository {
  constructor(private readonly pool: pg.Pool) {}

  async claim(limit: number, leaseMs: number): Promise<OutMessage[]> {
    const { rows } = await this.pool.query<{
      id: string;
      api_key_id: string;
      attempts: number;
      phone: string;
      name: string | null;
      wa_phone_number_id: string | null;
      template_name: string;
      template_language: string;
      copy: string;
    }>(
      `WITH due AS (
         SELECT id FROM messages WHERE status = 'queued' AND run_after <= now() ORDER BY run_after, id LIMIT $1 FOR UPDATE SKIP LOCKED
       ), taken AS (
         UPDATE messages m SET status = 'sending', attempts = m.attempts + 1, locked_until = now() + make_interval(secs => $2::float8 / 1000)
         FROM due WHERE m.id = due.id
         RETURNING m.id, m.api_key_id, m.attempts, m.fan_id, m.campaign_id
       )
       SELECT t.id, t.api_key_id, t.attempts, f.phone, f.name, v.wa_phone_number_id, c.template_name, c.template_language, c.copy
       FROM taken t JOIN fans f ON f.id = t.fan_id JOIN campaigns c ON c.id = t.campaign_id
       LEFT JOIN venues v ON v.api_key_id = t.api_key_id
       ORDER BY t.id`,
      [limit, leaseMs],
    );
    return rows.map((r) => ({
      id: Number(r.id),
      owner: Number(r.api_key_id),
      attempts: r.attempts,
      to: r.phone,
      firstName: firstName(r.name),
      phoneNumberId: r.wa_phone_number_id,
      template: r.template_name,
      language: r.template_language,
      copy: r.copy,
    }));
  }

  /** Records a send's result. A status webhook can get here first, and then only the id is added. */
  async done(id: number, status: "sent" | "skipped" | "failed" | "unconfirmed", detail: { providerId?: string; error?: string }) {
    await this.pool.query(
      `UPDATE messages SET provider_id = COALESCE($3, provider_id), locked_until = NULL,
              error = CASE WHEN status = 'sending' THEN $4 ELSE error END,
              status = CASE WHEN status = 'sending' THEN $2 ELSE status END
       WHERE id = $1`,
      [id, status, detail.providerId ?? null, detail.error ?? null],
    );
  }

  async retry(id: number, delayMs: number, error: string) {
    await this.pool.query(
      `UPDATE messages SET status = 'queued', locked_until = NULL, error = $3, run_after = now() + make_interval(secs => $2::float8 / 1000)
       WHERE id = $1 AND status = 'sending'`,
      [id, delayMs, error],
    );
  }

  /** A worker that died mid-send leaves its message claimed. It may have gone out, so it is not sent again. */
  async settleLost(): Promise<number> {
    const { rowCount } = await this.pool.query(
      `UPDATE messages SET status = 'unconfirmed', locked_until = NULL, error = 'The worker stopped while sending'
       WHERE status = 'sending' AND locked_until < now()`,
    );
    return rowCount ?? 0;
  }

  /**
   * Applies a webhook's statuses to the venue's own messages in one statement. Returns the phone of each message that
   * changed, by message id.
   */
  async statuses(owner: number, changes: { id: number; status: Status; error: string | null }[]): Promise<Map<number, string>> {
    // A message can appear twice in one webhook ("read" before "delivered"): keep its furthest status.
    const furthest = new Map<number, (typeof changes)[number]>();
    for (const c of changes) if (RANK[c.status] > RANK[furthest.get(c.id)?.status ?? "sent"] || !furthest.has(c.id)) furthest.set(c.id, c);
    const list = [...furthest.values()];
    if (!list.length) return new Map();
    const { rows } = await this.pool.query<{ id: string; phone: string }>(
      `UPDATE messages m SET status = u.status, error = u.error, locked_until = NULL
       FROM unnest($2::bigint[], $3::text[], $4::text[]) AS u(id, status, error), fans f
       WHERE m.id = u.id AND m.api_key_id = $1 AND f.id = m.fan_id
         AND m.status = ANY(CASE u.status WHEN 'sent' THEN $5::text[] WHEN 'failed' THEN $6::text[] WHEN 'delivered' THEN $7::text[] ELSE $8::text[] END)
       RETURNING m.id, f.phone`,
      [
        owner,
        list.map((c) => c.id),
        list.map((c) => c.status),
        list.map((c) => c.error),
        BEFORE.sent,
        BEFORE.failed,
        BEFORE.delivered,
        BEFORE.read,
      ],
    );
    return new Map(rows.map((r) => [Number(r.id), r.phone]));
  }

  async backlog(): Promise<number> {
    const { rows } = await this.pool.query<{ n: number }>(
      "SELECT count(*)::int AS n FROM messages WHERE status = 'queued' AND run_after <= now()",
    );
    return rows[0]!.n;
  }
}
