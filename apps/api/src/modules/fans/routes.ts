import express, { Router, type RequestHandler } from "express";
import { z } from "zod";
import type { Metrics } from "../../lib/metrics.js";
import { line, PageQuery } from "../../lib/params.js";
import type { SegmentRepository } from "../segments/repository.js";
import type { FanRepository } from "./repository.js";
import { CsvError, readTickets } from "./tickets.js";

const ImportQuery = z.object({ filename: line(200).default("tickets.csv") });
const FanQuery = PageQuery.extend({
  segmentId: z.coerce.number().int().positive().max(Number.MAX_SAFE_INTEGER).optional(),
  q: z.string().trim().max(80).optional(),
});

export function fanRoutes(deps: {
  repo: FanRepository;
  segments: Pick<SegmentRepository, "get">;
  metrics: Metrics;
  authenticate: RequestHandler;
  limit: RequestHandler;
  idempotent: RequestHandler;
  maxImportBytes: number;
  maxImportRows: number;
}): Router {
  const { repo, authenticate } = deps;
  const router = Router();
  const csv = express.text({ type: ["text/csv", "text/plain"], limit: deps.maxImportBytes });
  const key = (res: express.Response) => res.locals.apiKeyId!;

  // A ticketing export, posted as the CSV file itself. Importing the same file twice adds nothing the second time.
  router.post("/v1/imports", authenticate, deps.limit, csv, deps.idempotent, async (req, res) => {
    const { filename } = ImportQuery.parse(req.query);
    if (typeof req.body !== "string" || req.body.trim() === "")
      return void res.status(415).json({ error: "Send the CSV file as the body, with content-type text/csv" });
    let read;
    try {
      read = readTickets(req.body, deps.maxImportRows);
    } catch (err) {
      if (!(err instanceof CsvError)) throw err;
      deps.metrics.imports.inc({ outcome: "refused" });
      return void res.status(422).json({ error: err.message });
    }
    const result = await repo.import(key(res), filename, read);
    deps.metrics.imports.inc({ outcome: "ok" });
    deps.metrics.importRows.inc({ result: "added" }, result.ticketsAdded);
    deps.metrics.importRows.inc({ result: "duplicate" }, result.duplicates);
    deps.metrics.importRows.inc({ result: "skipped" }, result.skipped);
    res.status(201).json({ import: result });
  });

  router.get("/v1/imports", authenticate, async (_req, res) => void res.json({ imports: await repo.imports(key(res), 20) }));

  router.get("/v1/fans", authenticate, async (req, res) => {
    const q = FanQuery.parse(req.query);
    let rules;
    if (q.segmentId !== undefined) {
      const segment = await deps.segments.get(key(res), q.segmentId);
      if (!segment) return void res.status(404).json({ error: "Segment not found" });
      rules = segment.rules;
    }
    const list = await repo.list(key(res), { rules, q: q.q || undefined, limit: q.limit, offset: q.offset });
    res.json({ ...list, limit: q.limit, offset: q.offset });
  });

  router.get("/v1/events", authenticate, async (_req, res) => void res.json({ events: await repo.events(key(res)) }));

  return router;
}
