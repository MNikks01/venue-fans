import { createHash } from "node:crypto";

export class CsvError extends Error {}

/** RFC 4180 CSV: quoted cells may hold commas, quotes ("") and line breaks. Blank lines are dropped. */
export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;
  const endRow = () => {
    row.push(cell);
    if (row.some((c) => c.trim() !== "")) rows.push(row.map((c) => c.trim()));
    [row, cell] = [[], ""];
  };
  for (let i = text.startsWith("\ufeff") ? 1 : 0; i < text.length; i++) {
    const c = text[i]!;
    if (quoted) {
      if (c !== '"') cell += c;
      else if (text[i + 1] === '"') cell += text[++i]!;
      else quoted = false;
    } else if (c === '"' && cell.trim() === "") [cell, quoted] = ["", true];
    else if (c === ",") {
      row.push(cell);
      cell = "";
    } else if (c === "\n") endRow();
    else if (c !== "\r") cell += c;
  }
  if (quoted) throw new CsvError("A quoted cell is never closed");
  endRow();
  return rows;
}

/** Digits with a country code. A bare 10-digit Indian mobile (or one written 0XXXXXXXXXX) gets 91. */
export function normalisePhone(raw: string): string | undefined {
  if (!/^\+?[\d\s().-]+$/.test(raw.trim())) return undefined;
  const d = raw.replace(/\D/g, "");
  if (!raw.trim().startsWith("+") && /^0?[6-9]\d{9}$/.test(d)) return `91${d.slice(-10)}`;
  return /^[1-9]\d{10,14}$/.test(d) ? d : undefined;
}

const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];

/** An event date as ticketing exports print it: 2026-11-14, 14/11/2026 (day first, as in India), 14 Nov 2026 or Nov 14, 2026. */
export function parseDate(raw: string): string | undefined {
  const s = raw.trim().toLowerCase().replace(/,/g, " ").replace(/\s+/g, " ");
  let y: number, m: number, d: number;
  let r: RegExpExecArray | null;
  if ((r = /^(\d{4})-(\d{1,2})-(\d{1,2})(?:[t ].*)?$/.exec(s))) [y, m, d] = [+r[1]!, +r[2]!, +r[3]!];
  else if ((r = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})(?: .*)?$/.exec(s))) [d, m, y] = [+r[1]!, +r[2]!, +r[3]!];
  else if ((r = /^(\d{1,2})(?:st|nd|rd|th)?[ -]([a-z]{3})[a-z]*[ -](\d{4})(?: .*)?$/.exec(s)))
    [d, m, y] = [+r[1]!, MONTHS.indexOf(r[2]!) + 1, +r[3]!];
  else if ((r = /^([a-z]{3})[a-z]* (\d{1,2})(?:st|nd|rd|th)? (\d{4})(?: .*)?$/.exec(s)))
    [m, d, y] = [MONTHS.indexOf(r[1]!) + 1, +r[2]!, +r[3]!];
  else return undefined;
  const date = new Date(Date.UTC(y, m - 1, d));
  if (m < 1 || y < 2000 || y > 2100 || date.getUTCMonth() !== m - 1 || date.getUTCDate() !== d) return undefined;
  return date.toISOString().slice(0, 10);
}

/** ₹1,499.00, Rs. 799, INR 500 or 1499 as paise. Blank is free. */
export function parseAmount(raw: string): number | undefined {
  const s = raw.replace(/₹|rs\.?|inr|,|\s/gi, "");
  if (s === "") return 0;
  if (!/^\d{1,9}(\.\d{1,2})?$/.test(s)) return undefined;
  return Math.round(Number(s) * 100);
}

const YES = /^(?:y|yes|true|1|opted[- ]?in|subscribed|agreed?)$/i;

