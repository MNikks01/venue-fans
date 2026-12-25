import { apiGet, configured, VenueOneSchema } from "@/lib/api";
import { VenueForm } from "../../forms";
import { NeedsKey } from "../../ui";

export const metadata = { title: "Settings" };

export default async function Settings() {
  if (!configured()) return <NeedsKey />;
  const { venue } = (await apiGet("/v1/venue", VenueOneSchema))!;
  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-semibold">Settings</h1>
        <p className="mt-1 text-sm text-zinc-600 dark:text-zinc-400">
          Your venue, and the WhatsApp Business number campaigns are sent from.
        </p>
      </div>
      <VenueForm venue={venue} />
    </div>
  );
}
