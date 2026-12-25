import express from "express";
import type pg from "pg";
import pino from "pino";
import type { Config } from "./config.js";
import { bearerAuth, createBaseApp, finish, perMinute } from "./lib/http.js";
import { idempotency } from "./lib/idempotency.js";
import { createMetrics, type Metrics } from "./lib/metrics.js";
import { ApiKeyRepository } from "./modules/auth/repository.js";
import { CampaignRepository } from "./modules/campaigns/repository.js";
import { campaignRoutes } from "./modules/campaigns/routes.js";
import { copyRoutes } from "./modules/copy/routes.js";
import { type CopyWriter, noCopy } from "./modules/copy/writer.js";
import { FanRepository } from "./modules/fans/repository.js";
import { fanRoutes } from "./modules/fans/routes.js";
import { healthRoutes } from "./modules/health/routes.js";
import { SegmentRepository } from "./modules/segments/repository.js";
import { segmentRoutes } from "./modules/segments/routes.js";
import { VenueRepository } from "./modules/venues/repository.js";
import { venueRoutes } from "./modules/venues/routes.js";
import { OutboxRepository } from "./modules/whatsapp/outbox.js";
import { whatsappRoutes } from "./modules/whatsapp/routes.js";

export interface AppDeps {
  config: Config;
  pool: pg.Pool;
  writer?: CopyWriter;
  metrics?: Metrics;
  /** True once shutdown has begun, so readiness fails while in-flight requests drain. */
  isShuttingDown?: () => boolean;
}

const WEBHOOK = "/webhooks/whatsapp";

/** Composition root: wires modules together. HTTP lives in routes, logic in services, SQL in repositories. */
export function buildApp({ config, pool, writer = noCopy, metrics = createMetrics(), isShuttingDown = () => false }: AppDeps) {
  const app = createBaseApp({
    logLevel: config.LOG_LEVEL,
    trustProxy: config.TRUST_PROXY,
    corsOrigins: config.CORS_ORIGINS,
    httpDuration: metrics.httpDuration,
    redact: ['req.headers["x-hub-signature-256"]'],
  });
  const log = pino({ level: config.LOG_LEVEL });
  const keys = new ApiKeyRepository(pool);
  const authenticate = bearerAuth((k) => keys.findActiveId(k));
  const perKey = (n: number) => perMinute(n, (_req, res) => `key:${res.locals.apiKeyId}`);
  const limit = perKey(config.WRITE_RATE_LIMIT_PER_MINUTE);
  const idempotent = idempotency(pool);
  const fans = new FanRepository(pool);
  const segments = new SegmentRepository(pool, fans);
  const venues = new VenueRepository(pool);
  // The webhook signature is over the exact bytes Meta sent, so that parser keeps them.
  const webhookJson = express.json({ limit: "3mb", verify: (req, _res, buf) => void (req.rawBody = buf) });

  app.use(healthRoutes({ metrics, isShuttingDown, checks: { postgres: () => pool.query("SELECT 1") } }));
  app.use(WEBHOOK, perMinute(config.WEBHOOK_RATE_LIMIT_PER_MINUTE));
  const general = perMinute(config.RATE_LIMIT_PER_MINUTE);
  app.use((req, res, next) => (req.path === WEBHOOK ? next() : general(req, res, next)));
  app.use(
    whatsappRoutes({
      venues,
      fans,
      outbox: new OutboxRepository(pool),
      metrics,
      appSecret: config.WHATSAPP_APP_SECRET,
      verifyToken: config.WHATSAPP_VERIFY_TOKEN,
      json: webhookJson,
      log,
    }),
  );
  app.use(venueRoutes({ repo: venues, authenticate, limit }));
  app.use(
    fanRoutes({
      repo: fans,
      segments,
      metrics,
      authenticate,
      limit,
      idempotent,
      maxImportBytes: config.MAX_IMPORT_BYTES,
      maxImportRows: config.MAX_IMPORT_ROWS,
    }),
  );
  app.use(segmentRoutes({ repo: segments, fans, authenticate, limit, idempotent }));
  app.use(copyRoutes({ writer, venues, metrics, authenticate, limit: perKey(config.COPY_RATE_LIMIT_PER_MINUTE), log }));
  app.use(campaignRoutes({ repo: new CampaignRepository(pool), metrics, authenticate, limit, idempotent }));
  return finish(app);
}
