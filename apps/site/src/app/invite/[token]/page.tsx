"use client";
import { useAuth, useUser } from "@clerk/nextjs";
import Link from "next/link";
import { use, useState } from "react";
import { relay, RelayError, type Room } from "@/lib/relay";

// The invite token is in the URL; accepting needs a signed-in account, and an email
// invite only accepts the account it was sent to (checked by the relay, not here).
export default function InvitePage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = use(params);
  const { getToken } = useAuth();
  const { user } = useUser();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [room, setRoom] = useState<Room | null>(null);

  async function accept() {
    setBusy(true);
    setError("");
    try {
      const out = await relay<{ room: Room }>(getToken, "/invites/accept", { method: "POST", body: { invite: token } });
      setRoom(out.room);
    } catch (e) {
      setError(e instanceof RelayError ? `${e.message} ${e.hint ?? ""}` : "Could not reach the relay.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="container page">
      {room ? (
        <>
          <h1>You are in {room.name}</h1>
          <p className="lead">You joined as {room.role}. Connect this machine to the room:</p>
          <div className="panel"><div className="panel__body">
            <div className="out">burrow login{"\n"}</div>
            <div className="out">burrow relay join --room {room.id}</div>
            <p className="note">Then <code>burrow open claude</code> (or any agent) and it joins the shared room.</p>
          </div></div>
          <p className="note"><Link href="/team">See your rooms</Link></p>
        </>
      ) : (
        <>
          <h1>You have been invited</h1>
          <p className="lead">Accept as {user?.primaryEmailAddress?.emailAddress ?? "your account"} to join the room.</p>
          <div className="panel"><div className="panel__body">
            <button className="btn" type="button" onClick={accept} disabled={busy} aria-busy={busy}>
              {busy ? "Accepting" : "Accept the invite"}
            </button>
            {error && <p className="error" role="alert">{error}</p>}
          </div></div>
        </>
      )}
    </div>
  );
}
