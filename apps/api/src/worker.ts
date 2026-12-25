import { createServer } from "node:http";
import { setTimeout as sleep } from "node:timers/promises";
import pino from "pino";
import { loadConfig } from "./config.js";
import { initErrorTracking } from "./lib/errors.js";
import { closeServer, installShutdown } from "./lib/lifecycle.js";
import { createMetrics } from "./lib/metrics.js";
import { migrate } from "./lib/migrate.js";
import { createPool } from "./lib/pool.js";
import { FanRepository } from "./modules/fans/repository.js";
import { CloudWhatsApp, noWhatsApp } from "./modules/whatsapp/client.js";
import { OutboxRepository } from "./modules/whatsapp/outbox.js";
import { sendMessage } from "./modules/whatsapp/sender.js";

const config = loadConfig();
const log = pino({ level: config.LOG_LEVEL });
initErrorTracking({ dsn: config.SENTRY_DSN, environment: config.APP_ENV, release: config.GIT_SHA });
const pool = createPool(config, log, "venue-fans-worker");
await migrate(pool);
const metrics = createMetrics();
const stop = new AbortController();
const outbox = new OutboxRepository(pool);
const fans = new FanRepository(pool);
const whatsapp = config.WHATSAPP_TOKEN
  ? new CloudWhatsApp(config.WHATSAPP_TOKEN, {
      apiVersion: config.WHATSAPP_API_VERSION,
      timeoutMs: config.WHATSAPP_TIMEOUT_MS,
      baseUrl: config.WHATSAPP_BASE_URL,
    })
  : noWhatsApp;
if (!whatsapp.enabled) log.warn("WHATSAPP_TOKEN is not set: campaign messages are recorded as skipped");
const deps = {
  outbox,
  optOut: (owner: number, phone: string) => fans.optOut(owner, phone),
  whatsapp,
  metrics,
  log,
  maxAttempts: config.JOB_MAX_ATTEMPTS,
};
// Longer than a send can take with its timeout; a message still claimed after it is settled as unconfirmed.
const leaseMs = Math.max(60_000, config.WHATSAPP_TIMEOUT_MS * 3);

let lastLoop = Date.now();
const health = createServer((req, res) => {
  void (async () => {
    if (req.url === "/metrics") {
      res.writeHead(200, { "content-type": metrics.registry.contentType }).end(await metrics.registry.metrics());
      return;
    }
    if (req.url !== "/healthz") return void res.writeHead(404).end();
    const stalled = Date.now() - lastLoop > Math.max(60_000, config.POLL_INTERVAL_MS * 20);
    res.writeHead(stalled ? 503 : 200, { "content-type": "application/json" }).end(JSON.stringify({ status: stalled ? "stalled" : "ok" }));
  })();
});
health.on("error", (err) => {
  log.fatal({ err }, "worker health server failed to start");
  process.exit(1);
});
health.listen(config.WORKER_PORT, config.HOST);

let loopDone: Promise<void> = Promise.resolve();
installShutdown(log, config.SHUTDOWN_TIMEOUT_MS, [
  // Stop claiming and let the batch in flight finish; one cut off by the deadline is settled as unconfirmed.
  async () => {
    stop.abort();
    await loopDone;
  },
  () => closeServer(health),
  () => pool.end(),
]);

let lastSettle = 0;

/** Sends one batch, no faster than SENDS_PER_SECOND. Returns how many it sent. */
async function tick(): Promise<number> {
  if (Date.now() - lastSettle >= 30_000) {
    lastSettle = Date.now();
    const lost = await outbox.settleLost();
    if (lost) log.warn({ lost }, "messages claimed by a stopped worker were marked unconfirmed");
  }
  metrics.queueBacklog.set({ queue: "messages" }, await outbox.backlog());
  const started = Date.now();
  const batch = await outbox.claim(config.WORKER_CONCURRENCY, leaseMs);
  await Promise.all(
    batch.map((m) =>
      sendMessage(m, deps).catch((err: unknown) => log.error({ err, messageId: m.id }, "send crashed; settled after its lease")),
    ),
  );
  const floor = (batch.length * 1000) / config.SENDS_PER_SECOND - (Date.now() - started);
  if (floor > 0) await sleep(floor, undefined, { signal: stop.signal }).catch(() => {});
  return batch.length;
}

async function loop() {
  while (!stop.signal.aborted) {
    let sent = 0;
    try {
      sent = await tick();
    } catch (err) {
      log.error({ err }, "worker tick failed");
    }
    lastLoop = Date.now();
    metrics.workerLastLoop.set(lastLoop / 1000);
    if (sent === 0) await sleep(config.POLL_INTERVAL_MS, undefined, { signal: stop.signal }).catch(() => {});
  }
}

loopDone = loop();
await loopDone;
