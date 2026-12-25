import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { apiGet, apiPost, apiPostText, CampaignOneSchema, Id, NotConfigured } from "@/lib/api";

const reply = (status: number, body: unknown) => {
  const calls: RequestInit[] = [];
  const impl: typeof fetch = (_url, init) => {
    calls.push(init ?? {});
    return Promise.resolve(new Response(JSON.stringify(body), { status }));
  };
  return Object.assign(impl, { calls });
};
const Schema = z.object({ watches: z.array(z.object({ id: z.number() })) });

describe("API client", () => {
  beforeEach(() => {
    process.env.WEB_API_KEY = "vf_test";
  });
  afterEach(() => {
    delete process.env.API_URL;
    delete process.env.WEB_API_KEY;
  });

  it("sends the server-side key and validates the response", async () => {
    const f = reply(200, { watches: [] });
    expect(await apiGet("/v1/watches", Schema, f)).toEqual({ watches: [] });
    expect(f.calls[0]!.headers).toMatchObject({ authorization: "Bearer vf_test" });
    await expect(apiGet("/v1/watches", Schema, reply(200, { watches: [{ id: "x" }] }))).rejects.toThrow();
  });

  it("maps 404 to null, shows 4xx messages to forms and throws on 5xx", async () => {
    expect(await apiGet("/x", Schema, reply(404, {}))).toBeNull();
    await expect(apiGet("/x", Schema, reply(503, {}))).rejects.toThrow(/API 503/);
    expect(await apiPost("/v1/watches", {}, reply(400, { error: "text: Required" }))).toEqual({
      ok: false,
      error: "text: Required",
    });
    const invalid = {
      error: "Invalid request",
      issues: { formErrors: [], fieldErrors: { label: ["Too long"], thresholdHours: ["Too small"] } },
    };
    expect(await apiPost("/v1/watches", {}, reply(400, invalid))).toEqual({
      ok: false,
      error: "label: Too long; thresholdHours: Too small",
    });
    expect(await apiPost("/v1/watches", {}, reply(201, { id: 1 }))).toEqual({ ok: true, data: { id: 1 } });
    await expect(apiPost("/v1/watches", {}, reply(500, {}))).rejects.toThrow(/API 500/);
  });

  it("refuses to run without a key or with a malformed API_URL", async () => {
    delete process.env.WEB_API_KEY;
    await expect(apiGet("/x", Schema, reply(200, {}))).rejects.toBeInstanceOf(NotConfigured);
    process.env.WEB_API_KEY = "vf_test";
    process.env.API_URL = "not a url";
    await expect(apiGet("/x", Schema, reply(200, {}))).rejects.toThrow();
  });

  it("accepts only positive integer ids", () => {
    expect(Id.safeParse("12").success).toBe(true);
    for (const bad of ["0", "-1", "1.5", "abc", "../x"]) expect(Id.safeParse(bad).success).toBe(false);
  });

  it("reads a campaign the API sends, and refuses an unknown delivery status", () => {
    const campaign = {
      id: 3,
      name: "Indie Night",
      segment: { id: 1, name: "Regulars" },
      templateName: "gig_update",
      templateLanguage: "en",
      copy: "Doors at 8.",
      copyBy: "claude",
      status: "sending",
      recipients: 2,
      counts: { queued: 1, sending: 0, unconfirmed: 0, sent: 1, delivered: 0, read: 0, skipped: 0, cancelled: 0, failed: 0 },
      sentAt: "2026-12-25T10:00:00Z",
      createdAt: "2026-12-25T09:00:00Z",
    };
    expect(CampaignOneSchema.parse({ campaign }).campaign.counts.sent).toBe(1);
    expect(CampaignOneSchema.safeParse({ campaign: { ...campaign, counts: { bounced: 1 } } }).success).toBe(false);
  });

  it("posts a CSV file as it is, with its own content type", async () => {
    const f = reply(201, { import: {} });
    await apiPostText("/v1/imports", "phone,event,date\n1,a,b", "text/csv", f);
    expect(f.calls[0]).toMatchObject({ method: "POST", body: "phone,event,date\n1,a,b", headers: { "content-type": "text/csv" } });
  });

  it("forwards extra headers on a GET", async () => {
    const f = reply(200, { watches: [] });
    await apiGet("/v1/fans", Schema, f, { "x-forwarded-for": "203.0.113.9" });
    expect(f.calls[0]!.headers).toMatchObject({ "x-forwarded-for": "203.0.113.9", authorization: "Bearer vf_test" });
  });
});
