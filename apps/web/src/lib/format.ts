import type { Delivery } from "./api";

/** "2026-12-22T09:00:00Z" as "22 Dec 2026, 09:00 UTC", so the server and the browser agree. */
export const when = (iso: string) =>
  `${new Date(iso).toLocaleString("en-GB", { timeZone: "UTC", day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" })} UTC`;

/** "2026-11-14" as "14 Nov 2026". */
export const day = (iso: string) =>
  new Date(`${iso}T00:00:00Z`).toLocaleDateString("en-GB", { timeZone: "UTC", day: "numeric", month: "short", year: "numeric" });

/** Rupees as India writes them: ₹1,23,456. */
export const rupees = (n: number) => `₹${n.toLocaleString("en-IN", { maximumFractionDigits: 2 })}`;

/** An Indian mobile with the middle hidden: +91 98765 •••10. Other numbers keep their last two digits. */
export function phone(digits: string) {
  if (/^91\d{10}$/.test(digits)) return `+91 ${digits.slice(2, 7)} •••${digits.slice(10)}`;
  return `+${digits.slice(0, digits.length - 6)}••••${digits.slice(-2)}`;
}

export const count = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString("en-IN")} ${n === 1 ? one : many}`;

export const DELIVERY_TEXT: Record<Delivery, string> = {
  queued: "Queued",
  sending: "Sending",
  unconfirmed: "Not confirmed",
  sent: "Sent",
  delivered: "Delivered",
  read: "Read",
  skipped: "Skipped",
  cancelled: "Opted out",
  failed: "Failed",
};
export const DELIVERY_TONE = {
  queued: "neutral",
  sending: "neutral",
  unconfirmed: "warn",
  sent: "neutral",
  delivered: "good",
  read: "good",
  skipped: "warn",
  cancelled: "warn",
  failed: "bad",
} as const satisfies Record<Delivery, string>;

/** A segment's rules in words: "2+ events · Bengaluru, Pune · not since 90 days". */
export function describeRules(
  r: {
    minEvents?: number | undefined;
    attendedWithinDays?: number | undefined;
    notAttendedWithinDays?: number | undefined;
    cities?: string[] | undefined;
    eventIds?: number[] | undefined;
    minSpend?: number | undefined;
  },
  eventName: (id: number) => string = (id) => `event ${id}`,
) {
  const parts = [
    r.minEvents ? `${r.minEvents}+ events` : null,
    r.attendedWithinDays ? `came in the last ${r.attendedWithinDays} days` : null,
    r.notAttendedWithinDays ? `not in the last ${r.notAttendedWithinDays} days` : null,
    r.cities?.length ? r.cities.join(", ") : null,
    r.eventIds?.length ? `went to ${r.eventIds.map(eventName).join(" or ")}` : null,
    r.minSpend ? `spent ${rupees(r.minSpend)}+` : null,
  ].filter(Boolean);
  return parts.length ? parts.join(" · ") : "Every fan";
}

/** The message a fan sees: the template's greeting and footer around the campaign copy. */
export const preview = (firstName: string, copy: string) => `Hi ${firstName}, ${copy}`;
export const FOOTER = "Reply STOP to stop these messages.";
