import type pg from "pg";
import { z } from "zod";

const PgError = z.object({ code: z.string() });

export interface Venue {
  name: string;
  city: string | null;
  whatsappPhoneNumberId: string | null;
}

export class VenueRepository {
  constructor(private readonly pool: pg.Pool) {}

  async get(owner: number): Promise<Venue | undefined> {
    const { rows } = await this.pool.query<{ name: string; city: string | null; wa_phone_number_id: string | null }>(
      "SELECT name, city, wa_phone_number_id FROM venues WHERE api_key_id = $1",
      [owner],
    );
    return rows[0] && { name: rows[0].name, city: rows[0].city, whatsappPhoneNumberId: rows[0].wa_phone_number_id };
  }

  /** Saves the venue. Returns "taken" if another venue already sends from that WhatsApp number. */
  async save(owner: number, v: Venue): Promise<Venue | "taken"> {
    try {
      await this.pool.query(
        `INSERT INTO venues (api_key_id, name, city, wa_phone_number_id) VALUES ($1, $2, $3, $4)
         ON CONFLICT (api_key_id) DO UPDATE SET name = $2, city = $3, wa_phone_number_id = $4, updated_at = now()`,
        [owner, v.name, v.city, v.whatsappPhoneNumberId],
      );
      return v;
    } catch (err) {
      if (PgError.safeParse(err).data?.code === "23505") return "taken";
      throw err;
    }
  }

  async ownerOfNumber(phoneNumberId: string): Promise<number | undefined> {
    const { rows } = await this.pool.query<{ api_key_id: string }>("SELECT api_key_id FROM venues WHERE wa_phone_number_id = $1", [
      phoneNumberId,
    ]);
    return rows[0] && Number(rows[0].api_key_id);
  }
}
