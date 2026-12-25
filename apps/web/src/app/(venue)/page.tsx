import Link from "next/link";
import { z } from "zod";
import { apiGet, configured, FanListSchema } from "@/lib/api";
import { count, day, phone, rupees } from "@/lib/format";
import { input, quiet } from "@/lib/styles";
import { ImportForm } from "../forms";
import { Badge, Empty, NeedsKey, Table, Td, Tile } from "../ui";

const PAGE = 25;
const Query = z.object({ q: z.string().max(80).optional().catch(undefined), page: z.coerce.number().int().min(1).max(4000).catch(1) });

export default async function Fans({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  if (!configured()) return <NeedsKey />;
  const { q, page } = Query.parse(await searchParams);
  const params = new URLSearchParams({ limit: String(PAGE), offset: String((page - 1) * PAGE), ...(q ? { q } : {}) });
  const [list, all] = await Promise.all([apiGet(`/v1/fans?${params}`, FanListSchema), apiGet("/v1/fans?limit=1", FanListSchema)]);
  const pages = Math.max(1, Math.ceil(list!.total / PAGE));
  const link = (p: number) => `/?${new URLSearchParams({ ...(q ? { q } : {}), page: String(p) })}`;
  return (
    <div className="space-y-8">
      <div>
        <h1 className="text-2xl font-semibold">Fans</h1>
        <p className="mt-1 text-sm text-zinc-600 dark:text-zinc-400">
          Everyone who bought a ticket, from your ticketing exports: one row per phone number, with what they came to.
        </p>
      </div>
      <div className="grid gap-4 sm:grid-cols-3">
        <Tile label="Fans" value={all!.total.toLocaleString("en-IN")} />
        <Tile label="Shown" value={list!.total.toLocaleString("en-IN")} note={q ? `matching "${q}"` : "all fans"} />
        <Tile label="Page" value={`${page} of ${pages}`} />
      </div>
      <ImportForm />
      <form className="flex gap-2" role="search">
        <input name="q" defaultValue={q} placeholder="Search by name or number" className={`${input} w-72`} aria-label="Search fans" />
        <button className={quiet}>Search</button>
      </form>
      <Table
        head={["Fan", "Phone", "City", "Events", "Spent", "Last came", "WhatsApp"]}
        empty={list!.fans.length ? undefined : <Empty cols={7}>{q ? "No fan matches." : "No fans yet: import a ticketing export."}</Empty>}
      >
        {list!.fans.map((f) => (
          <tr key={f.id}>
            <Td className="font-medium">{f.name ?? "No name"}</Td>
            <Td className="tabular-nums text-zinc-600 dark:text-zinc-400">{phone(f.phone)}</Td>
            <Td>{f.city ?? "–"}</Td>
            <Td className="tabular-nums">{count(f.eventsAttended, "event")}</Td>
            <Td className="tabular-nums">{rupees(f.spend)}</Td>
            <Td>{f.lastAttended ? day(f.lastAttended) : "–"}</Td>
            <Td>
              {f.reachable ? (
                <Badge tone="good">Opted in</Badge>
              ) : f.optedOut ? (
                <Badge tone="warn">Sent STOP</Badge>
              ) : (
                <Badge tone="neutral">No opt-in</Badge>
              )}
            </Td>
          </tr>
        ))}
      </Table>
      {pages > 1 ? (
        <nav className="flex gap-3 text-sm">
          {page > 1 ? <Link href={link(page - 1)}>Previous</Link> : null}
          {page < pages ? <Link href={link(page + 1)}>Next</Link> : null}
        </nav>
      ) : null}
    </div>
  );
}
