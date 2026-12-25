import { createHmac } from "node:crypto";
import pg from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { buildApp } from "../../src/app.js";
import { loadConfig } from "../../src/config.js";
import { createMetrics } from "../../src/lib/metrics.js";
import { migrate } from "../../src/lib/migrate.js";
import { ApiKeyRepository } from "../../src/modules/auth/repository.js";
import { ClaudeCopy, type CopyWriter } from "../../src/modules/copy/writer.js";
import { FanRepository } from "../../src/modules/fans/repository.js";
import { CloudWhatsApp } from "../../src/modules/whatsapp/client.js";
import { OutboxRepository } from "../../src/modules/whatsapp/outbox.js";
import { sendMessage } from "../../src/modules/whatsapp/sender.js";
import { fakeClaude } from "../fake-claude.js";
import { inject } from "../inject.js";

const adminUrl = process.env.DATABASE_URL;
const dbName = `venuefans_test_${process.pid}_${Date.now()}`;
const SECRET = "test-app-secret";
const NUMBER = "106540352242922";

const EXPORT = [
  "Booking ID,Customer Name,Mobile,Event Name,Event Date,Qty,Amount (INR),City,WhatsApp Opt-in",
  'BK1,Priya Sharma,98765 43210,Indie Night,14/11/2026,2,"₹1,998",Bengaluru,Yes',
  "BK2,Priya Sharma,98765 43210,Jazz Sunday,2026-08-02,1,799,Bengaluru,yes",
  "BK3,Rahul Mehta,91234 56789,Indie Night,14/11/2026,1,999,Pune,no",
  "BK4,Asha Rao,90000 00001,Jazz Sunday,2026-08-02,1,799,Bengaluru,yes",
  "BK5,Zoya Khan,90000 00002,Indie Night,14/11/2026,3,2997,Mumbai,yes",
  "BK6,Nobody,123,Indie Night,14/11/2026,1,999,,yes",
].join("\n");

