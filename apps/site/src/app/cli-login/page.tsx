"use client";
import { useAuth, useUser } from "@clerk/nextjs";
import { useSearchParams } from "next/navigation";
import { Suspense, useState } from "react";
import { RELAY_URL, relay, RelayError } from "@/lib/relay";

// `burrow login` opens this page with a loopback port and a state value. After an
// explicit click (so a link alone can never hand out a token) we mint a 30-day CLI
// token on the relay and redirect to 127.0.0.1 only, never to another host.
function CliLogin() {
  const params = useSearchParams();
  const { getToken } = useAuth();
  const { user } = useUser();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const port = Number(params.get("port"));
  const state = params.get("state") ?? "";
  const valid = Number.isInteger(port) && port > 1023 && port < 65536 && /^[\w-]{16,128}$/.test(state);

  async function approve() {
    setBusy(true);
    setError("");
    try {
      const { token } = await relay<{ token: string }>(getToken, "/cli-token", { method: "POST" });
      const back = new URL(`http://127.0.0.1:${port}/callback`);
      back.search = new URLSearchParams({ state, token, relay: RELAY_URL }).toString();
      window.location.assign(back.toString());
    } catch (e) {
      setError(e instanceof RelayError ? `${e.message} ${e.hint ?? ""}` : "Could not reach the relay.");
      setBusy(false);
    }
  }

  return (
    <div className="container page">
      <h1>Sign in your terminal</h1>
      {valid ? (
        <>
          <p className="lead">
            {user?.primaryEmailAddress?.emailAddress ?? "Your account"} will be signed in on the
            machine that ran <code>burrow login</code>.
          </p>
          <div className="panel"><div className="panel__body">
            <button className="btn" type="button" onClick={approve} disabled={busy} aria-busy={busy}>
              {busy ? "Signing in" : "Sign in this terminal"}
            </button>
            <p className="note">Only continue if you just ran burrow login yourself.</p>
            {error && <p className="error" role="alert">{error}</p>}
          </div></div>
        </>
      ) : (
        <p className="lead">This link is incomplete. Run <code>burrow login</code> again.</p>
      )}
    </div>
  );
}

export default function Page() {
  return <Suspense><CliLogin /></Suspense>;
}
