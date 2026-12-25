import express, { Router, type RequestHandler } from "express";
import { z } from "zod";
import { IdParams, line, PageQuery } from "../../lib/params.js";
import type { FanRepository } from "../fans/repository.js";
import type { SegmentRepository } from "./repository.js";
import { Rules } from "./rules.js";

const NewSegment = z.object({ name: line(80), rules: Rules });

export function segmentRoutes(deps: {
  repo: SegmentRepository;
  fans: Pick<FanRepository, "count">;
  authenticate: RequestHandler;
  limit: RequestHandler;
  idempotent: RequestHandler;
}): Router {
  const { repo, authenticate } = deps;
  const router = Router();
  const json = express.json({ limit: "10kb" });
  const key = (res: express.Response) => res.locals.apiKeyId!;

  // How many fans a set of rules would hold, before saving it.
  router.post("/v1/segments/preview", authenticate, json, async (req, res) => {
    res.json(await deps.fans.count(key(res), Rules.parse(req.body)));
  });

  router.post("/v1/segments", authenticate, deps.limit, json, deps.idempotent, async (req, res) => {
    const body = NewSegment.parse(req.body);
    res.status(201).json({ segment: await repo.create(key(res), body.name, body.rules) });
  });

  router.get("/v1/segments", authenticate, async (req, res) => {
    const q = PageQuery.parse(req.query);
    res.json({ ...(await repo.list(key(res), q.limit, q.offset)), limit: q.limit, offset: q.offset });
  });

  router.delete("/v1/segments/:id", authenticate, deps.limit, async (req, res) => {
    const outcome = await repo.remove(key(res), IdParams.parse(req.params).id);
    if (outcome === "missing") return void res.status(404).json({ error: "Segment not found" });
    if (outcome === "in_use") return void res.status(409).json({ error: "A campaign uses this segment, so it is kept" });
    res.status(204).end();
  });

  return router;
}
