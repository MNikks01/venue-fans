import { describe, expect, it } from "vitest";
import { loadConfig } from "../../src/config.js";

const base = { DATABASE_URL: "postgres://u:p@localhost:5432/db" };

describe("loadConfig", () => {
  it("applies safe defaults", () => {
    const c = loadConfig(base);
    expect(c).toMatchObject({ PORT: 3000, WRITE_RATE_LIMIT_PER_MINUTE: 60, COPY_RATE_LIMIT_PER_MINUTE: 20, WHATSAPP_API_VERSION: "v27.0" });
    expect(c.WHATSAPP_TOKEN).toBeUndefined();
    expect(c.ANTHROPIC_API_KEY).toBeUndefined();
  });
  it("treats empty strings as unset", () => {
    const c = loadConfig({ ...base, WHATSAPP_TOKEN: "", ANTHROPIC_API_KEY: "", WHATSAPP_BASE_URL: "" });
    expect(c.WHATSAPP_TOKEN).toBeUndefined();
    expect(c.ANTHROPIC_API_KEY).toBeUndefined();
    expect(c.WHATSAPP_BASE_URL).toBeUndefined();
  });
  it("fails fast on bad values", () => {
    expect(() => loadConfig({})).toThrow(/DATABASE_URL/);
    expect(() => loadConfig({ ...base, WHATSAPP_API_VERSION: "27" })).toThrow(/WHATSAPP_API_VERSION/);
    // A short app secret is guessable, and the webhook trusts whatever it signs.
    expect(() => loadConfig({ ...base, WHATSAPP_APP_SECRET: "short" })).toThrow(/WHATSAPP_APP_SECRET/);
  });
});