describe.skipIf(!adminUrl)("venue-fans (Postgres)", () => {
  let admin: pg.Pool;
  let pool: pg.Pool;
  let app: ReturnType<typeof buildApp>;
  let build: (o?: { env?: Record<string, string>; writer?: CopyWriter; isShuttingDown?: () => boolean }) => ReturnType<typeof buildApp>;
  let key: string;
  let otherKey: string;
  let dbUrl: string;

  const send = (
    method: "GET" | "POST" | "PUT" | "DELETE",
    url: string,
    payload?: object | string,
    k = key,
    headers: Record<string, string> = {},
  ) => inject(app, { method, url, headers: { authorization: `Bearer ${k}`, ...headers }, ...(payload !== undefined ? { payload } : {}) });
  const importCsv = (csv: string, k = key) => send("POST", "/v1/imports?filename=tickets.csv", csv, k, { "content-type": "text/csv" });
  const webhook = (value: object, secret = SECRET) => {
    const body = JSON.stringify({ object: "whatsapp_business_account", entry: [{ changes: [{ field: "messages", value }] }] });
    const signature = `sha256=${createHmac("sha256", secret).update(body).digest("hex")}`;
    return inject(app, {
      method: "POST",
      url: "/webhooks/whatsapp",
      headers: { "content-type": "application/json", "x-hub-signature-256": signature },
      payload: body,
    });
  };

  /** Stands in for Meta: answers each send with a wamid, or with what the test asks for, and keeps what it was sent. */
  const meta = { sent: [] as { to: string; params: string[] }[], next: [] as (() => Response)[] };
  const whatsapp = new CloudWhatsApp("t", {
    apiVersion: "v27.0",
    timeoutMs: 1000,
    fetch: (_url, init) => {
      const b = JSON.parse(typeof init?.body === "string" ? init.body : "{}") as {
        to: string;
        template: { components: { parameters: { text: string }[] }[] };
      };
      const next = meta.next.shift();
      if (next) return Promise.resolve(next());
      meta.sent.push({ to: b.to, params: b.template.components[0]!.parameters.map((p) => p.text) });
      return Promise.resolve(Response.json({ messages: [{ id: `wamid.${meta.sent.length}` }] }));
    },
  });
  const work = async () => {
    const outbox = new OutboxRepository(pool);
    const fans = new FanRepository(pool);
    const deps = {
      outbox,
      optOut: (o: number, p: string) => fans.optOut(o, p),
      whatsapp,
      metrics: createMetrics(),
      log: { error: () => {} },
      maxAttempts: 3,
      random: () => 0,
    };
    let n = 0;
    for (let batch = await outbox.claim(50, 60_000); batch.length; batch = await outbox.claim(50, 60_000)) {
      await Promise.all(batch.map((m) => sendMessage(m, deps)));
      n += batch.length;
    }
    return n;
  };
  const segment = async (rules: object, name = "Segment", k = key) => {
    const r = await send("POST", "/v1/segments", { name, rules }, k);
    expect(r.statusCode).toBe(201);
    return r.json().segment as { id: number; fans: number; reachable: number };
  };
  const campaign = async (segmentId: number, k = key) => {
    const r = await send("POST", "/v1/campaigns", { name: "Indie Night", segmentId, templateName: "gig_update", copy: "Doors at 8." }, k);
    expect(r.statusCode).toBe(201);
    return r.json().campaign as { id: number };
  };

  beforeAll(async () => {
    admin = new pg.Pool({ connectionString: adminUrl, max: 1 });
    await admin.query(`CREATE DATABASE "${dbName}"`);
    const url = new URL(adminUrl!);
    url.pathname = `/${dbName}`;
    dbUrl = url.toString();
    pool = new pg.Pool({ connectionString: dbUrl, max: 10 });
    await migrate(pool);
    build = (o = {}) =>
      buildApp({
        config: loadConfig({
          DATABASE_URL: dbUrl,
          LOG_LEVEL: "silent",
          WHATSAPP_APP_SECRET: SECRET,
          WHATSAPP_VERIFY_TOKEN: "verify-me-please",
          ...o.env,
        }),
        pool,
        ...(o.writer ? { writer: o.writer } : {}),
        ...(o.isShuttingDown ? { isShuttingDown: o.isShuttingDown } : {}),
      });
    const keys = new ApiKeyRepository(pool);
    key = await keys.create("The Loft");
    otherKey = await keys.create("Another venue");
  });
  beforeEach(() => {
    app = build();
    meta.sent = [];
    meta.next = [];
  });
  afterAll(async () => {
    await pool?.end();
    await admin?.query(`DROP DATABASE IF EXISTS "${dbName}" WITH (FORCE)`);
    await admin?.end();
  });

  it("refuses requests without a valid key", async () => {
    expect((await inject(app, "/v1/fans")).statusCode).toBe(401);
    expect((await send("GET", "/v1/fans", undefined, "vf_nope")).statusCode).toBe(401);
  });

  it("imports a ticketing export, merges fans by phone, and adds nothing the second time", async () => {
    const first = await importCsv(EXPORT);
    expect(first.statusCode).toBe(201);
    expect(first.json().import).toMatchObject({ rows: 6, fansAdded: 4, fansUpdated: 0, ticketsAdded: 5, duplicates: 0, skipped: 1 });
    expect(first.json().import.problems).toEqual([{ row: 7, reason: "no readable phone number" }]);

    const again = (await importCsv(EXPORT)).json().import;
    expect(again).toMatchObject({ fansAdded: 0, fansUpdated: 4, ticketsAdded: 0, duplicates: 5 });

    const { fans, total } = (await send("GET", "/v1/fans?limit=10")).json();
    expect(total).toBe(4);
    expect(fans.find((f: { name: string }) => f.name === "Priya Sharma")).toMatchObject({
      phone: "919876543210",
      eventsAttended: 2,
      tickets: 3,
      spend: 2797,
      firstAttended: "2026-08-02",
      lastAttended: "2026-11-14",
      reachable: true,
    });
    expect(fans.find((f: { name: string }) => f.name === "Rahul Mehta").reachable).toBe(false);
    expect((await send("GET", "/v1/fans?q=priya")).json().total).toBe(1);
    expect((await send("GET", "/v1/fans?q=56789")).json().fans[0].name).toBe("Rahul Mehta");
    expect((await send("GET", "/v1/events")).json().events.map((e: { name: string; fans: number }) => [e.name, e.fans])).toEqual([
      ["Indie Night", 3],
      ["Jazz Sunday", 2],
    ]);
    // Another venue sees none of it.
    expect((await send("GET", "/v1/fans", undefined, otherKey)).json().total).toBe(0);
  });

  it("refuses files it cannot read", async () => {
    expect(await importCsv("name,email\nA,a@b.co")).toMatchObject({ statusCode: 422 });
    expect((await importCsv("name,email\nA,a@b.co")).json().error).toMatch(/missing phone, event, date/);
    expect(await send("POST", "/v1/imports", { not: "csv" })).toMatchObject({ statusCode: 415 });
    const small = build({ env: { MAX_IMPORT_ROWS: "2" } });
    const r = await inject(small, {
      method: "POST",
      url: "/v1/imports",
      headers: { authorization: `Bearer ${key}`, "content-type": "text/csv" },
      payload: EXPORT,
    });
    expect(r.statusCode).toBe(422);
  });

  it("counts segments by rule, and only fans who opted in as reachable", async () => {
    const events = (await send("GET", "/v1/events")).json().events as { id: number; name: string }[];
    const jazz = events.find((e) => e.name === "Jazz Sunday")!.id;
    expect(await segment({})).toMatchObject({ fans: 4, reachable: 3 });
    expect(await segment({ minEvents: 2 })).toMatchObject({ fans: 1, reachable: 1 });
    expect(await segment({ cities: ["bengaluru"] })).toMatchObject({ fans: 2 });
    expect(await segment({ eventIds: [jazz] })).toMatchObject({ fans: 2 });
    expect(await segment({ minSpend: 2000 })).toMatchObject({ fans: 2 });
    expect((await send("POST", "/v1/segments/preview", { cities: ["Pune"] })).json()).toEqual({ fans: 1, reachable: 0 });
    expect((await send("POST", "/v1/segments", { name: "x", rules: { city: "Pune" } })).statusCode).toBe(400);
    // Another venue's segment cannot be used to read fans.
    const mine = await segment({}, "All");
    expect((await send("GET", `/v1/fans?segmentId=${mine.id}`, undefined, otherKey)).statusCode).toBe(404);
  });

  it("sends a campaign once, to reachable fans only, and tracks delivery", async () => {
    const all = await segment({}, "Everyone");
    const c = await campaign(all.id);
    expect((await send("POST", `/v1/campaigns/${c.id}/send`)).json().error).toMatch(/WhatsApp number/);
    expect((await send("PUT", "/v1/venue", { name: "The Loft", city: "Bengaluru", whatsappPhoneNumberId: NUMBER })).statusCode).toBe(200);
    expect((await send("PUT", "/v1/venue", { name: "Copycat", whatsappPhoneNumberId: NUMBER }, otherKey)).statusCode).toBe(409);
    // Another venue cannot send or read it.
    expect((await send("POST", `/v1/campaigns/${c.id}/send`, undefined, otherKey)).statusCode).toBe(404);
    expect((await send("GET", `/v1/campaigns/${c.id}`, undefined, otherKey)).statusCode).toBe(404);

    // Two sends at once: exactly one wins.
    const results = await Promise.all([1, 2, 3].map(() => send("POST", `/v1/campaigns/${c.id}/send`)));
    expect(results.map((r) => r.statusCode).sort()).toEqual([202, 409, 409]);
    expect(results.find((r) => r.statusCode === 202)!.json().campaign).toMatchObject({
      status: "sending",
      recipients: 3,
      counts: { queued: 3 },
    });

    expect(await work()).toBe(3);
    expect(meta.sent.map((s) => s.params[0]).sort()).toEqual(["Asha", "Priya", "Zoya"]);
    expect(meta.sent[0]!.params[1]).toBe("Doors at 8.");
    expect((await send("GET", `/v1/campaigns/${c.id}`)).json().campaign).toMatchObject({ status: "sent", counts: { sent: 3 } });

    // Meta's statuses, out of order and twice: read stays read.
    const { recipients } = (await send("GET", `/v1/campaigns/${c.id}/recipients`)).json();
    const ids = (await pool.query<{ id: string }>("SELECT id FROM messages WHERE campaign_id = $1 ORDER BY id", [c.id])).rows.map(
      (r) => r.id,
    );
    const status = (id: string, s: string, errors?: object[]) => ({
      id: `wamid.x`,
      status: s,
      biz_opaque_callback_data: `vfm:${id}`,
      ...(errors ? { errors } : {}),
    });
    const value = (statuses: object[]) => ({ metadata: { phone_number_id: NUMBER }, statuses });
    expect((await webhook(value([status(ids[0]!, "read"), status(ids[0]!, "delivered"), status(ids[1]!, "delivered")]))).statusCode).toBe(
      200,
    );
    expect((await webhook(value([status(ids[0]!, "read")]))).statusCode).toBe(200);
    expect(
      (await webhook(value([status(ids[2]!, "failed", [{ code: 131050, title: "User stopped marketing messages" }])]))).statusCode,
    ).toBe(200);
    const counts = (await send("GET", `/v1/campaigns/${c.id}`)).json().campaign.counts;
    expect(counts).toMatchObject({ read: 1, delivered: 1, failed: 1, sent: 0 });
    expect(recipients).toHaveLength(3);
    // The fan WhatsApp reported as opted out is no longer reachable.
    expect((await send("POST", "/v1/segments/preview", {})).json()).toEqual({ fans: 4, reachable: 2 });
  });

  it("checks the webhook's signature and Meta's handshake", async () => {
    expect((await webhook({ metadata: { phone_number_id: NUMBER }, statuses: [] }, "wrong-secret")).statusCode).toBe(401);
    expect((await inject(app, "/webhooks/whatsapp?hub.mode=subscribe&hub.verify_token=verify-me-please&hub.challenge=abc123")).body).toBe(
      "abc123",
    );
    expect((await inject(app, "/webhooks/whatsapp?hub.mode=subscribe&hub.verify_token=wrong&hub.challenge=abc")).statusCode).toBe(403);
    const unconfigured = build({ env: { WHATSAPP_APP_SECRET: "" } });
    expect(
      (
        await inject(unconfigured, {
          method: "POST",
          url: "/webhooks/whatsapp",
          headers: { "content-type": "application/json" },
          payload: "{}",
        })
      ).statusCode,
    ).toBe(503);
  });

  it("stops a fan's messages when they reply STOP, cancelling what is queued", async () => {
    const all = await segment({}, "Everyone again");
    const c = await campaign(all.id);
    expect((await send("POST", `/v1/campaigns/${c.id}/send`)).json().campaign.recipients).toBe(2);
    const stop = await webhook({
      metadata: { phone_number_id: NUMBER },
      messages: [{ id: "wamid.in1", from: "919876543210", type: "text", text: { body: "STOP" } }],
    });
    expect(stop.json()).toEqual({ handled: 1 });
    expect(await work()).toBe(1);
    expect((await send("GET", `/v1/campaigns/${c.id}`)).json().campaign.counts).toMatchObject({ sent: 1, cancelled: 1 });
    expect((await send("GET", "/v1/fans?q=priya")).json().fans[0]).toMatchObject({ reachable: false, optedOut: true });
    // A later import with "yes" does not undo STOP.
    await importCsv(EXPORT);
    expect((await send("GET", "/v1/fans?q=priya")).json().fans[0].reachable).toBe(false);
    // Nobody left who can be messaged in a Pune-only segment.
    const pune = await segment({ cities: ["Pune"] }, "Pune");
    expect((await send("POST", `/v1/campaigns/${(await campaign(pune.id)).id}/send`)).statusCode).toBe(409);
  });

  it("retries a send Meta refused, and never resends one it may have taken", async () => {
    await importCsv("phone,name,event,date,city,consent\n9811122233,Kabir Das,Comedy Hour,2026-12-01,Delhi,yes");
    const zoya = await segment({ cities: ["Delhi"] }, "Delhi");
    const c = await campaign(zoya.id);
    await send("POST", `/v1/campaigns/${c.id}/send`);
    meta.next.push(() => Response.json({ error: { code: 130429 } }, { status: 429 }));
    // random() is 0 in work(), so the backoff is 0 ms and the retry is due at once.
    expect(await work()).toBe(2);
    expect((await send("GET", `/v1/campaigns/${c.id}`)).json().campaign.counts.sent).toBe(1);

    const again = await campaign(zoya.id);
    await send("POST", `/v1/campaigns/${again.id}/send`);
    meta.next.push(() => new Response("bad gateway", { status: 502 }));
    expect(await work()).toBe(1);
    expect((await send("GET", `/v1/campaigns/${again.id}`)).json().campaign.counts).toMatchObject({ unconfirmed: 1, sent: 0 });
  });

  it("keeps segments a campaign uses, and checks campaign input", async () => {
    const s = await segment({}, "Kept");
    await campaign(s.id);
    expect((await send("DELETE", `/v1/segments/${s.id}`)).statusCode).toBe(409);
    const unused = await segment({}, "Unused");
    expect((await send("DELETE", `/v1/segments/${unused.id}`)).statusCode).toBe(204);
    expect((await send("DELETE", `/v1/segments/${unused.id}`)).statusCode).toBe(404);
    const bad = { name: "x", segmentId: s.id, templateName: "Gig Update", copy: "ok" };
    expect((await send("POST", "/v1/campaigns", bad)).statusCode).toBe(400);
    expect((await send("POST", "/v1/campaigns", { ...bad, templateName: "gig", copy: "two\nlines" })).statusCode).toBe(400);
    expect((await send("POST", "/v1/campaigns", { ...bad, templateName: "gig" }, otherKey)).statusCode).toBe(404);
  });

  it("replays a create retried with the same Idempotency-Key", async () => {
    const s = await segment({}, "Idem");
    const body = { name: "Once", segmentId: s.id, templateName: "gig", copy: "Hi" };
    const a = await send("POST", "/v1/campaigns", body, key, { "idempotency-key": "create-once-123" });
    const b = await send("POST", "/v1/campaigns", body, key, { "idempotency-key": "create-once-123" });
    expect(b.headers["idempotent-replayed"]).toBe("true");
    expect(b.json().campaign.id).toBe(a.json().campaign.id);
    expect(
      (await send("POST", "/v1/campaigns", { ...body, name: "Other" }, key, { "idempotency-key": "create-once-123" })).statusCode,
    ).toBe(422);
  });

  it("drafts copy with Claude, and with the rules when Claude is not set or fails", async () => {
    const brief = { brief: "Early-bird passes are open till Friday.", event: "Indie Night", date: "2026-11-14" };
    expect((await send("POST", "/v1/copy", brief)).json()).toEqual({
      copy: "Indie Night on 14 Nov 2026 at The Loft. Early-bird passes are open till Friday.",
      by: "rules",
    });
    const claude = await fakeClaude([
      { json: { copy: "Indie Night is back on\n14 Nov 🎸 Early-bird passes close Friday." } },
      { status: 500 },
      { status: 500 },
      { status: 500 },
    ]);
    try {
      app = build({ writer: new ClaudeCopy("k", "claude-sonnet-5-6", 5000, claude.url) });
      expect((await send("POST", "/v1/copy", { ...brief, language: "hinglish" })).json()).toEqual({
        copy: "Indie Night is back on 14 Nov 🎸 Early-bird passes close Friday.",
        by: "claude",
      });
      expect(claude.sent[0]!.content).toContain("<brief>Early-bird passes are open till Friday.</brief>");
      expect(claude.sent[0]!.content).toContain("Language: hinglish");
      expect((await send("POST", "/v1/copy", brief)).json().by).toBe("rules");
    } finally {
      await claude.close();
    }
    expect((await send("POST", "/v1/copy", { brief: "" })).statusCode).toBe(400);
  });

  it("is not ready while draining, and serves metrics", async () => {
    expect((await inject(app, "/readyz")).json()).toEqual({ status: "ready" });
    expect((await inject(build({ isShuttingDown: () => true }), "/readyz")).statusCode).toBe(503);
    const down = buildApp({
      config: loadConfig({ DATABASE_URL: dbUrl, LOG_LEVEL: "silent" }),
      pool: new pg.Pool({ connectionString: "postgres://x:y@127.0.0.1:1/z", connectionTimeoutMillis: 200 }),
    });
    expect((await inject(down, "/readyz")).statusCode).toBe(503);
    const metrics = (await inject(app, "/metrics")).body;
    expect(metrics).toContain("http_request_duration_seconds");
    expect(metrics).toContain('dependency_up{dependency="postgres"} 1');
  });
});
