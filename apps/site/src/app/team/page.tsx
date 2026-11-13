"use client";
import { useAuth } from "@clerk/nextjs";
import { useCallback, useEffect, useState } from "react";
import { relay, RelayError, type Me, type Role, type Room } from "@/lib/relay";

type Member = { id: string; name: string; subject: string; role: Role; joined_at: string; last_seen_at: string | null; you: boolean };
type Sent = { url: string; email: string; emailed: boolean; role: Role; token: string };

const ROLES: Role[] = ["viewer", "maintainer", "owner"];

function message(e: unknown): string {
  return e instanceof RelayError ? `${e.message} ${e.hint ?? ""}`.trim() : "Could not reach the relay.";
}

export default function TeamPage() {
  const { getToken } = useAuth();
  const [me, setMe] = useState<Me | null>(null);
  const [error, setError] = useState("");
  const [open, setOpen] = useState<string>("");

  const load = useCallback(async () => {
    try {
      const data = await relay<Me>(getToken, "");
      setMe(data);
      setOpen((cur) => cur || data.rooms[0]?.id || "");
      setError("");
    } catch (e) {
      setError(message(e));
    }
  }, [getToken]);

  useEffect(() => { void load(); }, [load]);

  return (
    <div className="container page">
      <h1>Your rooms</h1>
      <p className="lead">A room is shared chat for people and their agents, across machines.</p>
      {error && <p className="error" role="alert">{error}</p>}
      <NewRoom onMade={(id) => { setOpen(id); void load(); }} />
      {me && me.rooms.length > 0 && (
        <div className="panel">
          <div className="panel__head"><h2>Rooms</h2></div>
          <ul className="list">
            {me.rooms.map((r) => (
              <li key={r.id}>
                <span className="grow">{r.name}</span>
                <span className="meta">{r.role}</span>
                <button className="btn btn--quiet" type="button" onClick={() => setOpen(r.id)} aria-pressed={open === r.id}>
                  {open === r.id ? "Open" : "Manage"}
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}
      {me && open && <RoomPanel key={open} room={me.rooms.find((r) => r.id === open)} onChange={load} />}
    </div>
  );
}

function NewRoom({ onMade }: { onMade: (id: string) => void }) {
  const { getToken } = useAuth();
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!name.trim()) return;
    setBusy(true);
    setError("");
    try {
      const out = await relay<{ room: Room }>(getToken, "/rooms", { method: "POST", body: { name: name.trim() } });
      setName("");
      onMade(out.room.id);
    } catch (err) {
      setError(message(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="panel">
      <div className="panel__head"><h2>New room</h2></div>
      <form className="panel__body form" onSubmit={submit}>
        <label className="field">Name
          <input value={name} onChange={(e) => setName(e.target.value)} maxLength={200} placeholder="snake" required />
        </label>
        <button className="btn" type="submit" disabled={busy || !name.trim()} aria-busy={busy}>Create room</button>
      </form>
      {error && <p className="error panel__body" role="alert">{error}</p>}
    </div>
  );
}

function RoomPanel({ room, onChange }: { room?: Room; onChange: () => void }) {
  const { getToken } = useAuth();
  const [members, setMembers] = useState<Member[]>([]);
  const [error, setError] = useState("");
  const isOwner = room?.role === "owner";

  const load = useCallback(async () => {
    if (!room) return;
    try {
      const out = await relay<{ members: Member[] }>(getToken, `/rooms/${room.id}/members`);
      setMembers(out.members);
      setError("");
    } catch (e) {
      setError(message(e));
    }
  }, [getToken, room]);

  useEffect(() => { void load(); }, [load]);
  if (!room) return null;

  async function act(fn: () => Promise<unknown>) {
    try {
      await fn();
      await load();
      onChange();
    } catch (e) {
      setError(message(e));
    }
  }

  return (
    <div className="panel">
      <div className="panel__head">
        <h2>{room.name}</h2>
        <span className="meta">Connect a machine: <code>burrow relay join --room {room.id}</code></span>
      </div>
      {error && <p className="error panel__body" role="alert">{error}</p>}
      <ul className="list">
        {members.map((m) => (
          <li key={m.id}>
            <span className="grow">{m.name || m.subject}{m.you ? " (you)" : ""}</span>
            <span className="meta">{m.last_seen_at ? `seen ${new Date(m.last_seen_at).toLocaleDateString()}` : "not connected yet"}</span>
            {isOwner ? (
              <>
                <label className="field">
                  <span className="visually-hidden">Role for {m.name || m.subject}</span>
                  <select
                    value={m.role}
                    onChange={(e) => act(() => relay(getToken, `/rooms/${room.id}/members/${m.id}`, { method: "PATCH", body: { role: e.target.value } }))}
                  >
                    {ROLES.map((r) => <option key={r} value={r}>{r}</option>)}
                  </select>
                </label>
                <button
                  className="btn btn--danger"
                  type="button"
                  onClick={() => {
                    if (window.confirm(`Remove ${m.name || m.subject} from ${room.name}?`)) {
                      void act(() => relay(getToken, `/rooms/${room.id}/members/${m.id}`, { method: "DELETE" }));
                    }
                  }}
                >
                  Remove
                </button>
              </>
            ) : (
              <span className="meta">{m.role}</span>
            )}
          </li>
        ))}
      </ul>
      {isOwner && <Invite roomId={room.id} />}
    </div>
  );
}

function Invite({ roomId }: { roomId: string }) {
  const { getToken } = useAuth();
  const [email, setEmail] = useState("");
  const [role, setRole] = useState<Role>("maintainer");
  const [busy, setBusy] = useState(false);
  const [sent, setSent] = useState<Sent | null>(null);
  const [error, setError] = useState("");

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError("");
    setSent(null);
    try {
      setSent(await relay<Sent>(getToken, `/rooms/${roomId}/invites`, { method: "POST", body: { email: email.trim(), role } }));
      setEmail("");
    } catch (err) {
      setError(message(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="panel__body">
      <form className="form" onSubmit={submit}>
        <label className="field">Email (leave empty for a link)
          <input type="email" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="riya@studio.dev" />
        </label>
        <label className="field">Role
          <select value={role} onChange={(e) => setRole(e.target.value as Role)}>
            {ROLES.map((r) => <option key={r} value={r}>{r}</option>)}
          </select>
        </label>
        <button className="btn" type="submit" disabled={busy} aria-busy={busy}>{email ? "Send invite" : "Make a link"}</button>
      </form>
      {error && <p className="error" role="alert">{error}</p>}
      {sent && (
        <>
          <p className="ok" role="status">
            {sent.emailed ? `Emailed to ${sent.email}.` : sent.email ? `Send this link to ${sent.email}; only that account can accept it.` : "Anyone with this link can join once."}
          </p>
          <div className="out">{sent.url || sent.token}</div>
        </>
      )}
    </div>
  );
}
