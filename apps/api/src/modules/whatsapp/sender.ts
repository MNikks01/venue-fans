import type { Metrics } from "../../lib/metrics.js";
import { backoffMs } from "../../lib/retry.js";
import { SendError, type WhatsApp } from "./client.js";
import type { OutboxRepository, OutMessage } from "./outbox.js";

export interface SendDeps {
  outbox: Pick<OutboxRepository, "done" | "retry">;
  optOut: (owner: number, phone: string) => Promise<unknown>;
  whatsapp: WhatsApp;
  metrics: Metrics;
  log: { error(obj: object, msg: string): void };
  maxAttempts: number;
  random?: () => number;
}

/** Echoed back by Meta in every status webhook, so a status finds its message even if the send timed out. */
export const messageTag = (id: number) => `vfm:${id}`;

/** Sends one message. Only a send Meta certainly refused is retried, with backoff, so nobody is messaged twice. */
export async function sendMessage(m: OutMessage, d: SendDeps): Promise<void> {
  const from = m.phoneNumberId;
  const count = (status: string) => d.metrics.whatsapp.inc({ direction: "out", status });
  if (!d.whatsapp.enabled || !from) {
    count("skipped");
    return d.outbox.done(m.id, "skipped", {
      error: d.whatsapp.enabled ? "The venue has no WhatsApp number set" : "WhatsApp is not configured",
    });
  }
  try {
    const providerId = await d.metrics.track("whatsapp", () =>
      d.whatsapp.send(from, {
        to: m.to,
        tag: messageTag(m.id),
        template: { name: m.template, language: m.language, params: [m.firstName, m.copy] },
      }),
    );
    count("sent");
    await d.outbox.done(m.id, "sent", { providerId });
  } catch (err) {
    if (!(err instanceof SendError)) throw err;
    if (err.failure === "retry" && m.attempts < d.maxAttempts) {
      count("retry");
      return d.outbox.retry(m.id, backoffMs(m.attempts, d.random), err.message);
    }
    if (err.failure === "opted_out") await d.optOut(m.owner, m.to);
    const status = err.failure === "unconfirmed" ? "unconfirmed" : "failed";
    count(status);
    d.log.error({ err, messageId: m.id }, "WhatsApp message was not confirmed as sent");
    await d.outbox.done(m.id, status, { error: err.message });
  }
}
