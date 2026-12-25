import { expect, test } from "@playwright/test";

// Runs against a running stack (docker compose --profile demo up) whose web app has WEB_API_KEY set and whose worker
// sends to the WhatsApp stand-in. Each run imports its own made-up fans.
test.describe.configure({ mode: "serial" });

const run = Date.now() % 100_000;
// Numbers ending 1 and 2 are read on the stand-in; the third fan gave no consent.
const csv = [
  "Booking ID,Customer Name,Mobile,Event Name,Event Date,Amount (INR),WhatsApp Opt-in",
  `E2E${run}A,Mira E2E,9${String(run).padStart(5, "0")}0001,E2E Night ${run},2026-11-14,₹499,Yes`,
  `E2E${run}B,Neel E2E,9${String(run).padStart(5, "0")}0002,E2E Night ${run},2026-11-14,₹499,Yes`,
  `E2E${run}C,Omar E2E,9${String(run).padStart(5, "0")}0003,E2E Night ${run},2026-11-14,₹499,No`,
].join("\n");

test("pages send security headers and stay out of search engines", async ({ request }) => {
  const res = await request.get("/");
  expect(res.headers()["x-frame-options"]).toBe("DENY");
  expect(res.headers()["content-security-policy"]).toContain("frame-ancestors 'none'");
  expect(await res.text()).toContain('<meta name="robots" content="noindex, nofollow"');
});

test("a venue sets its WhatsApp number and imports a ticketing export", async ({ page }) => {
  await page.goto("/settings");
  await page.getByLabel("Venue name").fill("E2E Venue");
  await page.getByLabel("WhatsApp phone number ID").fill("990001112223");
  await page.getByRole("button", { name: "Save" }).click();
  await expect(page.getByText("Saved")).toBeVisible();

  await page.goto("/");
  await page.getByLabel("Ticketing export (CSV)").setInputFiles({ name: "e2e.csv", mimeType: "text/csv", buffer: Buffer.from(csv) });
  await expect(page.getByText(/Imported e2e\.csv: 3 rows, 3 new fans/)).toBeVisible();
  await page.getByLabel("Search fans").fill("Mira E2E");
  await page.getByRole("button", { name: "Search" }).click();
  await expect(page.getByRole("cell", { name: "Mira E2E" }).first()).toBeVisible();
  await expect(page.getByText("Opted in").first()).toBeVisible();
});

test("a segment counts only fans who opted in as reachable", async ({ page }) => {
  await page.goto("/segments");
  await page.getByLabel("Name").fill(`E2E ${run}`);
  await page.getByLabel(new RegExp(`E2E Night ${run}`)).check();
  await page.getByRole("button", { name: "Check count" }).click();
  await expect(page.getByText("3 fans match; 2 have opted in to WhatsApp.")).toBeVisible();
  await page.getByRole("button", { name: "Save segment" }).click();
  await expect(page.getByText("Segment saved")).toBeVisible();
});

test("a campaign is drafted, previewed, sent and read", async ({ page }) => {
  await page.goto("/segments");
  await page
    .getByRole("row", { name: new RegExp(`E2E ${run}`) })
    .getByRole("link", { name: "Message them" })
    .click();
  await page.getByLabel("Campaign name").fill(`E2E campaign ${run}`);
  await page.getByLabel("What to tell fans").fill("Doors at 8 pm.");
  await page.getByRole("button", { name: "Write with Claude" }).click();
  await expect(page.getByLabel(/Message copy/)).toHaveValue(/Doors at 8 pm\./);
  await expect(page.getByText(/Hi Priya, .*Doors at 8 pm\./)).toBeVisible();
  await page.getByRole("button", { name: "Save campaign" }).click();
  await page.getByRole("button", { name: "Send to 2 fans" }).click();
  await expect(page.getByRole("cell", { name: "Read", exact: true })).toHaveCount(2, { timeout: 20_000 });
  await expect(page.getByRole("cell", { name: "Omar E2E" })).toHaveCount(0);
});

test("an unknown page is a 404", async ({ page }) => {
  expect((await page.goto("/campaigns/999999999"))?.status()).toBe(404);
});
