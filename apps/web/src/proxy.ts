import { NextResponse, type NextRequest } from "next/server";

export const SESSION_COOKIE = "openburrow_session";
export const TOKEN_COOKIE = "openburrow_token";

/**
 * Local access guard, per-browser session token, and Content-Security-Policy.
 *
 * The dashboard can command a daemon that runs code on the machine, so every
 * lock here fails closed:
 *
 * 1. **Host allowlist.** Only loopback names, plus `OPENBURROW_WEB_ALLOWED_HOSTS`,
 *    are served. Checking `Origin === Host` alone is not enough: a DNS-rebinding
 *    page makes both say `evil.example`, while the socket is really loopback.
 * 2. **Foreign `Origin` on `/api` is refused**, and a browser request must carry
 *    the HttpOnly, SameSite=Strict session cookie this proxy issues.
 * 3. **Off loopback, the API needs `OPENBURROW_WEB_TOKEN`.** A dashboard reachable
 *    from a network with no token is refused rather than served open. The
 *    operator shares `/?token=…` once; it becomes an HttpOnly cookie.
 *    "Loopback" here is read from `Host`, which a client controls — so it is
 *    only half the lock. The other half is the bind address: `npm run dev` and
 *    `npm start` listen on 127.0.0.1, so nobody off the machine can connect at
 *    all; only the container binds 0.0.0.0, and compose.prod.yml requires the
 *    token there.
 * 4. **A nonce CSP on every page**, so an injected `<script>` does not run.
 *    Rejected: a static `'unsafe-inline'` policy, which is what Next suggests
 *    without nonces and which stops nothing. The cost is that pages render per
 *    request — fine for an operator tool, and the static export never runs this.
 *
 * Non-browser clients (tests, `curl`) send no Origin and are allowed on
 * loopback, matching the daemon's own socket-permission model.
 */
export function proxy(request: NextRequest): NextResponse {
  const { pathname } = request.nextUrl;
  const isApi = pathname.startsWith("/api/");
  const hostname = hostnameOf(request.headers.get("host") ?? "");

  if (!isAllowedHost(hostname)) {
    return refuse(
      421,
      "openburrow.web.host_not_allowed",
      "this dashboard does not answer to that host name",
      "Add the host to OPENBURROW_WEB_ALLOWED_HOSTS if it is a real deployment name.",
    );
  }

  const expected = process.env.OPENBURROW_WEB_TOKEN?.trim() ?? "";

  // `/?token=…` from the operator: store it as an HttpOnly cookie and drop it
  // from the URL so it does not linger in history or a Referer.
  const offered = request.nextUrl.searchParams.get("token");
  if (!isApi && offered !== null && expected && safeEqual(offered, expected)) {
    const clean = request.nextUrl.clone();
    clean.searchParams.delete("token");
    const response = NextResponse.redirect(clean);
    response.cookies.set(TOKEN_COOKIE, expected, cookieOptions(request, 60 * 60 * 24 * 30));
    return response;
  }

  if (isApi) {
    const origin = request.headers.get("origin");
    if (origin) {
      if (hostOf(origin) !== request.headers.get("host")) {
        return refuse(
          403,
          "openburrow.web.bad_origin",
          "cross-origin control-plane request refused",
          "Open the dashboard from the same origin that serves its API.",
        );
      }
      if (!request.cookies.get(SESSION_COOKIE)?.value) {
        return refuse(
          401,
          "openburrow.web.missing_session_token",
          "this browser session has no local session token",
          "Reload the dashboard page so the server can issue one.",
        );
      }
    }

    if (!expected && !isLoopback(hostname)) {
      return refuse(
        503,
        "openburrow.web.token_not_configured",
        "this dashboard is reachable off loopback but has no access token",
        "Set OPENBURROW_WEB_TOKEN on the server; an exposed control plane is never served open.",
      );
    }
    if (expected) {
      const supplied =
        request.headers.get("x-openburrow-token")?.trim() ??
        request.cookies.get(TOKEN_COOKIE)?.value ??
        "";
      if (!safeEqual(supplied, expected)) {
        return refuse(
          401,
          "openburrow.web.token_required",
          "this dashboard requires its access token",
          "Open the /?token=… link the operator shared.",
        );
      }
    }
    return withSessionCookie(request, NextResponse.next());
  }

  const nonce = btoa(crypto.randomUUID());
  const csp = contentSecurityPolicy(nonce, isHttps(request));
  const requestHeaders = new Headers(request.headers);
  // Next reads the nonce out of the request's CSP and stamps its own scripts;
  // the layout reads `x-nonce` for the one inline script we own.
  requestHeaders.set("x-nonce", nonce);
  requestHeaders.set("Content-Security-Policy", csp);
  const response = NextResponse.next({ request: { headers: requestHeaders } });
  response.headers.set("Content-Security-Policy", csp);
  return withSessionCookie(request, response);
}

