import { Suspense } from "react";
import type { Metadata, Viewport } from "next";
import { headers } from "next/headers";

import { AppShell } from "@/components/app-shell";
import { SessionProvider } from "@/components/session-provider";

// Fonts ship from npm and are bundled at build time, so the offline promise
// below still holds: Bricolage Grotesque for headings, Figtree for text.
import "@fontsource-variable/bricolage-grotesque";
import "@fontsource-variable/figtree";
import "./globals.css";

/**
 * The root layout.
 *
 * Two decisions worth reading.
 *
 * **No `next/font/google`.** The app has to build and run offline — the whole
 * premise is a tool you point at your own repo on your own machine, often with
 * no outbound network. The two faces are npm packages whose files are bundled
 * at build time; transcripts stay on the system mono.
 *
 * **The theme is applied by an inline script, not by a hook.** A React effect
 * runs after paint, so a stored dark preference produces a white flash on every
 * navigation. The script below runs before the first paint and is the only way
 * to avoid that. It is deliberately tiny and has no dependencies.
 */

export const metadata: Metadata = {
  title: {
    default: "OpenBurrow",
    template: "%s · OpenBurrow",
  },
  description:
    "Terminal-native, protocol-grounded multi-harness agent collaboration. Watch lanes work, read the bus, replay the session.",
  applicationName: "OpenBurrow",
  // A local operator tool. Being indexed by a search engine is not a feature.
  robots: { index: false, follow: false },
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  // Both themes are real, so the browser chrome should follow the page rather
  // than pick one and look wrong half the time.
  colorScheme: "light dark",
};

/**
 * Runs before paint. Reads the stored preference, falling back to the OS.
 *
 * Kept as a string rather than a module because it has to be inlined into the
 * HTML head — a separate file would be a second request that races the first
 * paint, which is the exact problem it exists to solve.
 */
const THEME_SCRIPT = `
(function () {
  try {
    var stored = localStorage.getItem("openburrow.theme");
    var explicit = ${JSON.stringify(process.env.NEXT_PUBLIC_OPENBURROW_THEME || "").replace(/</g, "\\u003c")};
    var resolved = stored || explicit;
    if (!resolved || resolved === "system") {
      resolved = window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
    }
    if (resolved === "dark") document.documentElement.classList.add("dark");
    document.documentElement.dataset.theme = resolved;
  } catch (error) {
    /* localStorage throws in some privacy modes. A light theme is a fine
       fallback; failing to render is not. */
  }
})();
`;

export default async function RootLayout({ children }: { children: React.ReactNode }) {
  // `proxy.ts` puts a per-request nonce in the CSP; this inline script needs it
  // to run. A static export has no proxy and no CSP, and `headers()` would fail
  // its build, so it is skipped there.
  const nonce =
    process.env.OPENBURROW_WEB_STATIC === "1" ? undefined : ((await headers()).get("x-nonce") ?? undefined);
  return (
    <html lang="en" suppressHydrationWarning>
      <head>
        <script nonce={nonce} dangerouslySetInnerHTML={{ __html: THEME_SCRIPT }} />
      </head>
      <body className="min-h-screen text-foreground">
        <Suspense fallback={<div className="min-h-screen" />}>
          <SessionProvider>
            <AppShell>{children}</AppShell>
          </SessionProvider>
        </Suspense>
      </body>
    </html>
  );
}
