import { collectDefaultMetrics, Counter, Gauge, Histogram, Registry } from "prom-client";

/** Process, per-route latency, per-dependency health and worker metrics. One registry per process. */
export function createMetrics() {
  const registry = new Registry();
  collectDefaultMetrics({ register: registry });
  const httpDuration = new Histogram({
    name: "http_request_duration_seconds",
    help: "HTTP request duration",
    labelNames: ["method", "route", "status_code"],
    buckets: [0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10],
    registers: [registry],
  });
  const dependencyUp = new Gauge({
    name: "dependency_up",
    help: "1 if the last call to the dependency succeeded",
    labelNames: ["dependency"],
    registers: [registry],
  });
  const dependencyLatency = new Histogram({
    name: "dependency_latency_seconds",
    help: "Latency of calls to a dependency",
    labelNames: ["dependency"],
    buckets: [0.005, 0.01, 0.05, 0.1, 0.5, 1, 5, 30],
    registers: [registry],
  });

  /** Times a call to a dependency and records whether it worked. answered: an error that is a proper answer, such as "not found". */
  async function track<T>(dependency: string, fn: () => Promise<T>, answered: (err: unknown) => boolean = () => false): Promise<T> {
    const end = dependencyLatency.startTimer({ dependency });
    try {
      const result = await fn();
      dependencyUp.set({ dependency }, 1);
      return result;
    } catch (err) {
      dependencyUp.set({ dependency }, answered(err) ? 1 : 0);
      throw err;
    } finally {
      end();
    }
  }

  const imports = new Counter({
    name: "ticket_imports_total",
    help: "Ticketing exports imported, by outcome (ok, refused)",
    labelNames: ["outcome"],
    registers: [registry],
  });
  const importRows = new Counter({
    name: "ticket_import_rows_total",
    help: "Rows of imported exports, by result (added, duplicate, skipped)",
    labelNames: ["result"],
    registers: [registry],
  });
  const copies = new Counter({
    name: "campaign_copy_total",
    help: "Campaign copy drafted, by writer (claude, rules)",
    labelNames: ["by"],
    registers: [registry],
  });
  const campaignsSent = new Counter({ name: "campaigns_sent_total", help: "Campaigns sent", registers: [registry] });
  const whatsapp = new Counter({
    name: "whatsapp_messages_total",
    help: "WhatsApp traffic by direction (out, in) and status (sent, retry, failed, unconfirmed, skipped, webhook_*, stop)",
    labelNames: ["direction", "status"],
    registers: [registry],
  });
  const queueBacklog = new Gauge({
    name: "job_queue_backlog",
    help: "Work waiting for the worker, by queue (messages)",
    labelNames: ["queue"],
    registers: [registry],
  });
  const workerLastLoop = new Gauge({
    name: "worker_last_loop_timestamp_seconds",
    help: "Unix time the worker last completed a poll",
    registers: [registry],
  });

  return { registry, httpDuration, track, imports, importRows, copies, campaignsSent, whatsapp, queueBacklog, workerLastLoop };
}

export type Metrics = ReturnType<typeof createMetrics>;
