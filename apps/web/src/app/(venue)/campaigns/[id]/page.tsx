import Link from "next/link";
import { notFound } from "next/navigation";
import {
  apiGet,
  type Campaign,
  CampaignOneSchema,
  configured,
  Id,
  RecipientListSchema,
  SegmentListSchema,
  VenueOneSchema,
} from "@/lib/api";
import { DELIVERY_TEXT, DELIVERY_TONE, phone, preview, when } from "@/lib/format";
import { AutoRefresh, Bubble, SendForm } from "../../../forms";
import { Badge, Empty, NeedsKey, Table, Td, Tile } from "../../../ui";

export const metadata = { title: "Campaign" };

/** Still changing: going out, or sent in the last ten minutes with delivery and read receipts still arriving. */
const live = (c: Campaign) =>
  c.status === "sending" ||
  (c.sentAt !== null && c.counts.sent + c.counts.delivered > 0 && Date.now() - Date.parse(c.sentAt) < 10 * 60_000);

export default async function CampaignPage({ params }: { params: Promise<{ id: string }> }) {
  if (!configured()) return <NeedsKey />;
  const id = Id.safeParse((await params).id);
  if (!id.success) notFound();
  const one = await apiGet(`/v1/campaigns/${id.data}`, CampaignOneSchema);
  if (!one) notFound();
  const c = one.campaign;
  const [recipients, segments, venue] = await Promise.all([
    apiGet(`/v1/campaigns/${c.id}/recipients?limit=50`, RecipientListSchema),
    apiGet("/v1/segments?limit=100", SegmentListSchema),
    apiGet("/v1/venue", VenueOneSchema),
  ]);
  const reachable = segments!.segments.find((s) => s.id === c.segment.id)?.reachable ?? 0;
  const k = c.counts;
  const notDelivered = k.failed + k.unconfirmed + k.skipped;
  return (
    <div className="space-y-8">
      {live(c) ? <AutoRefresh seconds={2} /> : null}
      <div>
        <p className="text-sm">
          <Link href="/campaigns" className="text-zinc-600 hover:underline dark:text-zinc-400">
            Campaigns
          </Link>
        </p>
        <h1 className="mt-1 text-2xl font-semibold">{c.name}</h1>
        <p className="mt-1 text-sm text-zinc-600 dark:text-zinc-400">
          To {c.segment.name} · template {c.templateName} ({c.templateLanguage}) ·{" "}
          {c.copyBy === "claude" ? "copy by Claude" : c.copyBy === "rules" ? "copy from the brief" : "copy by your team"}
          {c.sentAt ? ` · sent ${when(c.sentAt)}` : ""}
        </p>
      </div>
      <div className="grid gap-6 lg:grid-cols-[1fr_20rem]">
        <div className="space-y-6">
          {c.status === "draft" ? (
            venue!.venue?.whatsappPhoneNumberId ? (
              <SendForm id={c.id} reachable={reachable} />
            ) : (
              <p className="text-sm text-amber-800 dark:text-amber-300">
                Set your WhatsApp number in{" "}
                <Link href="/settings" className="underline">
                  Settings
                </Link>{" "}
                before sending.
              </p>
            )
          ) : (
            <div className="grid gap-4 sm:grid-cols-4">
              <Tile
                label="Sent to"
                value={(c.recipients ?? 0).toLocaleString("en-IN")}
                note={k.queued + k.sending ? `${k.queued + k.sending} still going out` : "all handed to WhatsApp"}
              />
              <Tile label="Delivered" value={(k.delivered + k.read).toLocaleString("en-IN")} />
              <Tile label="Read" value={k.read.toLocaleString("en-IN")} />
              <Tile
                label="Not delivered"
                value={notDelivered.toLocaleString("en-IN")}
                note={k.cancelled ? `${k.cancelled} opted out first` : undefined}
              />
            </div>
          )}
          {c.status !== "draft" ? (
            <Table
              head={["Fan", "Phone", "Status", "Detail"]}
              empty={recipients!.recipients.length ? undefined : <Empty cols={4}>Nobody yet.</Empty>}
            >
              {recipients!.recipients.map((r) => (
                <tr key={r.fanId}>
                  <Td className="font-medium">{r.name ?? "No name"}</Td>
                  <Td className="tabular-nums text-zinc-600 dark:text-zinc-400">{phone(r.phone)}</Td>
                  <Td>
                    <Badge tone={DELIVERY_TONE[r.status]}>{DELIVERY_TEXT[r.status]}</Badge>
                  </Td>
                  <Td className="text-zinc-600 dark:text-zinc-400">{r.error ?? ""}</Td>
                </tr>
              ))}
            </Table>
          ) : null}
        </div>
        <Bubble venue={venue!.venue?.name ?? "Your venue"} text={preview("Priya", c.copy)} />
      </div>
    </div>
  );
}
