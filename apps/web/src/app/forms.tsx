"use client";

import { useRouter } from "next/navigation";
import { useActionState, useEffect, useState, type ReactNode } from "react";
import type { Import, Segment, Venue } from "@/lib/api";
import { FOOTER, preview } from "@/lib/format";
import { box, button, input, quiet } from "@/lib/styles";
import { createCampaign, draftCopy, importTickets, saveVenue, previewSegment, saveSegment, sendCampaign, type FormState } from "./actions";

const wide = `${input} w-full`;
const Field = ({ name, children, hint }: { name: string; children: ReactNode; hint?: string }) => (
  <label className="flex min-w-0 flex-col gap-1 text-sm">
    {name}
    {children}
    {hint ? <span className="text-xs text-zinc-500">{hint}</span> : null}
  </label>
);
const Status = ({ state }: { state: FormState }) =>
  state.error ? (
    <p role="alert" className="text-sm text-red-700 dark:text-red-400">
      {state.error}
    </p>
  ) : state.done ? (
    <p role="status" className="text-sm text-emerald-700 dark:text-emerald-400">
      {state.done}
    </p>
  ) : null;

/** Reloads the server-rendered page on an interval while something is still changing. */
export function AutoRefresh({ seconds }: { seconds: number }) {
  const router = useRouter();
  useEffect(() => {
    const t = setInterval(() => router.refresh(), seconds * 1000);
    return () => clearInterval(t);
  }, [router, seconds]);
  return null;
}

export function ImportForm() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<Import | null>(null);
  async function upload(file: File) {
    setBusy(true);
    setError(null);
    try {
      const r = await importTickets(file.name, await file.text());
      if (r.ok) setResult(r.result);
      else setError(r.error);
    } catch {
      setError("The import failed; try again.");
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className={box}>
      <h2 className="font-medium">Import a ticketing export</h2>
      <p className="text-sm text-zinc-600 dark:text-zinc-400">
        A CSV with the buyer&apos;s phone, the event and its date. Name, email, city, quantity, amount, booking id and a WhatsApp opt-in
        column are used when present. Importing a file again adds nothing new.
      </p>
      <input
        type="file"
        accept=".csv,text/csv"
        aria-label="Ticketing export (CSV)"
        disabled={busy}
        className="text-sm"
        onChange={(e) => {
          const f = e.target.files?.[0];
          if (f) void upload(f);
          e.target.value = "";
        }}
      />
      {busy ? <p className="text-sm">Importing…</p> : null}
      {error ? (
        <p role="alert" className="text-sm text-red-700 dark:text-red-400">
          {error}
        </p>
      ) : null}
      {result ? (
        <div role="status" className="text-sm">
          <p className="text-emerald-700 dark:text-emerald-400">
            Imported {result.filename}: {result.rows.toLocaleString("en-IN")} rows, {result.fansAdded.toLocaleString("en-IN")} new fans,{" "}
            {result.fansUpdated.toLocaleString("en-IN")} updated, {result.ticketsAdded.toLocaleString("en-IN")} tickets added
            {result.duplicates ? `, ${result.duplicates.toLocaleString("en-IN")} already imported` : ""}
            {result.skipped ? `, ${result.skipped.toLocaleString("en-IN")} skipped` : ""}.
          </p>
          {result.problems.length ? (
            <ul className="mt-1 list-disc pl-5 text-zinc-600 dark:text-zinc-400">
              {result.problems.slice(0, 5).map((p) => (
                <li key={p.row}>
                  Row {p.row}: {p.reason}
                </li>
              ))}
            </ul>
          ) : null}
        </div>
      ) : null}
    </section>
  );
}

