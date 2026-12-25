import express, { Router, type RequestHandler } from "express";
import { z } from "zod";
import type { Metrics } from "../../lib/metrics.js";
import { IdParams, line, PageQuery } from "../../lib/params.js";
import { MAX_COPY } from "../copy/writer.js";
import type { CampaignRepository } from "./repository.js";

const NewCampaign = z.object({
  name: line(120),
  segmentId: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
  /** As named in WhatsApp Manager: lower case, digits and underscores. */
  templateName: z.string().regex(/^[a-z0-9_]{1,512}$/, "must be the template's name: lower case letters, digits and _"),
  templateLanguage: z
    .string()
    .regex(/^[a-z]{2,3}(_[A-Z]{2})?$/, "must be a WhatsApp language code such as en, hi or en_US")
    .default("en"),
  // Meta refuses a template parameter with a line break, a tab or four spaces in a row.
  copy: line(MAX_COPY).refine((s) => !/ {4}/.test(s), "cannot hold four spaces in a row"),
  copyBy: z.enum(["claude", "rules", "person"]).default("person"),
});

export function campaignRoutes(deps: {
  repo: CampaignRepository;
  metrics: Metrics;
  authenticate: RequestHandler;
  limit: RequestHandler;
  idempotent: RequestHandler;
}): Router {
  const { repo, authenticate } = deps;
  const router = Router();
  const json = express.json({ limit: "8kb" });
  const key = (res: express.Response) => res.locals.apiKeyId!;

  router.post("/v1/campaigns", authenticate, deps.limit, json, deps.idempotent, async (req, res) => {
    const campaign = await repo.create(key(res), NewCampaign.parse(req.body));
    if (!campaign) return void res.status(404).json({ error: "Segment not found" });
    res.status(201).json({ campaign });
  });

  router.get("/v1/campaigns", authenticate, async (req, res) => {
    const q = PageQuery.parse(req.query);
    res.json({ ...(await repo.list(key(res), q.limit, q.offset)), limit: q.limit, offset: q.offset });
  });

  router.get("/v1/campaigns/:id", authenticate, async (req, res) => {
    const campaign = await repo.get(key(res), IdParams.parse(req.params).id);
    if (!campaign) return void res.status(404).json({ error: "Campaign not found" });
    res.json({ campaign });
  });

  router.get("/v1/campaigns/:id/recipients", authenticate, async (req, res) => {
    const { id } = IdParams.parse(req.params);
    const q = PageQuery.parse(req.query);
    if (!(await repo.get(key(res), id))) return void res.status(404).json({ error: "Campaign not found" });
    res.json({ ...(await repo.recipients(key(res), id, q.limit, q.offset)), limit: q.limit, offset: q.offset });
  });

  // Sending twice is safe: the second call answers 409 and queues nothing.
  router.post("/v1/campaigns/:id/send", authenticate, deps.limit, async (req, res) => {
    const outcome = await repo.send(key(res), IdParams.parse(req.params).id);
    if (outcome === "missing") return void res.status(404).json({ error: "Campaign not found" });
    if (outcome === "already_sent") return void res.status(409).json({ error: "This campaign has already been sent" });
    if (outcome === "no_number") return void res.status(409).json({ error: "Set the venue's WhatsApp number before sending" });
    if (outcome === "nobody") return void res.status(409).json({ error: "Nobody in this segment has opted in to WhatsApp" });
    deps.metrics.campaignsSent.inc();
    res.status(202).json({ campaign: outcome });
  });

  return router;
}
