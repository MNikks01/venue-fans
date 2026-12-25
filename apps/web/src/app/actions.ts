"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import {
  apiPost,
  apiPostText,
  apiPut,
  CampaignOneSchema,
  CopySchema,
  CountsSchema,
  Id,
  ImportMadeSchema,
  type Import,
  type Rules,
} from "@/lib/api";

export type FormState = { error: string | null; done?: string };

const field = (form: FormData, name: string) => {
  const v = form.get(name);
  return typeof v === "string" ? v.trim() : "";
};
const num = (form: FormData, name: string) => (field(form, name) === "" ? undefined : Number(field(form, name)));

/** A ticketing export, read by the browser and posted as text, so the file never touches the web server's disk. */
export async function importTickets(filename: string, text: string): Promise<{ ok: true; result: Import } | { ok: false; error: string }> {
  const res = await apiPostText(`/v1/imports?filename=${encodeURIComponent(filename.slice(0, 200))}`, text, "text/csv");
  if (!res.ok) return res;
  revalidatePath("/");
  return { ok: true, result: ImportMadeSchema.parse(res.data).import };
}

function rulesFrom(form: FormData): Rules {
  const cities = field(form, "cities")
    .split(",")
    .map((c) => c.trim())
    .filter(Boolean);
  const eventIds = form.getAll("eventIds").map((v) => Id.parse(v));
  const rules: Rules = {
    minEvents: num(form, "minEvents"),
    attendedWithinDays: num(form, "attendedWithinDays"),
    notAttendedWithinDays: num(form, "notAttendedWithinDays"),
    cities: cities.length ? cities : undefined,
    eventIds: eventIds.length ? eventIds : undefined,
    minSpend: num(form, "minSpend"),
  };
  return Object.fromEntries(Object.entries(rules).filter(([, v]) => v !== undefined));
}

/** How many fans the form's rules match, without saving them. */
export async function previewSegment(form: FormData): Promise<FormState> {
  const res = await apiPost("/v1/segments/preview", rulesFrom(form));
  if (!res.ok) return { error: res.error };
  const c = CountsSchema.parse(res.data);
  return {
    error: null,
    done: `${c.fans.toLocaleString("en-IN")} fans match; ${c.reachable.toLocaleString("en-IN")} have opted in to WhatsApp.`,
  };
}

export async function saveSegment(_prev: FormState, form: FormData): Promise<FormState> {
  const res = await apiPost("/v1/segments", { name: field(form, "name"), rules: rulesFrom(form) });
  if (!res.ok) return { error: res.error };
  revalidatePath("/segments");
  return { error: null, done: "Segment saved" };
}

export async function draftCopy(input: { brief: string; event: string | null; date: string | null; language: string }) {
  const res = await apiPost("/v1/copy", input);
  if (!res.ok) return res;
  return { ok: true as const, ...CopySchema.parse(res.data) };
}

export async function createCampaign(_prev: FormState, form: FormData): Promise<FormState> {
  const res = await apiPost("/v1/campaigns", {
    name: field(form, "name"),
    segmentId: Number(field(form, "segmentId")),
    templateName: field(form, "templateName"),
    templateLanguage: field(form, "templateLanguage"),
    copy: field(form, "copy"),
    copyBy: field(form, "copyBy") || "person",
  });
  if (!res.ok) return { error: res.error };
  const { campaign } = CampaignOneSchema.parse(res.data);
  revalidatePath("/campaigns");
  redirect(`/campaigns/${campaign.id}`);
}

export async function sendCampaign(_prev: FormState, form: FormData): Promise<FormState> {
  const id = Id.parse(form.get("id"));
  const res = await apiPost(`/v1/campaigns/${id}/send`, {});
  if (!res.ok) return { error: res.error };
  revalidatePath(`/campaigns/${id}`);
  return { error: null, done: "Sending" };
}

export async function saveVenue(_prev: FormState, form: FormData): Promise<FormState> {
  const res = await apiPut("/v1/venue", {
    name: field(form, "name"),
    city: field(form, "city") || null,
    whatsappPhoneNumberId: field(form, "whatsappPhoneNumberId") || null,
  });
  if (!res.ok) return { error: res.error };
  revalidatePath("/", "layout");
  return { error: null, done: "Saved" };
}
