import type pg from "pg";
import type { FanRepository } from "../fans/repository.js";
import { Rules } from "./rules.js";

export interface Segment {
  id: number;
  name: string;
  rules: Rules;
  createdAt: string;
}
export interface SegmentWithCounts extends Segment {
  fans: number;
  reachable: number;
}
interface Row {
  id: string;
  name: string;
  rules: unknown;
  created_at: Date;
}
// Rules are checked again on the way out, so a row edited by hand cannot reach the SQL builder unchecked.
const toSegment = (r: Row): Segment => ({
  id: Number(r.id),
  name: r.name,
  rules: Rules.parse(r.rules),
  createdAt: r.created_at.toISOString(),
});

export class SegmentRepository {
  constructor(
    private readonly pool: pg.Pool,
    private readonly fans: Pick<FanRepository, "count">,
  ) {}

  async create(owner: number, name: string, rules: Rules): Promise<SegmentWithCounts> {
    const { rows } = await this.pool.query<Row>(
      "INSERT INTO segments (api_key_id, name, rules) VALUES ($1, $2, $3) RETURNING id, name, rules, created_at",
      [owner, name, JSON.stringify(rules)],
    );
    const s = toSegment(rows[0]!);
    return { ...s, ...(await this.fans.count(owner, s.rules)) };
  }

  async get(owner: number, id: number): Promise<Segment | undefined> {
    const { rows } = await this.pool.query<Row>("SELECT id, name, rules, created_at FROM segments WHERE api_key_id = $1 AND id = $2", [
      owner,
      id,
    ]);
    return rows[0] && toSegment(rows[0]);
  }

  /** Every segment with its live counts: they change with each import and opt-out. */
  async list(owner: number, limit: number, offset: number): Promise<{ segments: SegmentWithCounts[]; total: number }> {
    const { rows } = await this.pool.query<Row & { total: string }>(
      `SELECT id, name, rules, created_at, count(*) OVER () AS total FROM segments WHERE api_key_id = $1
       ORDER BY id DESC LIMIT $2 OFFSET $3`,
      [owner, limit, offset],
    );
    const segments = await Promise.all(
      rows.map(async (r) => {
        const s = toSegment(r);
        return { ...s, ...(await this.fans.count(owner, s.rules)) };
      }),
    );
    return { segments, total: Number(rows[0]?.total ?? 0) };
  }

  async remove(owner: number, id: number): Promise<"removed" | "missing" | "in_use"> {
    const { rows } = await this.pool.query<{ used: boolean }>(
      "SELECT EXISTS (SELECT 1 FROM campaigns WHERE segment_id = $2 AND api_key_id = $1) AS used",
      [owner, id],
    );
    if (rows[0]!.used) return "in_use";
    const { rowCount } = await this.pool.query("DELETE FROM segments WHERE api_key_id = $1 AND id = $2", [owner, id]);
    return rowCount ? "removed" : "missing";
  }
}
