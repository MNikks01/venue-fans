import express, { Router, type RequestHandler } from "express";
import { z } from "zod";
import type { Metrics } from "../../lib/metrics.js";
import { line } from "../../lib/params.js";
import type { VenueRepository } from "../venues/repository.js";
import { type CopyWriter, LANGUAGES, ruleCopy } from "./writer.js";

const CopyIn = z.object({
  brief: line(500),
  event: line(200).nullable().default(null),
  date: z.iso.date().nullable().default(null),
  language: z.enum(LANGUAGES).default("en"),
});

/** Drafts campaign copy. Claude writes it when a key is set; if it is not, or the call fails, the rule copy is returned. */
export function copyRoutes(deps: {
  writer: CopyWriter;
  venues: Pick<VenueRepository, "get">;
  metrics: Metrics;
  authenticate: RequestHandler;
  limit: RequestHandler;
  log: { warn(obj: object, msg: string): void };
}): Router {
  const router = Router();
  const json = express.json({ limit: "8kb" });

  router.post("/v1/copy", deps.authenticate, deps.limit, json, async (req, res) => {
    const input = CopyIn.parse(req.body);
    const brief = { ...input, venue: (await deps.venues.get(res.locals.apiKeyId!))?.name ?? "our venue" };
    if (deps.writer.enabled) {
      try {
        const copy = await deps.metrics.track("anthropic", () => deps.writer.write(brief));
        deps.metrics.copies.inc({ by: "claude" });
        return void res.json({ copy, by: "claude" });
      } catch (err) {
        deps.log.warn({ err }, "Claude could not write the copy; using the rule copy");
      }
    }
    deps.metrics.copies.inc({ by: "rules" });
    res.json({ copy: ruleCopy(brief), by: "rules" });
  });

  return router;
}
