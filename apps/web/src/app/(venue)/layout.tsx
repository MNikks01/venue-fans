import Link from "next/link";
import type { ReactNode } from "react";

const tab = "text-zinc-600 hover:text-zinc-900 dark:text-zinc-400 dark:hover:text-zinc-100";

export default function VenueLayout({ children }: { children: ReactNode }) {
  return (
    <>
      <header className="border-b border-zinc-200 dark:border-zinc-800">
        <nav className="mx-auto flex max-w-6xl items-center gap-6 px-4 py-4 text-sm">
          <Link href="/" className="font-semibold">
            Venue Fans
          </Link>
          <Link href="/" className={tab}>
            Fans
          </Link>
          <Link href="/segments" className={tab}>
            Segments
          </Link>
          <Link href="/campaigns" className={tab}>
            Campaigns
          </Link>
          <Link href="/settings" className={`${tab} ml-auto`}>
            Settings
          </Link>
        </nav>
      </header>
      <main className="mx-auto max-w-6xl px-4 py-8">{children}</main>
    </>
  );
}
