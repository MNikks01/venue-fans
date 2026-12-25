import { describe, expect, it, vi } from "vitest";
import { createMetrics } from "../../src/lib/metrics.js";
import { asParam, ruleCopy } from "../../src/modules/copy/writer.js";
import { Rules, segmentWhere } from "../../src/modules/segments/rules.js";
import { CloudWhatsApp, payload, SendError } from "../../src/modules/whatsapp/client.js";
import { firstName, type OutMessage } from "../../src/modules/whatsapp/outbox.js";
import { isStop } from "../../src/modules/whatsapp/routes.js";
import { sendMessage } from "../../src/modules/whatsapp/sender.js";

describe("segment rules", () => {
  it("builds parameterised SQL, numbered after the parameters already used", () => {
    const w = segmentWhere(7, { minEvents: 2, cities: ["Pune", "MUMBAI"], eventIds: [3], minSpend: 1500.5, notAttendedWithinDays: 90 }, 1);
    expect(w.params).toEqual([7, 2, 90, ["pune", "mumbai"], [3], 150_050]);
    expect(w.sql).toContain("f.api_key_id = $2");
    expect(w.sql).toContain("f.events_attended >= $3");
    expect(w.sql).toContain("ANY($6::bigint[])");
    expect(w.sql).not.toMatch(/pune|1500/i);
  });
  it("refuses rules no fan could match, and unknown parts", () => {
    expect(Rules.safeParse({ attendedWithinDays: 30, notAttendedWithinDays: 90 }).success).toBe(false);
    expect(Rules.safeParse({ attendedWithinDays: 365, notAttendedWithinDays: 90 }).success).toBe(true);
    expect(Rules.safeParse({ city: "Pune" }).success).toBe(false);
  });
});

describe("copy", () => {
  it("makes text safe as a template parameter", () => {
    expect(asParam("Doors at 8.\n\nBring   a friend\t!")).toBe("Doors at 8. Bring a friend !");
    expect(asParam("x".repeat(900))).toHaveLength(600);
  });
  it("writes the rule copy from the event and the venue's own words", () => {
    expect(
      ruleCopy({ venue: "The Loft", event: "Indie Night", date: "2026-11-14", brief: "Early-bird passes are open.", language: "en" }),
    ).toBe("Indie Night on 14 Nov 2026 at The Loft. Early-bird passes are open.");
    expect(ruleCopy({ venue: "The Loft", event: null, date: null, brief: "New season soon.", language: "hi" })).toBe("New season soon.");
  });
  it("greets by first name", () => {
    expect(firstName("  Priya Sharma ")).toBe("Priya");
    expect(firstName(null)).toBe("there");
  });
  it("hears STOP in English and Hindi", () => {
    for (const t of ["STOP", "stop.", "Stop promotions", "band karo", "बंद करो"]) expect(isStop(t)).toBe(true);
    for (const t of ["don't stop the music", "stopping by", null]) expect(isStop(t)).toBe(false);
  });
});

describe("WhatsApp client", () => {
  const msg = { to: "919876543210", tag: "vfm:1", template: { name: "gig_update", language: "en", params: ["Priya", "Indie Night"] } };
  it("sends a template with the name and copy as body parameters", () => {
    expect(payload(msg)).toMatchObject({
      to: "919876543210",
      biz_opaque_callback_data: "vfm:1",
      template: {
        name: "gig_update",
        language: { code: "en" },
        components: [{ type: "body", parameters: [{ text: "Priya" }, { text: "Indie Night" }] }],
      },
    });
  });
  const reply = (status: number, body: unknown) => () => Promise.resolve(new Response(JSON.stringify(body), { status }));
  const client = (f: typeof fetch) => new CloudWhatsApp("t", { apiVersion: "v27.0", timeoutMs: 1000, fetch: f });
  it("classes failures so only a certain refusal is retried", async () => {
    const failure = (f: typeof fetch) =>
      client(f)
        .send("1", msg)
        .then(
          () => "ok",
          (e: SendError) => e.failure,
        );
    expect(await failure(reply(200, { messages: [{ id: "wamid.1" }] }))).toBe("ok");
    expect(await failure(reply(429, { error: { code: 130429 } }))).toBe("retry");
    expect(await failure(reply(400, { error: { code: 131050 } }))).toBe("opted_out");
    expect(await failure(reply(400, { error: { code: 132001 } }))).toBe("permanent");
    // A 5xx without Meta's own code may come after the message was taken.
    expect(await failure(reply(502, "bad gateway"))).toBe("unconfirmed");
    expect(await failure(() => Promise.reject(new TypeError("fetch failed", { cause: { code: "ECONNREFUSED" } })))).toBe("retry");
    expect(await failure(() => Promise.reject(new DOMException("timed out", "TimeoutError")))).toBe("unconfirmed");
  });
});

describe("sendMessage", () => {
  const m: OutMessage = {
    id: 5,
    owner: 1,
    attempts: 1,
    to: "919876543210",
    firstName: "Priya",
    phoneNumberId: "555",
    template: "t",
    language: "en",
    copy: "c",
  };
  const deps = (failure?: SendError["failure"]) => {
    const outbox = { done: vi.fn(() => Promise.resolve()), retry: vi.fn(() => Promise.resolve()) };
    const optOut = vi.fn(() => Promise.resolve());
    const whatsapp = { enabled: true, send: () => (failure ? Promise.reject(new SendError("x", failure)) : Promise.resolve("wamid.9")) };
    return { outbox, optOut, whatsapp, metrics: createMetrics(), log: { error: () => {} }, maxAttempts: 2, random: () => 1 };
  };
  it("records the WhatsApp id of a sent message", async () => {
    const d = deps();
    await sendMessage(m, d);
    expect(d.outbox.done).toHaveBeenCalledWith(5, "sent", { providerId: "wamid.9" });
  });
  it("retries a refusal with backoff until the attempts run out", async () => {
    const d = deps("retry");
    await sendMessage(m, d);
    expect(d.outbox.retry).toHaveBeenCalledWith(5, 2000, "x");
    await sendMessage({ ...m, attempts: 2 }, d);
    expect(d.outbox.done).toHaveBeenCalledWith(5, "failed", { error: "x" });
  });
  it("never resends an unconfirmed message, and opts out a fan WhatsApp says has stopped", async () => {
    const d = deps("unconfirmed");
    await sendMessage(m, d);
    expect(d.outbox.retry).not.toHaveBeenCalled();
    expect(d.outbox.done).toHaveBeenCalledWith(5, "unconfirmed", { error: "x" });
    const o = deps("opted_out");
    await sendMessage(m, o);
    expect(o.optOut).toHaveBeenCalledWith(1, "919876543210");
  });
  it("skips when WhatsApp is not configured", async () => {
    const d = { ...deps(), whatsapp: { enabled: false, send: () => Promise.reject(new Error("no")) } };
    await sendMessage(m, d);
    expect(d.outbox.done).toHaveBeenCalledWith(5, "skipped", { error: "WhatsApp is not configured" });
  });
});
