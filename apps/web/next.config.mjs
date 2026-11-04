/**
 * Next.js configuration.
 *
 * The one non-default decision is `output: "export"` being *available* but not
 * enabled by default, because the app has two deployment shapes:
 *
 *   - **Static** (`OPENBURROW_WEB_STATIC=1`): a folder of HTML you can serve from
 *     anywhere, including a file:// URL. The reel player and the session board
 *     read from the daemon over HTTP, so they work fine without a server.
 *   - **Server** (default): route handlers proxy the daemon and the relay, which
 *     keeps the daemon's token out of the browser.
 *
 * Making the static build a flag rather than a fork of the codebase is what stops
 * the two from drifting.
 */

import path from "node:path";
import { fileURLToPath } from "node:url";

const isStatic = process.env.OPENBURROW_WEB_STATIC === "1";
// Standalone: a self-contained `server.js` plus the node_modules it needs, which
// is what the npm package ships so `burrow web` runs without `npm install`.
const isStandalone = process.env.OPENBURROW_WEB_STANDALONE === "1";

/** @type {import('next').NextConfig} */
const nextConfig = {
  reactStrictMode: true,
  // Advertising the framework and version only helps someone pick an exploit.
  poweredByHeader: false,
  ...(isStatic ? { output: "export", images: { unoptimized: true } } : {}),
  ...(isStandalone
    ? { output: "standalone", outputFileTracingRoot: path.dirname(fileURLToPath(import.meta.url)) }
    : {}),

  // The daemon and the relay are separate origins in every real deployment, and
  // a browser will not talk to a WebSocket on a different origin without this
  // being reflected in the Content-Security-Policy. Setting it here rather than
  // in a proxy config keeps it next to the code that needs it.
  async headers() {
    return [
      {
        source: "/:path*",
        headers: [
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "Referrer-Policy", value: "no-referrer" },
          // A reel is untrusted input rendered in the browser. Framing the app
          // is never something we want, and a permissive CSP for a viewer that
          // renders arbitrary transcripts is how a transcript becomes a script.
          { key: "X-Frame-Options", value: "DENY" },
          // The CSP itself is per-request (it carries a nonce), so it lives in
          // src/proxy.ts. These are the static ones.
          // Browsers ignore HSTS over plain http, so it is harmless on localhost.
          { key: "Strict-Transport-Security", value: "max-age=63072000; includeSubDomains" },
          { key: "Cross-Origin-Opener-Policy", value: "same-origin" },
          { key: "Cross-Origin-Resource-Policy", value: "same-origin" },
          {
            key: "Permissions-Policy",
            value: "camera=(), microphone=(), geolocation=(), payment=(), usb=(), interest-cohort=()",
          },
        ],
      },
    ];
  },
};

export default nextConfig;