const COLUMNS = {
  name: /^(?:full |customer |attendee |buyer |guest )?name$/i,
  phone: /^(?:phone|mobile|phone number|mobile number|mobile no\.?|contact|contact number|whatsapp|whatsapp number)$/i,
  email: /^(?:e-?mail|email address|email id)$/i,
  event: /^(?:event|event name|show|show name|title|event title)$/i,
  date: /^(?:date|event date|show date|start date)$/i,
  quantity: /^(?:qty|quantity|tickets|no\.? of tickets|ticket count)$/i,
  amount: /^(?:amount|price|total|amount paid|ticket price|total amount)(?: ?\((?:inr|₹|rs\.?)\))?$/i,
  ref: /^(?:booking id|booking ref|booking reference|order id|order no\.?|ticket id|ticket no\.?|reference|ref)$/i,
  city: /^city$/i,
  optIn: /^(?:whatsapp opt[- ]?in|opt[- ]?in|marketing consent|consent|whatsapp consent)$/i,
} as const;
type Column = keyof typeof COLUMNS;
const REQUIRED: Column[] = ["phone", "event", "date"];

export interface TicketRow {
  ref: string;
  phone: string;
  name: string | null;
  email: string | null;
  city: string | null;
  /** Only a column that says yes counts; a missing column is not consent. */
  optedIn: boolean;
  event: string;
  date: string;
  quantity: number;
  amountPaise: number;
}
export interface Problem {
  /** The line in the file, counting the header as 1. */
  row: number;
  reason: string;
}

const cut = (s: string, max: number) => s.replace(/[\x00-\x1f\x7f]/g, " ").slice(0, max) || null;

/** Reads a ticketing export. Rows that cannot be read are skipped and reported; the rest are kept. */
export function readTickets(text: string, maxRows: number): { tickets: TicketRow[]; rows: number; problems: Problem[]; skipped: number } {
  const all = parseCsv(text);
  const header = all[0] ?? [];
  const at = Object.fromEntries(Object.entries(COLUMNS).map(([k, re]) => [k, header.findIndex((c) => re.test(c))])) as Record<
    Column,
    number
  >;
  const missing = REQUIRED.filter((k) => at[k] < 0);
  if (missing.length) throw new CsvError(`The first row must name the columns: missing ${missing.join(", ")}`);
  const body = all.slice(1);
  if (body.length > maxRows) throw new CsvError(`The file has ${body.length} rows; the most in one import is ${maxRows}`);

  const problems: Problem[] = [];
  let skipped = 0;
  const seen = new Map<string, number>();
  const tickets = body.flatMap((r, i): TicketRow[] => {
    const get = (k: Column) => (at[k] >= 0 ? (r[at[k]] ?? "") : "");
    const skip = (reason: string) => {
      skipped++;
      if (problems.length < 20) problems.push({ row: i + 2, reason });
      return [];
    };
    const phone = normalisePhone(get("phone"));
    if (!phone) return skip("no readable phone number");
    const event = cut(get("event"), 200);
    if (!event) return skip("no event name");
    const date = parseDate(get("date"));
    if (!date) return skip(`could not read the date "${get("date").slice(0, 30)}"`);
    const amountPaise = parseAmount(get("amount"));
    if (amountPaise === undefined) return skip(`could not read the amount "${get("amount").slice(0, 30)}"`);
    const q = get("quantity");
    const quantity = q === "" ? 1 : /^\d{1,4}$/.test(q) && +q > 0 ? +q : undefined;
    if (quantity === undefined) return skip(`could not read the quantity "${q.slice(0, 10)}"`);
    const given = cut(get("ref"), 120);
    // Without a booking id, the same row seen again in this file is a second purchase; in a later import it is not.
    const key = [phone, event.toLowerCase(), date, quantity, amountPaise].join("|");
    const n = (seen.get(key) ?? 0) + 1;
    seen.set(key, n);
    const ref = given ? `b:${given}` : `h:${createHash("sha256").update(`${key}|${n}`).digest("hex").slice(0, 32)}`;
    const email = cut(get("email"), 200);
    return [
      {
        ref,
        phone,
        name: cut(get("name"), 120),
        email: email && /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email) ? email.toLowerCase() : null,
        city: cut(get("city"), 80),
        optedIn: YES.test(get("optIn")),
        event,
        date,
        quantity,
        amountPaise,
      },
    ];
  });
  return { tickets, rows: body.length, problems, skipped };
}
