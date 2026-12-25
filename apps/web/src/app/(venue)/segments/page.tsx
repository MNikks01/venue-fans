import Link from "next/link";
import { apiGet, configured, EventListSchema, SegmentListSchema } from "@/lib/api";
import { day, describeRules } from "@/lib/format";
import { SegmentForm } from "../../forms";
import { Empty, NeedsKey, Table, Td } from "../../ui";

export const metadata = { title: "Segments" };

export default async function Segments() {
  if (!configured()) return <NeedsKey />;
  const [list, events] = await Promise.all([apiGet("/v1/segments?limit=100", SegmentListSchema), apiGet("/v1/events", EventListSchema)]);
  const name = new Map(events!.events.map((e) => [e.id, e.name]));
  return (
    <div className="space-y-8">
      <div>
        <h1 className="text-2xl font-semibold">Segments</h1>
        <p className="mt-1 text-sm text-zinc-600 dark:text-zinc-400">
          Groups of fans by what they did. Counts are live: they change with each import and each STOP.
        </p>
      </div>
      <SegmentForm events={events!.events.map((e) => ({ id: e.id, label: `${e.name}, ${day(e.date)}` }))} />
      <Table
        head={["Segment", "Who", "Fans", "Opted in", ""]}
        empty={list!.segments.length ? undefined : <Empty cols={5}>No segments yet.</Empty>}
      >
        {list!.segments.map((s) => (
          <tr key={s.id}>
            <Td className="font-medium">{s.name}</Td>
            <Td className="text-zinc-600 dark:text-zinc-400">{describeRules(s.rules, (id) => name.get(id) ?? `event ${id}`)}</Td>
            <Td className="tabular-nums">{s.fans.toLocaleString("en-IN")}</Td>
            <Td className="tabular-nums">{s.reachable.toLocaleString("en-IN")}</Td>
            <Td>
              <Link href={`/campaigns/new?segment=${s.id}`} className="underline-offset-2 hover:underline">
                Message them
              </Link>
            </Td>
          </tr>
        ))}
      </Table>
    </div>
  );
}
