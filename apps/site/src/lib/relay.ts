// The website talks to the relay from the browser with the Clerk session token
// as the bearer. The relay verifies it against Clerk's JWKS (relay/clerk.py), so
// this site holds no relay secret and has no API routes of its own.
export const RELAY_URL = (process.env.NEXT_PUBLIC_RELAY_URL ?? "").replace(/\/$/, "");

export type Role = "owner" | "maintainer" | "viewer";
export type Room = { id: string; name: string; repo_slug: string; created_at: string; role?: Role };
export type Member = { id: string; name: string; email: string; role: Role; joined_at: string; you?: boolean };
export type Me = { user: { id: string; email: string; name: string; avatar_url: string }; rooms: Room[] };

export class RelayError extends Error {
  constructor(message: string, readonly status: number, readonly hint?: string) {
    super(message);
  }
}

export async function relay<T>(
  getToken: () => Promise<string | null>,
  path: string,
  init: { method?: string; body?: unknown } = {},
): Promise<T> {
  if (!RELAY_URL) throw new RelayError("NEXT_PUBLIC_RELAY_URL is not set", 0);
  const token = await getToken();
  if (!token) throw new RelayError("You are signed out.", 401, "Sign in again.");
  const res = await fetch(`${RELAY_URL}/me${path}`, {
    method: init.method ?? "GET",
    headers: {
      authorization: `Bearer ${token}`,
      ...(init.body === undefined ? {} : { "content-type": "application/json" }),
    },
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = (data as { error?: { message?: string; hint?: string } }).error ?? {};
    throw new RelayError(err.message ?? `The relay said ${res.status}.`, res.status, err.hint);
  }
  return data as T;
}
