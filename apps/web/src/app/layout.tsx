import type { Metadata } from "next";
import type { ReactNode } from "react";
import "./globals.css";

export const metadata: Metadata = {
  title: { default: "Venue Fans", template: "%s · Venue Fans" },
  description: "Your ticket buyers as an audience you own: import exports, build segments, send WhatsApp campaigns.",
  // A venue's fan list: keep it out of search engines and Referer headers.
  robots: { index: false, follow: false },
  referrer: "no-referrer",
};

// The API key exists only at run time: a page rendered during the build would say forever that it is missing.
export const dynamic = "force-dynamic";

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body className="font-sans">{children}</body>
    </html>
  );
}
