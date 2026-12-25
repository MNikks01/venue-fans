import express, { Router, type RequestHandler } from "express";
import { z } from "zod";
import { line } from "../../lib/params.js";
import type { VenueRepository } from "./repository.js";

const VenueIn = z.object({
  name: line(120),
  city: line(80).nullable().default(null),
  /** The id Meta gives the venue's WhatsApp Business number (not the number itself). */
  whatsappPhoneNumberId: z
    .string()
    .regex(/^\d{5,30}$/, "must be the digits of a WhatsApp phone number id")
    .nullable()
    .default(null),
});

export function venueRoutes(deps: { repo: VenueRepository; authenticate: RequestHandler; limit: RequestHandler }): Router {
  const router = Router();
  const json = express.json({ limit: "4kb" });
  const key = (res: express.Response) => res.locals.apiKeyId!;

  router.get("/v1/venue", deps.authenticate, async (_req, res) => void res.json({ venue: (await deps.repo.get(key(res))) ?? null }));

  router.put("/v1/venue", deps.authenticate, deps.limit, json, async (req, res) => {
    const saved = await deps.repo.save(key(res), VenueIn.parse(req.body));
    if (saved === "taken") return void res.status(409).json({ error: "Another venue already sends from that WhatsApp number" });
    res.json({ venue: saved });
  });

  return router;
}
