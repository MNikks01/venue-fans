// Writes a made-up ticketing export for one venue: a year of shows, the same fans coming back, a few unreadable rows.
// Every person and number is invented (seeded, so each run gives the same file).
// Usage: node demo/make-export.mjs <out.csv>
import { writeFileSync } from "node:fs";

// mulberry32: a small seeded generator that stays exact in 32-bit integer maths.
let seed = 20261225;
const rand = () => {
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32;
};
const pick = (xs) => xs[Math.floor(rand() * xs.length)];

const first = [
  "Aarav",
  "Priya",
  "Rohan",
  "Ananya",
  "Kabir",
  "Isha",
  "Vikram",
  "Meera",
  "Arjun",
  "Zoya",
  "Neha",
  "Siddharth",
  "Tara",
  "Rahul",
  "Aditi",
  "Karan",
  "Riya",
  "Dev",
  "Sana",
  "Nikhil",
  "Pooja",
  "Aman",
  "Diya",
  "Varun",
  "Kavya",
  "Farhan",
  "Ira",
  "Yash",
  "Nisha",
  "Om",
];
const last = [
  "Sharma",
  "Iyer",
  "Reddy",
  "Khan",
  "Nair",
  "Mehta",
  "Rao",
  "Gupta",
  "Menon",
  "Das",
  "Kulkarni",
  "Singh",
  "Bose",
  "Pillai",
  "Shetty",
  "Joshi",
];
const cities = ["Bengaluru", "Bengaluru", "Bengaluru", "Bengaluru", "Mysuru", "Chennai", "Hyderabad", "Pune"];
const events = [
  ["Indie Night: Local Train", "14/03/2026", 899],
  ["Jazz Sunday", "2026-04-19", 699],
  ["Stand-up Saturday", "16 May 2026", 499],
  ["Techno Basement", "2026-06-27", 999],
  ["Bollywood Retro Night", "15/08/2026", 799],
  ["Open Mic", "2026-09-12", 299],
  ["Indie Night: Monsoon Edition", "10 Oct 2026", 899],
  ["Diwali Disco", "07/11/2026", 1299],
];

const fans = Array.from({ length: 1800 }, (_, i) => ({
  name: `${pick(first)} ${pick(last)}`,
  // A number ending 000 is one the WhatsApp stand-in reports as having stopped business messages.
  phone: i % 450 === 7 ? `9${String(800000 + i).padStart(6, "0")}000` : `9${String(Math.floor(rand() * 1e9)).padStart(9, "0")}`,
  city: pick(cities),
  optIn: rand() < 0.68 ? "Yes" : "No",
  loyalty: rand(),
}));

const rows = [
  ["Booking ID", "Customer Name", "Mobile", "Email", "Event Name", "Event Date", "Qty", "Amount (INR)", "City", "WhatsApp Opt-in"],
];
let booking = 41000;
for (const [e, [event, date, price]] of events.entries()) {
  for (const f of fans) {
    // Loyal fans come to most shows; the rest drift off over the year.
    const chance = f.loyalty > 0.8 ? 0.7 : f.loyalty > 0.4 ? 0.3 - e * 0.02 : 0.12 - e * 0.012;
    if (rand() > chance) continue;
    const qty = rand() < 0.7 ? 1 : rand() < 0.8 ? 2 : 4;
    const mobile = rand() < 0.5 ? `${f.phone.slice(0, 5)} ${f.phone.slice(5)}` : rand() < 0.5 ? `+91${f.phone}` : f.phone;
    const email = rand() < 0.6 ? `${f.name.toLowerCase().replace(" ", ".")}${Math.floor(rand() * 90 + 10)}@example.com` : "";
    rows.push([`BK${booking++}`, f.name, mobile, email, event, date, qty, `₹${(qty * price).toLocaleString("en-IN")}`, f.city, f.optIn]);
  }
}
// What real exports carry too: a walk-in with no number, and a typo'd one.
rows.push([`BK${booking++}`, "Walk-in", "", "", "Diwali Disco", "07/11/2026", 1, "₹1,299", "Bengaluru", "No"]);
rows.push([`BK${booking++}`, "Guest", "98765", "", "Diwali Disco", "07/11/2026", 2, "₹2,598", "Bengaluru", "Yes"]);

const cell = (v) => (/[",\n]/.test(String(v)) ? `"${String(v).replaceAll('"', '""')}"` : String(v));
writeFileSync(process.argv[2] ?? "tickets.csv", rows.map((r) => r.map(cell).join(",")).join("\n") + "\n");
console.log(
  `${process.argv[2] ?? "tickets.csv"}: ${(rows.length - 1).toLocaleString("en-IN")} bookings, ${events.length} shows, ${fans.length.toLocaleString("en-IN")} fans`,
);
