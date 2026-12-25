import { describe, expect, it } from "vitest";
import { CsvError, normalisePhone, parseAmount, parseCsv, parseDate, readTickets } from "../../src/modules/fans/tickets.js";

describe("parseCsv", () => {
  it("handles quotes, commas, line breaks, a BOM and CRLF", () => {
    expect(parseCsv('\ufeffa,b\r\n"x, y","say ""hi""\nthere"\r\n\r\n')).toEqual([
      ["a", "b"],
      ["x, y", 'say "hi"\nthere'],
    ]);
    expect(() => parseCsv('a,"b')).toThrow(CsvError);
  });
});

describe("normalisePhone", () => {
  it("adds 91 to a bare Indian mobile and keeps other country codes", () => {
    expect(normalisePhone("98765 43210")).toBe("919876543210");
    expect(normalisePhone("098765-43210")).toBe("919876543210");
    expect(normalisePhone("+91 98765 43210")).toBe("919876543210");
    expect(normalisePhone("+44 7700 900123")).toBe("447700900123");
  });
  it("refuses what is not a mobile number", () => {
    for (const bad of ["", "12345", "5876543210", "+9876543210", "call me", "98765 4321x"]) expect(normalisePhone(bad)).toBeUndefined();
  });
});

describe("parseDate", () => {
  it("reads the formats ticketing exports print, day first", () => {
    expect(parseDate("2026-11-14")).toBe("2026-11-14");
    expect(parseDate("2026-11-14T20:00:00+05:30")).toBe("2026-11-14");
    expect(parseDate("14/11/2026")).toBe("2026-11-14");
    expect(parseDate("04-01-2027 8:00 PM")).toBe("2027-01-04");
    expect(parseDate("14 Nov 2026")).toBe("2026-11-14");
    expect(parseDate("14th November, 2026")).toBe("2026-11-14");
    expect(parseDate("Nov 14, 2026")).toBe("2026-11-14");
  });
  it("refuses impossible dates", () => {
    for (const bad of ["31/02/2026", "2026-13-01", "11/14/2026", "tomorrow", "14 Foo 2026", ""]) expect(parseDate(bad)).toBeUndefined();
  });
});

describe("parseAmount", () => {
  it("reads rupees as paise", () => {
    expect(parseAmount("₹1,499.00")).toBe(149_900);
    expect(parseAmount("Rs. 799")).toBe(79_900);
    expect(parseAmount("INR 500.5")).toBe(50_050);
    expect(parseAmount("")).toBe(0);
    expect(parseAmount("free")).toBeUndefined();
    expect(parseAmount("-100")).toBeUndefined();
  });
});

describe("readTickets", () => {
  const csv = [
    "Booking ID,Customer Name,Mobile,Email,Event Name,Event Date,Qty,Amount (INR),City,WhatsApp Opt-in",
    'BK1,Priya Sharma,98765 43210,Priya@Example.com,Indie Night,14/11/2026,2,"₹1,998",Bengaluru,Yes',
    "BK2,Rahul,+91 91234 56789,not-an-email,Indie Night,14/11/2026,1,999,Pune,no",
    "BK3,Nobody,123,,Indie Night,14/11/2026,1,999,,yes",
    "BK4,Asha,9000000001,,Comedy Hour,someday,1,499,,yes",
  ].join("\n");

  it("maps headers by name, normalises values and reports rows it skips", () => {
    const r = readTickets(csv, 100);
    expect(r).toMatchObject({ rows: 4, skipped: 2 });
    expect(r.problems).toEqual([
      { row: 4, reason: "no readable phone number" },
      { row: 5, reason: 'could not read the date "someday"' },
    ]);
    expect(r.tickets[0]).toEqual({
      ref: "b:BK1",
      phone: "919876543210",
      name: "Priya Sharma",
      email: "priya@example.com",
      city: "Bengaluru",
      optedIn: true,
      event: "Indie Night",
      date: "2026-11-14",
      quantity: 2,
      amountPaise: 199_800,
    });
    expect(r.tickets[1]).toMatchObject({ email: null, optedIn: false });
  });

  it("gives rows without a booking id a stable ref, counting true repeats within a file", () => {
    const rows = ["phone,event,date", "9876543210,Gig,2026-11-14", "9876543210,Gig,2026-11-14"].join("\n");
    const a = readTickets(rows, 10).tickets.map((t) => t.ref);
    expect(a[0]).not.toBe(a[1]);
    expect(readTickets(rows, 10).tickets.map((t) => t.ref)).toEqual(a);
  });

  it("treats a file without an opt-in column as no consent", () => {
    expect(readTickets("phone,event,date\n9876543210,Gig,2026-11-14", 10).tickets[0]!.optedIn).toBe(false);
  });

  it("refuses a file without the needed columns or with too many rows", () => {
    expect(() => readTickets("name,email\nA,a@b.co", 10)).toThrow(/missing phone, event, date/);
    expect(() => readTickets("phone,event,date\n1,a,b\n2,a,b", 1)).toThrow(/2 rows/);
  });
});
