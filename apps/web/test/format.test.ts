import { describe, expect, it } from "vitest";
import { day, describeRules, phone, preview, rupees, when } from "../src/lib/format";

describe("format", () => {
  it("shows times in UTC and dates as India writes them", () => {
    expect(when("2026-12-22T09:05:00Z")).toBe("22 Dec 2026, 09:05 UTC");
    expect(day("2026-11-14")).toBe("14 Nov 2026");
    expect(rupees(123456)).toBe("₹1,23,456");
  });
  it("hides the middle of a phone number", () => {
    expect(phone("919876543210")).toBe("+91 98765 •••10");
    expect(phone("447700900123")).toBe("+447700••••23");
  });
  it("describes a segment's rules in words", () => {
    expect(describeRules({})).toBe("Every fan");
    expect(describeRules({ minEvents: 2, cities: ["Pune"], eventIds: [4], minSpend: 1500 }, () => "Indie Night")).toBe(
      "2+ events · Pune · went to Indie Night · spent ₹1,500+",
    );
  });
  it("shows the message as the template sends it", () => expect(preview("Priya", "Doors at 8.")).toBe("Hi Priya, Doors at 8."));
});
