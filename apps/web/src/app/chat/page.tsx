"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { RelativeTime } from "@/components/relative-time";
import Link from "next/link";
import { ArrowDown, Hash, Lock, Send } from "lucide-react";

import { HarnessBadge } from "@/components/harness-badge";
import { RoomChat } from "@/components/room-chat";
import { SessionPage } from "@/components/session-page";
import { useSession } from "@/components/session-provider";
import { StatusBadge } from "@/components/status-badge";
import { Button } from "@/components/ui/button";
import { ApiError, sessions as sessionsApi } from "@/lib/api";
import {
  CHANNEL_LABELS,
  CHAT_CHANNELS,
  eventChannel,
  messageKind,
  type ChatChannel,
} from "@/lib/event-contract";
import { LANE_LABELS, LANE_TONES } from "@/lib/format";
import { cn } from "@/lib/utils";
import type { BusEvent } from "@/types/openburrow";

const CHANNEL_DESCRIPTIONS: Record<ChatChannel, string> = {
  session: "All session, lane, task and claim traffic",
  negotiations: "ACP proposals, counters, accepts and escalations",
  approvals: "Human approval gates and their resolutions",
  governance: "Delegation checks, refusals and flags",
  brain: "Shared conclusions and promoted lessons",
  handoffs: "Work handed from one lane to another",
  recovery: "Checkpoints, orphan requeues and dead letters",
  direct: "Direct operator messages",
};

function channelOf(event: BusEvent): ChatChannel | null {
  const channel = eventChannel(event.event_type);
  if (channel === "reels") return null;
  if (channel === "lanes") return "session";
  return channel;
}

function bodyOf(event: BusEvent): string {
  const payload = event.payload ?? {};
  if (typeof payload.body === "string" && payload.body.trim())
    return payload.body;
  if (typeof payload.note === "string" && payload.note.trim())
    return payload.note;
  if (typeof payload.reason === "string" && payload.reason.trim())
    return payload.reason;
  return event.summary || event.event_type;
}

