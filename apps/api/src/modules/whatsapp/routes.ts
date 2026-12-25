import { Router, type RequestHandler } from "express";
import type { Metrics } from "../../lib/metrics.js";
import type { FanRepository } from "../fans/repository.js";
import type { VenueRepository } from "../venues/repository.js";
import { OPTED_OUT } from "./client.js";
import type { OutboxRepository } from "./outbox.js";
import { events, verifySignature, WebhookPayload } from "./webhook.js";

/** Replies that stop all marketing from the venue, in English and Hindi, with or without punctuation. */
export const isStop = (text: string | null) =>
  text !== null &&
  /^(?:stop|stop all|stop promotions|unsubscribe|opt out|band karo|बंद करो|बंद)$/i.test(text.replace(/[.!\s]+$/u, "").trim());

export interface WhatsAppRouteDeps {
  venues: Pick<VenueRepository, "ownerOfNumber">;
  fans: Pick<FanRepository, "optOut">;
  outbox: Pick<OutboxRepository, "statuses">;
  metrics: Metrics;
  /** Unset: the webhook answers 503, so nothing unsigned is ever accepted. */
  appSecret?: string | undefined;
  verifyToken?: string | undefined;
  json: RequestHandler;
  log: { warn(obj: object, msg: string): void };
}

/**
 * The WhatsApp Cloud API webhook. GET is Meta's subscription handshake. POST must carry a valid signature. Delivery
 * statuses move each message forward; a STOP reply, or an opt-out WhatsApp reports, ends the fan's campaigns. All of
 * it is idempotent, so a redelivered webhook changes nothing.
 */
export function whatsappRoutes(d: WhatsAppRouteDeps): Router {
  const router = Router();

  router.get("/webhooks/whatsapp", (req, res) => {
    const { "hub.mode": mode, "hub.verify_token": token, "hub.challenge": challenge } = req.query;
    if (!d.verifyToken) return void res.status(503).json({ error: "WhatsApp is not configured" });
    if (mode !== "subscribe" || token !== d.verifyToken || typeof challenge !== "string" || !/^[\w-]{1,200}$/.test(challenge))
      return void res.status(403).json({ error: "Verification failed" });
    res.type("text/plain").send(challenge);
  });

  router.post("/webhooks/whatsapp", d.json, async (req, res) => {
    if (!d.appSecret) return void res.status(503).json({ error: "WhatsApp is not configured" });
    if (!verifySignature(req.rawBody, req.header("x-hub-signature-256"), d.appSecret))
      return void res.status(401).json({ error: "Invalid signature" });
    const parsed = WebhookPayload.safeParse(req.body);
    if (!parsed.success) return void res.status(400).json({ error: "Unrecognised payload" });
    let handled = 0;
    for (const n of events(parsed.data)) {
      if (!n.messages.length && !n.statuses.length) continue;
      const owner = await d.venues.ownerOfNumber(n.phoneNumberId);
      if (owner === undefined) {
        d.log.warn({ phoneNumberId: n.phoneNumberId }, "WhatsApp event for a number no venue uses");
        continue;
      }
      for (const m of n.messages) {
        const stop = m.phone !== null && isStop(m.text);
        if (stop) await d.fans.optOut(owner, m.phone!);
        d.metrics.whatsapp.inc({ direction: "in", status: stop ? "stop" : "ignored" });
        handled++;
      }
      const changed = await d.outbox.statuses(
        owner,
        n.statuses.map((s) => ({ id: s.outboxId, status: s.status, error: s.error })),
      );
      for (const s of n.statuses) {
        d.metrics.whatsapp.inc({ direction: "out", status: `webhook_${s.status}` });
        const phone = changed.get(s.outboxId);
        if (phone && s.code === OPTED_OUT) await d.fans.optOut(owner, phone);
        handled++;
      }
    }
    res.json({ handled });
  });

  return router;
}