export function SegmentForm({ events }: { events: { id: number; label: string }[] }) {
  const [saved, action, pending] = useActionState(saveSegment, { error: null });
  const [counted, setCounted] = useState<FormState | null>(null);
  const [counting, setCounting] = useState(false);
  // Counting must not submit the form: a submitted form is reset, and the rules would be lost.
  async function count(form: HTMLFormElement | null) {
    if (!form) return;
    setCounting(true);
    try {
      setCounted(await previewSegment(new FormData(form)));
    } finally {
      setCounting(false);
    }
  }
  const state = counted ?? saved;
  return (
    <form action={action} className={box}>
      <h2 className="font-medium">New segment</h2>
      <div className="grid gap-3 sm:grid-cols-3">
        <Field name="Name">
          <input name="name" className={wide} placeholder="e.g. Lapsed regulars" />
        </Field>
        <Field name="At least this many events">
          <input name="minEvents" type="number" min={1} className={wide} />
        </Field>
        <Field name="Spent at least (₹)">
          <input name="minSpend" type="number" min={0} className={wide} />
        </Field>
        <Field name="Came in the last … days">
          <input name="attendedWithinDays" type="number" min={1} className={wide} />
        </Field>
        <Field name="But not in the last … days" hint="Lapsed fans">
          <input name="notAttendedWithinDays" type="number" min={1} className={wide} />
        </Field>
        <Field name="Cities" hint="Comma-separated">
          <input name="cities" className={wide} placeholder="Bengaluru, Pune" />
        </Field>
      </div>
      {events.length ? (
        <fieldset className="text-sm">
          <legend className="mb-1">Went to any of these</legend>
          <div className="flex flex-wrap gap-x-4 gap-y-1">
            {events.slice(0, 12).map((e) => (
              <label key={e.id} className="flex items-center gap-1">
                <input type="checkbox" name="eventIds" value={e.id} /> {e.label}
              </label>
            ))}
          </div>
        </fieldset>
      ) : null}
      <div className="flex items-center gap-3">
        <button type="button" className={quiet} disabled={pending || counting} onClick={(e) => void count(e.currentTarget.form)}>
          Check count
        </button>
        <button className={button} disabled={pending} onClick={() => setCounted(null)}>
          Save segment
        </button>
        <Status state={state} />
      </div>
    </form>
  );
}

const LANGS = [
  ["en", "English", "en"],
  ["hi", "Hindi", "hi"],
  ["hinglish", "Hinglish", "en"],
] as const;

export function CampaignForm({ segments, venue, segmentId }: { segments: Segment[]; venue: Venue | null; segmentId?: number }) {
  const [state, action, pending] = useActionState(createCampaign, { error: null });
  const [lang, setLang] = useState<(typeof LANGS)[number][0]>("en");
  const [brief, setBrief] = useState("");
  const [event, setEvent] = useState("");
  const [copy, setCopy] = useState("");
  const [by, setBy] = useState<"claude" | "rules" | "person">("person");
  const [drafting, setDrafting] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const [date, setDate] = useState("");

  async function draft() {
    setDrafting(true);
    setNote(null);
    try {
      const r = await draftCopy({ brief, event: event.trim() || null, date: date || null, language: lang });
      if (!r.ok) return setNote(r.error);
      setCopy(r.copy);
      setBy(r.by);
      setNote(
        r.by === "claude" ? "Written by Claude. Edit it as you like." : "Written from your brief by the rules (no Anthropic key set).",
      );
    } finally {
      setDrafting(false);
    }
  }

  return (
    <form action={action} className="grid gap-6 lg:grid-cols-[1fr_20rem]">
      <div className={box}>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field name="Campaign name">
            <input name="name" className={wide} placeholder="e.g. Indie Night early birds" />
          </Field>
          <Field name="Segment">
            <select name="segmentId" className={wide} defaultValue={segmentId ?? segments[0]?.id}>
              {segments.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name} ({s.reachable.toLocaleString("en-IN")} opted in)
                </option>
              ))}
            </select>
          </Field>
          <Field name="WhatsApp template" hint='Approved in WhatsApp Manager, body "Hi {{1}}, {{2}}"'>
            <input name="templateName" className={wide} defaultValue="gig_update" />
          </Field>
          <Field name="Language">
            <select className={wide} value={lang} onChange={(e) => setLang(LANGS.find((l) => l[0] === e.target.value)?.[0] ?? "en")}>
              {LANGS.map(([v, label]) => (
                <option key={v} value={v}>
                  {label}
                </option>
              ))}
            </select>
            <input type="hidden" name="templateLanguage" value={LANGS.find((l) => l[0] === lang)![2]} />
          </Field>
        </div>
        <div className="grid gap-3 sm:grid-cols-[1fr_12rem]">
          <Field name="Event" hint="Optional: the show this message is about">
            <input
              className={wide}
              value={event}
              onChange={(e) => setEvent(e.target.value)}
              placeholder="e.g. New Year's Eve at the Loft"
            />
          </Field>
          <Field name="Date">
            <input type="date" className={wide} value={date} onChange={(e) => setDate(e.target.value)} />
          </Field>
        </div>
        <Field name="What to tell fans">
          <textarea
            className={`${wide} h-20`}
            value={brief}
            onChange={(e) => setBrief(e.target.value)}
            placeholder="e.g. Early-bird passes at ₹499 till Friday, doors 8 pm"
          />
        </Field>
        <div className="flex items-center gap-3">
          <button type="button" className={quiet} disabled={drafting || !brief.trim()} onClick={() => void draft()}>
            {drafting ? "Writing…" : "Write with Claude"}
          </button>
          {note ? <span className="text-sm text-zinc-600 dark:text-zinc-400">{note}</span> : null}
        </div>
        <Field name="Message copy" hint="Sent as {{2}}: one paragraph, up to 600 characters.">
          <textarea
            name="copy"
            className={`${wide} h-24`}
            value={copy}
            maxLength={600}
            onChange={(e) => {
              setCopy(e.target.value);
              setBy("person");
            }}
          />
        </Field>
        <input type="hidden" name="copyBy" value={by} />
        <div className="flex items-center gap-3">
          <button className={button} disabled={pending || !copy.trim()}>
            Save campaign
          </button>
          <Status state={state} />
        </div>
      </div>
      <Bubble venue={venue?.name ?? "Your venue"} text={copy ? preview("Priya", copy.replace(/\s+/g, " ")) : "The message appears here."} />
    </form>
  );
}