export default function ChatPage() {
  const { activeSessionId, snapshot, demo, refreshSnapshot, sessionHref } =
    useSession();
  // The room is what this page is for; the channelled event log is the
  // debugging view behind it.
  const [view, setView] = useState<"room" | "log">("room");
  const [channel, setChannel] = useState<ChatChannel>("session");
  const [message, setMessage] = useState("");
  const [recipient, setRecipient] = useState("");
  const [priority, setPriority] = useState("informative");
  const [requiresReply, setRequiresReply] = useState(false);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pinned, setPinned] = useState(true);
  const scrollerRef = useRef<HTMLDivElement>(null);

  const lanesById = useMemo(
    () => new Map(snapshot.lanes.map((lane) => [lane.id, lane])),
    [snapshot.lanes],
  );

  const channelEvents = useMemo(() => {
    const sorted = [...snapshot.events].sort((a, b) => a.seq - b.seq);
    const visible = sorted.filter((event) => channelOf(event) !== null);
    if (channel === "session") {
      return visible.filter((event) => channelOf(event) === "session");
    }
    return visible.filter((event) => channelOf(event) === channel);
  }, [channel, snapshot.events]);

  const channelCounts = useMemo(() => {
    const counts = new Map<ChatChannel, number>();
    for (const event of snapshot.events) {
      const mapped = channelOf(event);
      if (!mapped) continue;
      counts.set(mapped, (counts.get(mapped) ?? 0) + 1);
      if (mapped === "session") continue;
    }
    return counts;
  }, [snapshot.events]);

  useEffect(() => {
    const node = scrollerRef.current;
    if (!node) return;
    if (pinned) node.scrollTop = node.scrollHeight;
  }, [channelEvents.length, channel, pinned]);

  const promoteEvent = async (event: BusEvent, body: string) => {
    if (!activeSessionId || demo) return;
    setStatus(null);
    setError(null);
    try {
      await sessionsApi.addBrain(activeSessionId, {
        title: (event.summary || event.event_type).slice(0, 80),
        body,
        entry_type: "conversation",
        source_lane: event.lane_id ?? "",
        source_harness: event.lane_id
          ? (lanesById.get(event.lane_id)?.harness ?? "")
          : "",
      });
      setStatus("Promoted the message to a Brain entry.");
      refreshSnapshot();
    } catch (cause) {
      setError(
        cause instanceof ApiError
          ? cause.label
          : "Could not promote the message.",
      );
    }
  };

  const sendMessage = async () => {
    if (!message.trim() || demo) return;
    setBusy(true);
    setStatus(null);
    setError(null);
    try {
      await sessionsApi.sendMessage(activeSessionId, {
        body: message.trim(),
        sender_human: "operator",
        recipients: recipient ? [recipient] : [],
        priority,
        requires_reply: requiresReply,
        intent: "inform",
      });
      setMessage("");
      setRequiresReply(false);
      setStatus("Message appended to the bus and fanned out.");
      setPinned(true);
      refreshSnapshot();
    } catch (cause) {
      setError(
        cause instanceof ApiError ? cause.label : "Could not send the message.",
      );
    } finally {
      setBusy(false);
    }
  };

  const onScroll = () => {
    const node = scrollerRef.current;
    if (!node) return;
    const atBottom =
      node.scrollHeight - node.scrollTop - node.clientHeight < 28;
    setPinned(atBottom);
  };

  const blockingTasks = snapshot.tasks.filter(
    (task) => task.state === "input_required" || task.state === "auth_required",
  );

  return (
    <SessionPage
      title="Room"
      description="People and their agents in one chat. Type @name to talk to someone; with no @, every agent hears you."
    >
      <div className="flex gap-1" role="tablist" aria-label="Chat view">
        {(["room", "log"] as const).map((item) => (
          <button
            key={item}
            type="button"
            role="tab"
            aria-selected={view === item}
            onClick={() => setView(item)}
            className={cn(
              "rounded-lg px-3 py-1.5 text-sm",
              view === item
                ? "bg-secondary font-semibold text-secondary-foreground"
                : "text-muted-foreground hover:text-foreground",
            )}
          >
            {item === "room" ? "Room" : "Event log"}
          </button>
        ))}
      </div>
      {view === "room" ? (
        <RoomChat />
      ) : (
        <>
          <div className="flex gap-2 overflow-x-auto border-b border-border pb-2 lg:hidden">
            {CHAT_CHANNELS.map((item) => (
              <button
                key={item}
                type="button"
                onClick={() => setChannel(item)}
                className={cn(
                  "shrink-0 rounded-lg border px-2.5 py-1 text-xs",
                  channel === item
                    ? "border-ring bg-secondary text-secondary-foreground"
                    : "border-border text-muted-foreground",
                )}
              >
                {CHANNEL_LABELS[item]}
              </button>
            ))}
          </div>

          <div className="grid gap-6 lg:grid-cols-[13rem_minmax(0,1fr)_15rem]">
            <aside className="hidden lg:block">
              <div className="block-tile p-6">
                <p className="px-1.5 pb-1 text-xs font-medium text-muted-foreground">
                  Channels
                </p>
                <nav className="space-y-0.5">
                  {CHAT_CHANNELS.map((item) => {
                    const active = channel === item;
                    const count = channelCounts.get(item) ?? 0;
                    return (
                      <button
                        key={item}
                        type="button"
                        onClick={() => setChannel(item)}
                        className={cn(
                          "flex w-full items-center gap-1.5 rounded-lg px-2 py-1.5 text-left text-xs transition-colors",
                          active
                            ? "bg-secondary text-secondary-foreground"
                            : "text-muted-foreground hover:bg-secondary/50 hover:text-foreground",
                        )}
                      >
                        <Hash className="size-3.5 shrink-0 opacity-60" />
                        <span className="min-w-0 flex-1 truncate">
                          {CHANNEL_LABELS[item]}
                        </span>
                        <span className="font-mono text-[11.5px] tabular-nums opacity-60">
                          {count}
                        </span>
                      </button>
                    );
                  })}
                </nav>
              </div>
            </aside>

            <section className="flex min-h-[32rem] flex-col block-tile">
              <div className="flex items-center justify-between gap-2 border-b border-border px-3 py-2">
                <div className="min-w-0">
                  <p className="truncate text-sm font-medium">
                    #{CHANNEL_LABELS[channel]}
                  </p>
                  <p className="truncate text-xs text-muted-foreground">
                    {CHANNEL_DESCRIPTIONS[channel]} · {channelEvents.length}{" "}
                    events
                  </p>
                </div>
                <StatusBadge
                  tone={snapshot.refreshing ? "working" : "done"}
                  label={
                    demo ? "fixture" : snapshot.refreshing ? "polling" : "live"
                  }
                  pulse={snapshot.refreshing}
                />
              </div>

              <div className="relative min-h-0 flex-1">
                <div
                  ref={scrollerRef}
                  onScroll={onScroll}
                  className="scrollbar-slim h-[28rem] overflow-y-auto px-3 py-3"
                >
                  {channelEvents.length === 0 ? (
                    <div className="flex h-full min-h-48 items-center justify-center text-center text-xs text-muted-foreground">
                      No events in #{CHANNEL_LABELS[channel]} yet.
                    </div>
                  ) : (
                    <ol className="space-y-3">
                      {channelEvents.map((event) => {
                        const lane = event.lane_id
                          ? lanesById.get(event.lane_id)
                          : undefined;
                        const author =
                          lane?.name ??
                          (event.lane_id ? event.lane_id.slice(-6) : "system");
                        const kind = messageKind(event);
                        const payload = event.payload ?? {};
                        const recipientLaneId =
                          typeof payload.recipient === "string"
                            ? payload.recipient
                            : typeof payload.to === "string"
                              ? payload.to
                              : "";
                        const recipientLane = recipientLaneId
                          ? lanesById.get(recipientLaneId)
                          : undefined;
                        const isWarning = [
                          "governance.flag",
                          "delegation.rejected",
                          "conflict.predicted",
                          "negotiation.escalated",
                        ].includes(event.event_type);
                        return (
                          <li
                            key={`${event.origin_repo ?? "local"}:${event.seq}:${event.id}`}
                            className={cn(
                              "rounded-lg border p-2.5",
                              isWarning
                                ? "border-governance/40 bg-governance/5"
                                : "border-border bg-background/60",
                            )}
                          >
                            <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs">
                              {lane ? (
                                <HarnessBadge
                                  harness={lane.harness}
                                  showLabel={false}
                                />
                              ) : (
                                <span className="flex size-5 items-center justify-center rounded bg-muted font-mono text-[11.5px]">
                                  sys
                                </span>
                              )}
                              <span className="font-medium">{author}</span>
                              {recipientLane ? (
                                <span className="text-muted-foreground">
                                  → {recipientLane.name}
                                </span>
                              ) : null}
                              <span className="font-mono text-muted-foreground">
                                #{event.seq}
                              </span>
                              <span className="rounded bg-muted px-1.5 py-0.5 font-mono text-[11.5px] text-muted-foreground">
                                {kind}
                              </span>
                              <span className="ml-auto font-mono text-[11.5px] text-muted-foreground">
                                {event.event_type}
                              </span>
                            </div>
                            <p className="mt-1.5 whitespace-pre-wrap break-words text-sm">
                              {bodyOf(event)}
                            </p>
                            <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11.5px] text-muted-foreground">
                              <span>
                                <RelativeTime iso={event.created_at} />
                              </span>
                              {event.priority === "blocking" ? (
                                <span className="text-state-blocked">
                                  blocking
                                </span>
                              ) : null}
                              <details className="min-w-0">
                                <summary className="cursor-pointer select-none hover:text-foreground">
                                  payload
                                </summary>
                                <pre className="transcript mt-1 max-h-40 overflow-auto rounded bg-muted/50 p-2 text-[11.5px]">
                                  {JSON.stringify(event.payload, null, 2)}
                                </pre>
                              </details>
                            </div>
                            <div className="mt-2 flex flex-wrap items-center gap-1">
                              <Button
                                type="button"
                                variant="ghost"
                                size="sm"
                                onClick={() => {
                                  if (event.lane_id)
                                    setRecipient(event.lane_id);
                                  setMessage(`@${author} `);
                                  setPinned(true);
                                  setStatus(`Replying to ${author}.`);
                                }}
                              >
                                Reply
                              </Button>
                              {!demo ? (
                                <Button
                                  type="button"
                                  variant="ghost"
                                  size="sm"
                                  onClick={() =>
                                    void promoteEvent(event, bodyOf(event))
                                  }
                                >
                                  Promote to Brain
                                </Button>
                              ) : null}
                              <Button
                                type="button"
                                variant="ghost"
                                size="sm"
                                onClick={() => {
                                  void navigator.clipboard?.writeText(
                                    bodyOf(event),
                                  );
                                  setStatus("Message copied.");
                                }}
                              >
                                Copy
                              </Button>
                            </div>
                          </li>
                        );
                      })}
                    </ol>
                  )}
                </div>
                {!pinned ? (
                  <button
                    type="button"
                    onClick={() => {
                      setPinned(true);
                      const node = scrollerRef.current;
                      if (node) node.scrollTop = node.scrollHeight;
                    }}
                    className="absolute bottom-3 left-1/2 inline-flex -translate-x-1/2 items-center gap-1 block-tile px-2.5 py-1 text-xs shadow"
                  >
                    <ArrowDown className="size-3.5" />
                    Jump to latest
                  </button>
                ) : null}
              </div>

              <div className="border-t border-border p-3">
                {demo ? (
                  <p className="flex items-center gap-2 text-xs text-muted-foreground">
                    <Lock className="size-3.5" />
                    Demo mode is read-only. Exit demo to post in the live bus.
                  </p>
                ) : (
                  <form
                    className="space-y-2"
                    onSubmit={(event) => {
                      event.preventDefault();
                      void sendMessage();
                    }}
                  >
                    <textarea
                      value={message}
                      onChange={(event) => setMessage(event.target.value)}
                      rows={2}
                      placeholder={`Message #${CHANNEL_LABELS[channel]}…`}
                      className="w-full resize-y rounded-lg border border-input bg-background px-2.5 py-2 text-sm outline-none focus:ring-2 focus:ring-ring"
                    />
                    <div className="flex flex-wrap items-center gap-2 text-xs">
                      <select
                        value={recipient}
                        onChange={(event) => setRecipient(event.target.value)}
                        className="h-8 rounded-lg border border-input bg-background px-2 text-xs outline-none"
                        aria-label="Recipient"
                      >
                        <option value="">All lanes</option>
                        {snapshot.lanes.map((lane) => (
                          <option key={lane.id} value={lane.id}>
                            {lane.name}
                          </option>
                        ))}
                      </select>
                      <select
                        value={priority}
                        onChange={(event) => setPriority(event.target.value)}
                        className="h-8 rounded-lg border border-input bg-background px-2 text-xs outline-none"
                        aria-label="Priority"
                      >
                        <option value="informative">informative</option>
                        <option value="blocking">blocking</option>
                      </select>
                      <label className="inline-flex items-center gap-1.5 text-muted-foreground">
                        <input
                          type="checkbox"
                          checked={requiresReply}
                          onChange={(event) =>
                            setRequiresReply(event.target.checked)
                          }
                        />
                        requires reply
                      </label>
                      <Button
                        type="submit"
                        size="sm"
                        className="ml-auto"
                        disabled={busy || !message.trim()}
                      >
                        <Send className="size-3.5" />
                        {busy ? "Sending…" : "Send"}
                      </Button>
                    </div>
                    {status ? (
                      <p
                        role="status"
                        className="text-xs text-muted-foreground"
                      >
                        {status}
                      </p>
                    ) : null}
                    {error ? (
                      <p role="alert" className="text-xs text-state-failed">
                        {error}
                      </p>
                    ) : null}
                  </form>
                )}
              </div>
            </section>

            <aside className="space-y-3">
              <div className="block-tile p-6.5">
                <p className="text-xs font-medium text-muted-foreground">
                  In this room
                </p>
                {snapshot.lanes.length === 0 ? (
                  <p className="mt-2 text-xs text-muted-foreground">
                    No running lanes.
                  </p>
                ) : (
                  <ul className="mt-2 space-y-2">
                    {snapshot.lanes.map((lane) => (
                      <li key={lane.id}>
                        <Link
                          href={sessionHref("/world")}
                          className="flex items-center justify-between gap-2 rounded px-1 py-1 text-xs hover:bg-secondary/50"
                        >
                          <span className="flex min-w-0 items-center gap-1.5">
                            <HarnessBadge
                              harness={lane.harness}
                              showLabel={false}
                            />
                            <span className="truncate">{lane.name}</span>
                          </span>
                          <StatusBadge
                            tone={LANE_TONES[lane.status]}
                            label={LANE_LABELS[lane.status]}
                          />
                        </Link>
                      </li>
                    ))}
                  </ul>
                )}
              </div>

              <div className="block-tile p-6.5">
                <div className="flex items-center justify-between">
                  <p className="text-xs font-medium text-muted-foreground">
                    Waiting on a human
                  </p>
                  <Link
                    href={sessionHref("/approvals")}
                    className="text-xs text-muted-foreground hover:text-foreground hover:underline"
                  >
                    open
                  </Link>
                </div>
                {blockingTasks.length === 0 &&
                snapshot.approvals.filter((a) => a.status === "pending")
                  .length === 0 ? (
                  <p className="mt-2 text-xs text-muted-foreground">
                    Nothing blocked.
                  </p>
                ) : (
                  <ul className="mt-2 space-y-1.5 text-xs">
                    {snapshot.approvals
                      .filter((approval) => approval.status === "pending")
                      .map((approval) => (
                        <li
                          key={approval.id}
                          className="truncate font-mono text-xs text-state-blocked"
                        >
                          {approval.action}
                        </li>
                      ))}
                    {blockingTasks.map((task) => (
                      <li key={task.id} className="truncate text-xs">
                        {task.title || task.description || task.id}
                      </li>
                    ))}
                  </ul>
                )}
              </div>

              <div className="rounded-lg border border-dashed border-border p-2.5 text-xs text-muted-foreground">
                Channels are a view over one append-only bus log. Nothing is
                deleted; filtering changes what you see, never what happened.
              </div>
            </aside>
          </div>
        </>
      )}
    </SessionPage>
  );
}
