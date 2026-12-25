import Link from "next/link";
import { z } from "zod";
import { apiGet, configured, SegmentListSchema, VenueOneSchema } from "@/lib/api";
import { CampaignForm } from "../../../forms";
import { NeedsKey } from "../../../ui";

export const metadata = { title: "New campaign" };
const Query = z.object({ segment: z.coerce.number().int().positive().optional().catch(undefined) });

export default async function NewCampaign({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  if (!configured()) return <NeedsKey />;
  const { segment } = Query.parse(await searchParams);
  const [segments, venue] = await Promise.all([apiGet("/v1/segments?limit=100", SegmentListSchema), apiGet("/v1/venue", VenueOneSchema)]);
  return (
    <div className="space-y-6">
      <h1 className="text-2xl font-semibold">New campaign</h1>
      {segments!.segments.length ? (
        <CampaignForm segments={segments!.segments} venue={venue!.venue} {...(segment ? { segmentId: segment } : {})} />
      ) : (
        <p className="text-zinc-600">
          Make a{" "}
          <Link href="/segments" className="underline">
            segment
          </Link>{" "}
          first: a campaign goes to one.
        </p>
      )}
    </div>
  );
}