/** The message as it shows in WhatsApp, with the template's greeting and footer. */
export function Bubble({ venue, text }: { venue: string; text: string }) {
  return (
    <div className="h-fit rounded-xl bg-[#e5ddd5] p-4 dark:bg-zinc-800">
      <p className="mb-2 text-xs font-medium text-zinc-700 dark:text-zinc-300">{venue} · WhatsApp</p>
      <div className="rounded-lg rounded-tl-none bg-white p-3 text-sm text-zinc-900 shadow-sm dark:bg-zinc-900 dark:text-zinc-100">
        <p className="whitespace-pre-wrap">{text}</p>
        <p className="mt-2 text-xs text-zinc-500">{FOOTER}</p>
      </div>
    </div>
  );
}

export function SendForm({ id, reachable }: { id: number; reachable: number }) {
  const [state, action, pending] = useActionState(sendCampaign, { error: null });
  return (
    <form action={action} className="flex items-center gap-3">
      <input type="hidden" name="id" value={id} />
      <button className={button} disabled={pending || reachable === 0}>
        Send to {reachable.toLocaleString("en-IN")} {reachable === 1 ? "fan" : "fans"}
      </button>
      <Status state={state} />
    </form>
  );
}

export function VenueForm({ venue }: { venue: Venue | null }) {
  const [state, action, pending] = useActionState(saveVenue, { error: null });
  return (
    <form action={action} className={`${box} max-w-xl`}>
      <Field name="Venue name">
        <input name="name" className={wide} defaultValue={venue?.name ?? ""} />
      </Field>
      <Field name="City">
        <input name="city" className={wide} defaultValue={venue?.city ?? ""} />
      </Field>
      <Field name="WhatsApp phone number ID" hint="From WhatsApp Manager, API setup: the number's ID, not the number.">
        <input name="whatsappPhoneNumberId" className={wide} defaultValue={venue?.whatsappPhoneNumberId ?? ""} inputMode="numeric" />
      </Field>
      <div className="flex items-center gap-3">
        <button className={button} disabled={pending}>
          Save
        </button>
        <Status state={state} />
      </div>
    </form>
  );
}