function contentSecurityPolicy(nonce: string, https: boolean): string {
  const dev = process.env.NODE_ENV === "development";
  // The browser may talk to a daemon over HTTP directly (static-style setups).
  const api = originOf(process.env.NEXT_PUBLIC_OPENBURROW_API);
  const relayWs = originOf(process.env.NEXT_PUBLIC_OPENBURROW_RELAY_WS);
  return [
    "default-src 'self'",
    // React only uses eval in development, for its error overlay.
    `script-src 'self' 'nonce-${nonce}' 'strict-dynamic'${dev ? " 'unsafe-eval'" : ""}`,
    // Inline style *attributes* are everywhere (the 3D overlay positions labels
    // with them). Style injection cannot run code, so this is the accepted gap.
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob:",
    "font-src 'self' data:",
    `connect-src 'self'${api ? ` ${api}` : ""}${relayWs ? ` ${relayWs}` : ""}${dev ? " ws: wss:" : ""}`,
    "worker-src 'self' blob:",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'none'",
    ...(https ? ["upgrade-insecure-requests"] : []),
  ].join("; ");
}

function withSessionCookie(request: NextRequest, response: NextResponse): NextResponse {
  if (!request.cookies.get(SESSION_COOKIE)?.value) {
    response.cookies.set(SESSION_COOKIE, crypto.randomUUID(), cookieOptions(request, 60 * 60 * 24 * 7));
  }
  return response;
}

function cookieOptions(request: NextRequest, maxAge: number) {
  return {
    httpOnly: true,
    sameSite: "strict" as const,
    secure: isHttps(request),
    path: "/",
    maxAge,
  };
}

/**
 * Behind a TLS-terminating reverse proxy Next sees plain http, so trust the
 * proxy's `X-Forwarded-Proto` too. Spoofing it can only make us stricter.
 */
function isHttps(request: NextRequest): boolean {
  return (
    request.nextUrl.protocol === "https:" ||
    request.headers.get("x-forwarded-proto")?.split(",")[0]?.trim() === "https"
  );
}

function refuse(status: number, code: string, message: string, hint: string): NextResponse {
  return NextResponse.json(
    { error: { code, message, hint, context: {} } },
    { status, headers: { "Cache-Control": "no-store" } },
  );
}

const LOOPBACK = new Set(["localhost", "127.0.0.1", "::1"]);

export function isLoopback(hostname: string): boolean {
  return LOOPBACK.has(hostname) || hostname.endsWith(".localhost");
}

export function isAllowedHost(hostname: string): boolean {
  if (!hostname) return false;
  if (isLoopback(hostname)) return true;
  return (process.env.OPENBURROW_WEB_ALLOWED_HOSTS ?? "")
    .split(",")
    .map((entry) => entry.trim())
    .filter(Boolean)
    // Accept bare names or full origins, so compose can pass OPENBURROW_WEB_ORIGIN.
    .some((entry) => (entry.includes("://") ? hostnameOf(hostOf(entry)) : entry.toLowerCase()) === hostname);
}

/** `Host` header → lowercase hostname without port or IPv6 brackets. */
export function hostnameOf(host: string): string {
  const value = host.trim().toLowerCase();
  if (value.startsWith("[")) return value.slice(1, value.indexOf("]"));
  return value.split(":")[0] ?? "";
}

function hostOf(origin: string): string {
  try {
    return new URL(origin).host;
  } catch {
    return "";
  }
}

function originOf(url: string | undefined): string {
  if (!url?.trim()) return "";
  try {
    return new URL(url).origin;
  } catch {
    return "";
  }
}

/** Constant-time string compare, so the token cannot be guessed byte by byte from timing. */
export function safeEqual(a: string, b: string): boolean {
  const left = new TextEncoder().encode(a);
  const right = new TextEncoder().encode(b);
  let diff = left.length ^ right.length;
  for (let i = 0; i < Math.max(left.length, right.length); i++) {
    diff |= (left[i] ?? 0) ^ (right[i] ?? 0);
  }
  return diff === 0;
}

export const config = {
  // No `missing: [prefetch headers]` exclusion as the Next CSP guide shows: those
  // headers are client-controlled, so skipping on them would skip the API guard.
  matcher: ["/((?!_next/static|_next/image|favicon.ico).*)"],
};
