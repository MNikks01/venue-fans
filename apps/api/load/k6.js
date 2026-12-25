// k6 run -e BASE_URL=http://localhost:3000 -e API_KEY=vf_load_test_key -e APP_SECRET=... apps/api/load/k6.js
// On a scratch database with load/seed.sql, the API started with WHATSAPP_APP_SECRET=$APP_SECRET. Raise
// RATE_LIMIT_PER_MINUTE, WRITE_RATE_LIMIT_PER_MINUTE and WEBHOOK_RATE_LIMIT_PER_MINUTE: every request comes from one address.
// Meta posts delivery statuses (the hot path at send time); venue staff browse fans, segments and campaigns; small
// ticket exports keep arriving.
import http from "k6/http";
import crypto from "k6/crypto";
import { check } from "k6";

const BASE = __ENV.BASE_URL || "http://localhost:3000";
const headers = { authorization: `Bearer ${__ENV.API_KEY}`, "content-type": "application/json" };
const tagged = (name) => ({ headers, tags: { name } });
const pick = (n) => 1 + Math.floor(Math.random() * n);
const STATUSES = ["delivered", "read"];

export const options = {
  scenarios: {
    meta: { executor: "constant-arrival-rate", exec: "webhook", rate: 300, timeUnit: "1s", duration: "40s", preAllocatedVUs: 40 },
    staff: { executor: "constant-vus", exec: "staff", vus: 10, duration: "40s" },
    imports: { executor: "constant-arrival-rate", exec: "importer", rate: 2, timeUnit: "1s", duration: "40s", preAllocatedVUs: 4 },
  },
  thresholds: {
    http_req_failed: ["rate<0.01"],
    "http_req_duration{name:webhook}": ["p(95)<100"],
    "http_req_duration{name:fans}": ["p(95)<200"],
    "http_req_duration{name:search}": ["p(95)<200"],
    "http_req_duration{name:segments}": ["p(95)<300"],
    "http_req_duration{name:preview}": ["p(95)<200"],
    "http_req_duration{name:campaign}": ["p(95)<200"],
    "http_req_duration{name:import}": ["p(95)<500"],
    checks: ["rate>0.99"],
  },
};

const ok = (name, status = 200) => ({ [`${name} ${status}`]: (r) => r.status === status });

// Message ids in the seed run from its first message upward; MESSAGE_BASE is that first id.
const first = Number(__ENV.MESSAGE_BASE || 1);

export function webhook() {
  const statuses = Array.from({ length: 5 }, () => ({
    id: "wamid.load",
    status: STATUSES[pick(2) - 1],
    biz_opaque_callback_data: `vfm:${first + pick(20000) - 1}`,
  }));
  const body = JSON.stringify({
    object: "whatsapp_business_account",
    entry: [{ changes: [{ field: "messages", value: { metadata: { phone_number_id: "555000111" }, statuses } }] }],
  });
  const signature = `sha256=${crypto.hmac("sha256", __ENV.APP_SECRET, body, "hex")}`;
  const r = http.post(`${BASE}/webhooks/whatsapp`, body, {
    headers: { "content-type": "application/json", "x-hub-signature-256": signature },
    tags: { name: "webhook" },
  });
  check(r, ok("webhook"));
}

export function staff() {
  check(http.get(`${BASE}/v1/fans?limit=25&offset=${pick(400) * 25}`, tagged("fans")), ok("fans"));
  check(http.get(`${BASE}/v1/fans?limit=25&q=Fan%20${pick(50000)}`, tagged("search")), ok("search"));
  check(http.get(`${BASE}/v1/segments?limit=10`, tagged("segments")), ok("segments"));
  check(http.post(`${BASE}/v1/segments/preview`, JSON.stringify({ minEvents: 2, cities: ["Pune"] }), tagged("preview")), ok("preview"));
  check(http.get(`${BASE}/v1/campaigns?limit=10`, tagged("campaign")), ok("campaign"));
}

export function importer() {
  const n = Date.now() % 1e6;
  const rows = Array.from(
    { length: 50 },
    (_, i) => `98${String(n).padStart(6, "0")}${String(i).padStart(2, "0")},Fan k6 ${i},k6 show,2026-12-20,499,yes`,
  );
  const r = http.post(`${BASE}/v1/imports?filename=k6.csv`, ["phone,name,event,date,amount,consent", ...rows].join("\n"), {
    headers: { authorization: headers.authorization, "content-type": "text/csv" },
    tags: { name: "import" },
  });
  check(r, ok("import", 201));
}
