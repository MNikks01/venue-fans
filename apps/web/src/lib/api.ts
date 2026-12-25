import { z } from "zod";

const Env = z.object({
  API_URL: z.string().url().default("http://localhost:3000"),
  /** The team's API key. Read only on the server: pages and server actions call the API, the browser never does. */
  WEB_API_KEY: z.string().min(1).optional(),
});
const env = () => Env.parse({ API_URL: process.env.API_URL || undefined, WEB_API_KEY: process.env.WEB_API_KEY || undefined });

export const Id = z.coerce.number().int().positive().max(Number.MAX_SAFE_INTEGER);

const FanSchema = z.object({
  id: z.number(),
  phone: z.string(),
  name: z.string().nullable(),
  email: z.string().nullable(),
  city: z.string().nullable(),
  eventsAttended: z.number(),
  tickets: z.number(),
  spend: z.number(),
  firstAttended: z.string().nullable(),
  lastAttended: z.string().nullable(),
  reachable: z.boolean(),
  optedOut: z.boolean(),
});
export type Fan = z.infer<typeof FanSchema>;
export const FanListSchema = z.object({ fans: z.array(FanSchema), total: z.number() });

const ImportSchema = z.object({
  id: z.number(),
  filename: z.string(),
  rows: z.number(),
  fansAdded: z.number(),
  fansUpdated: z.number(),
  ticketsAdded: z.number(),
  duplicates: z.number(),
  skipped: z.number(),
  problems: z.array(z.object({ row: z.number(), reason: z.string() })),
  createdAt: z.string(),
});
export type Import = z.infer<typeof ImportSchema>;
export const ImportListSchema = z.object({ imports: z.array(ImportSchema) });
export const ImportMadeSchema = z.object({ import: ImportSchema });
export const EventListSchema = z.object({
  events: z.array(z.object({ id: z.number(), name: z.string(), date: z.string(), fans: z.number() })),
});

export const RulesSchema = z.object({
  minEvents: z.number().optional(),
  attendedWithinDays: z.number().optional(),
  notAttendedWithinDays: z.number().optional(),
  cities: z.array(z.string()).optional(),
  eventIds: z.array(z.number()).optional(),
  minSpend: z.number().optional(),
});
export type Rules = z.infer<typeof RulesSchema>;
export const CountsSchema = z.object({ fans: z.number(), reachable: z.number() });
const SegmentSchema = CountsSchema.extend({ id: z.number(), name: z.string(), rules: RulesSchema, createdAt: z.string() });
export type Segment = z.infer<typeof SegmentSchema>;
export const SegmentListSchema = z.object({ segments: z.array(SegmentSchema), total: z.number() });

export const DELIVERY = ["queued", "sending", "unconfirmed", "sent", "delivered", "read", "skipped", "cancelled", "failed"] as const;
export type Delivery = (typeof DELIVERY)[number];
const CampaignSchema = z.object({
  id: z.number(),
  name: z.string(),
  segment: z.object({ id: z.number(), name: z.string() }),
  templateName: z.string(),
  templateLanguage: z.string(),
  copy: z.string(),
  copyBy: z.enum(["claude", "rules", "person"]),
  status: z.enum(["draft", "sending", "sent"]),
  recipients: z.number().nullable(),
  counts: z.record(z.enum(DELIVERY), z.number()),
  sentAt: z.string().nullable(),
  createdAt: z.string(),
});
export type Campaign = z.infer<typeof CampaignSchema>;
export const CampaignListSchema = z.object({ campaigns: z.array(CampaignSchema), total: z.number() });
export const CampaignOneSchema = z.object({ campaign: CampaignSchema });
export const RecipientListSchema = z.object({
  recipients: z.array(
    z.object({ fanId: z.number(), name: z.string().nullable(), phone: z.string(), status: z.enum(DELIVERY), error: z.string().nullable() }),
  ),
  total: z.number(),
});
const VenueSchema = z.object({ name: z.string(), city: z.string().nullable(), whatsappPhoneNumberId: z.string().nullable() });
export type Venue = z.infer<typeof VenueSchema>;
export const VenueOneSchema = z.object({ venue: VenueSchema.nullable() });
export const CopySchema = z.object({ copy: z.string(), by: z.enum(["claude", "rules"]) });

const ErrorBody = z.object({
  error: z.string(),
  issues: z.object({ formErrors: z.array(z.string()), fieldErrors: z.record(z.string(), z.array(z.string())) }).optional(),
});

export class NotConfigured extends Error {}
export const configured = () => Boolean(env().WEB_API_KEY);

async function call(path: string, init: RequestInit, fetchImpl: typeof fetch): Promise<Response> {
  // Long enough for a large ticket import.
  const { API_URL, WEB_API_KEY } = env();
  if (!WEB_API_KEY) throw new NotConfigured("WEB_API_KEY is not set");
  return fetchImpl(new URL(path, API_URL), {
    ...init,
    cache: "no-store",
    signal: AbortSignal.timeout(15_000),
    headers: { authorization: `Bearer ${WEB_API_KEY}`, "content-type": "application/json", ...init.headers },
  });
}

/** Server-side GET validated against the contract above, so API drift fails here, not as a broken page. Null on 404. */
export async function apiGet<T>(
  path: string,
  schema: z.ZodType<T>,
  fetchImpl: typeof fetch = fetch,
  headers: Record<string, string> = {},
): Promise<T | null> {
  const res = await call(path, { headers }, fetchImpl);
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`API ${res.status} for ${path}`);
  return schema.parse(await res.json());
}

const RawBody = z.object({ raw: z.string(), type: z.string() }).strict();
type Written = { ok: true; data: unknown } | { ok: false; error: string };
export const apiPost = (path: string, body: unknown, fetchImpl: typeof fetch = fetch) => send("POST", path, body, fetchImpl);
export const apiPut = (path: string, body: unknown, fetchImpl: typeof fetch = fetch) => send("PUT", path, body, fetchImpl);
export const apiDelete = (path: string, fetchImpl: typeof fetch = fetch) => send("DELETE", path, undefined, fetchImpl);
/** Posts a file's text as it is, such as a CSV export. */
export const apiPostText = (path: string, text: string, type: string, fetchImpl: typeof fetch = fetch) =>
  send("POST", path, { raw: text, type }, fetchImpl);

/** A write for server actions. A 4xx comes back as its message so the form can show it; 5xx throws. */
async function send(method: "POST" | "PUT" | "DELETE", path: string, body: unknown, fetchImpl: typeof fetch): Promise<Written> {
  const raw = RawBody.safeParse(body);
  const init: RequestInit = raw.success
    ? { method, body: raw.data.raw, headers: { "content-type": raw.data.type } }
    : { method, ...(body === undefined ? {} : { body: JSON.stringify(body) }) };
  const res = await call(path, init, fetchImpl);
  if (res.ok) return { ok: true, data: res.status === 204 ? null : await res.json() };
  if (res.status >= 500) throw new Error(`API ${res.status} for ${path}`);
  const parsed = ErrorBody.safeParse(await res.json().catch(() => null));
  if (!parsed.success) return { ok: false, error: `Request failed (${res.status})` };
  // A validation 400 names the fields at fault, e.g. "thresholdHours: Too small".
  const { error, issues } = parsed.data;
  const details = [...(issues?.formErrors ?? []), ...Object.entries(issues?.fieldErrors ?? {}).map(([f, ms]) => `${f}: ${ms.join(", ")}`)];
  return { ok: false, error: details.length ? details.join("; ") : error };
}
