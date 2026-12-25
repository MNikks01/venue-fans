import Link from "next/link";
import { apiGet, CampaignListSchema, configured } from "@/lib/api";
import { when } from "@/lib/format";
import { button } from "@/lib/styles";
import { AutoRefresh } from "../../forms";
import { Badge, Empty, NeedsKey, Table, Td } from "../../ui";

export const metadata = { title: "Campaigns" };

export default async function Campaigns() {
  if (!configured()) return <NeedsKey />;
  const list = (await apiGet("/v1/campaigns?limit=50", CampaignListSchema))!;
  return (
    <div className="space-y-8">
      {list.campaigns.some((c) => c.status === "sending") ? <AutoRefresh seconds={3} /> : null}
      <div className="flex items-end justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold">Campaigns</h1>
          <p className="mt-1 text-sm text-zinc-600 dark:text-zinc-400">WhatsApp messages to a segment, through your approved template.</p>
        </div>
        <Link href="/campaigns/new" className={button}>
          New campaign
        </Link>
      </div>
      <Table
        head={["Campaign", "Segment", "Status", "Sent to", "Delivered", "Read", "Created"]}
        empty={list.campaigns.length ? undefined : <Empty cols={7}>No campaigns yet.</Empty>}
      >
        {list.campaigns.map((c) => (
          <tr key={c.id}>
            <Td>
              <Link href={`/campaigns/${c.id}`} className="font-medium underline-offset-2 hover:underline">
                {c.name}
              </Link>
            </Td>
            <Td>{c.segment.name}</Td>
            <Td>
              <Badge tone={c.status === "sent" ? "good" : c.status === "sending" ? "warn" : "neutral"}>
                {c.status === "draft" ? "Draft" : c.status === "sending" ? "Sending" : "Sent"}
              </Badge>
            </Td>
            <Td className="tabular-nums">{c.recipients?.toLocaleString("en-IN") ?? "–"}</Td>
            <Td className="tabular-nums">{(c.counts.delivered + c.counts.read).toLocaleString("en-IN")}</Td>
            <Td className="tabular-nums">{c.counts.read.toLocaleString("en-IN")}</Td>
            <Td className="text-zinc-600 dark:text-zinc-400">{when(c.createdAt)}</Td>
          </tr>
        ))}
      </Table>
    </div>
  );
}
