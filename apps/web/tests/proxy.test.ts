import { NextRequest } from "next/server";
import { afterEach, describe, expect, test, vi } from "vitest";

import { readJsonBody, MAX_BODY_BYTES } from "@/lib/http";
import { hostnameOf, isAllowedHost, proxy, safeEqual } from "@/proxy";

/**
 * The access guard in front of a control plane that can start agents.
 *
 * Each test is one attack the guard exists to stop: DNS rebinding (an allowed
 * Origin on a foreign Host), cross-site requests, an exposed dashboard with no
 * token, and a spoofed prefetch header. If one of these starts passing, the
 * dashboard is remote code execution for whoever can reach it.
 */

function req(url: string, headers: Record<string, string> = {}, init: { method?: string } = {}) {
  const host = new URL(url).host;
  return new NextRequest(url, { headers: { host, ...headers }, method: init.method ?? "GET" });
}

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("host allowlist", () => {
  test("parses host headers", () => {
    expect(hostnameOf("LocalHost:3000")).toBe("localhost");
    expect(hostnameOf("[::1]:3000")).toBe("::1");
    expect(hostnameOf("127.0.0.1")).toBe("127.0.0.1");
  });

  test("loopback is allowed, anything else only when listed", () => {
    expect(isAllowedHost("localhost")).toBe(true);
    expect(isAllowedHost("evil.example")).toBe(false);
    vi.stubEnv("OPENBURROW_WEB_ALLOWED_HOSTS", "https://burrow.example.com, other.test");
    expect(isAllowedHost("burrow.example.com")).toBe(true);
    expect(isAllowedHost("other.test")).toBe(true);
    expect(isAllowedHost("evil.example")).toBe(false);
  });

  test("a DNS-rebinding request with matching Origin and Host is refused", async () => {
    const response = proxy(
      req("http://evil.example:3000/api/sessions", { origin: "http://evil.example:3000", cookie: "openburrow_session=x" }),
    );
    expect(response.status).toBe(421);
  });
});

describe("api guard", () => {
  test("cross-origin browser requests are refused", () => {
    const response = proxy(
      req("http://localhost:3000/api/sessions", { origin: "http://attacker.test", cookie: "openburrow_session=x" }, { method: "POST" }),
    );
    expect(response.status).toBe(403);
  });

  test("same-origin browser request without a session cookie is refused", () => {
    const response = proxy(req("http://localhost:3000/api/sessions", { origin: "http://localhost:3000" }));
    expect(response.status).toBe(401);
  });

  test("off loopback with no token configured, the API fails closed", () => {
    vi.stubEnv("OPENBURROW_WEB_ALLOWED_HOSTS", "burrow.example.com");
    vi.stubEnv("OPENBURROW_WEB_TOKEN", "");
    const response = proxy(req("https://burrow.example.com/api/sessions"));
    expect(response.status).toBe(503);
  });

  test("token is enforced and a prefetch header does not bypass it", () => {
    vi.stubEnv("OPENBURROW_WEB_ALLOWED_HOSTS", "burrow.example.com");
    vi.stubEnv("OPENBURROW_WEB_TOKEN", "s3cret-token");
    expect(proxy(req("https://burrow.example.com/api/sessions", { purpose: "prefetch" })).status).toBe(401);
    expect(proxy(req("https://burrow.example.com/api/sessions", { "x-openburrow-token": "wrong" })).status).toBe(401);
    expect(proxy(req("https://burrow.example.com/api/sessions", { "x-openburrow-token": "s3cret-token" })).status).toBe(200);
  });

  test("?token= link becomes an HttpOnly cookie and leaves the URL", () => {
    vi.stubEnv("OPENBURROW_WEB_TOKEN", "s3cret-token");
    const response = proxy(req("http://localhost:3000/world?token=s3cret-token"));
    expect(response.status).toBe(307);
    expect(response.headers.get("location")).toBe("http://localhost:3000/world");
    expect(response.headers.get("set-cookie")).toMatch(/openburrow_token=s3cret-token.*HttpOnly/i);
  });

  test("behind a TLS proxy the cookie is still Secure", () => {
    vi.stubEnv("OPENBURROW_WEB_TOKEN", "s3cret-token");
    const response = proxy(
      req("http://localhost:3000/?token=s3cret-token", { "x-forwarded-proto": "https" }),
    );
    expect(response.headers.get("set-cookie")).toMatch(/;\s*Secure/i);
  });

  test("a wrong ?token= is not stored", () => {
    vi.stubEnv("OPENBURROW_WEB_TOKEN", "s3cret-token");
    const response = proxy(req("http://localhost:3000/?token=guess"));
    expect(response.headers.get("set-cookie") ?? "").not.toMatch(/openburrow_token=/);
  });
});

describe("pages", () => {
  test("carry a nonce CSP without unsafe-inline scripts", () => {
    const csp = proxy(req("http://localhost:3000/")).headers.get("content-security-policy") ?? "";
    const script = csp.split("; ").find((d) => d.startsWith("script-src")) ?? "";
    expect(script).toMatch(/'nonce-[A-Za-z0-9+/=]+'/);
    expect(script).not.toContain("unsafe-inline");
    expect(csp).toContain("frame-ancestors 'none'");
    expect(csp).toContain("object-src 'none'");
  });
});

test("safeEqual", () => {
  expect(safeEqual("abc", "abc")).toBe(true);
  expect(safeEqual("abc", "abd")).toBe(false);
  expect(safeEqual("abc", "abcd")).toBe(false);
  expect(safeEqual("", "")).toBe(true);
});

test("readJsonBody refuses oversized bodies with 413", async () => {
  const big = JSON.stringify({ blob: "x".repeat(MAX_BODY_BYTES) });
  const result = await readJsonBody(new Request("http://localhost/api/x", { method: "POST", body: big }));
  expect(result.ok).toBe(false);
  if (!result.ok) expect(result.response.status).toBe(413);
});
