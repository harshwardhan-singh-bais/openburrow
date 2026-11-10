"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowDown,
  CheckCircle2,
  ListTodo,
  Lock,
  MessageCircle,
  Search,
  Send,
  Square,
  UserRound,
  Wrench,
} from "lucide-react";

import { HarnessBadge } from "@/components/harness-badge";
import { RelativeTime } from "@/components/relative-time";
import { useSession } from "@/components/session-provider";
import { Button } from "@/components/ui/button";
import { ApiError, sessions as sessionsApi, type RoomPeer, type RoomTask } from "@/lib/api";
import { usePoll } from "@/lib/use-poll";
import { cn } from "@/lib/utils";
import type { BusEvent, Lane } from "@/types/openburrow";

/**
 * The room: one group chat for every human and agent in the room.
 *
 * Local messages come from `chat.message` (and the legacy `bus.message.sent`
 * for older events); relayed messages arrive as `chat.message` under the local
 * session id. One source — the bus log — so the dashboard and the terminal
 * cannot disagree about what was said. Rejected: a separate web-only message
 * store, which is exactly how the old Chat page ended up showing a log nobody
 * could talk in.
 */

const ROOM_EVENTS = new Set([
  "bus.message.sent",
  "chat.message",
  "chat.held",
  "chat.loop_stopped",
]);

function senderName(event: BusEvent, lanes: Map<string, Lane>): string {
  const payload = (event.payload ?? {}) as Record<string, unknown>;
  const sender = (payload.sender ?? {}) as Record<string, unknown>;
  const message = (payload.message ?? payload) as Record<string, unknown>;
  const named = (message.payload as Record<string, unknown> | undefined)?.[
    "openburrow:sender_name"
  ];
  if (typeof sender.name === "string" && sender.name) return sender.name;
  if (typeof payload.sender_identity === "string" && payload.sender_identity) {
    return payload.sender_identity.split("@")[0] ?? payload.sender_identity;
  }
  if (typeof named === "string" && named) return named;
  const lane = event.lane_id ? lanes.get(event.lane_id) : undefined;
  if (lane) return lane.name;
  const human = message.sender_human;
  return typeof human === "string" && human ? human : "someone";
}

function identityOf(event: BusEvent, lanes: Map<string, Lane>, who: string): string {
  const payload = (event.payload ?? {}) as Record<string, unknown>;
  const sender = (payload.sender ?? {}) as Record<string, unknown>;
  if (typeof sender.identity === "string" && sender.identity) return sender.identity;
  if (typeof payload.sender_identity === "string" && payload.sender_identity) {
    return payload.sender_identity;
  }
  if (event.lane_id) {
    const lane = lanes.get(event.lane_id);
    if (lane) return `${lane.name}@${ownerSlug(lane.owner)}`;
  }
  return who;
}

function ownerSlug(owner: string | undefined | null): string {
  const raw = (owner ?? "").trim();
  if (!raw) return "local";
  const local = raw.includes("@") ? raw.split("@")[0] ?? raw : raw;
  return local.replace(/[^A-Za-z0-9_.-]+/g, "-") || "local";
}

function ownerDisplay(owner: string | undefined | null): string {
  const slug = ownerSlug(owner);
  return slug.slice(0, 1).toUpperCase() + slug.slice(1);
}

function bodyOf(event: BusEvent): string {
  const payload = (event.payload ?? {}) as Record<string, unknown>;
  const message = (payload.message ?? payload) as Record<string, unknown>;
  if (typeof payload.body === "string" && payload.body) return payload.body;
  if (typeof message.body === "string" && message.body) return message.body;
  const summary = event.summary ?? "";
  const colon = summary.indexOf(": ");
  return colon > 0 ? summary.slice(colon + 2) : summary;
}

function messageIdOf(event: BusEvent): string {
  const payload = (event.payload ?? {}) as Record<string, unknown>;
  if (typeof payload.id === "string" && payload.id) return payload.id;
  return `${event.origin_repo ?? "local"}:${event.seq}`;
}

/**
 * Whether an event is a human posting to the room.
 *
 * A human post opens a task thread: everything after it until the next human
 * post is the room working on what that person asked (the same window the
 * per-lane turn brake counts against). A relayed human message is still a
 * human post; an unaddressed agent message is not.
 */
function isHumanPost(event: BusEvent): boolean {
  const payload = (event.payload ?? {}) as Record<string, unknown>;
  const sender = (payload.sender ?? {}) as Record<string, unknown>;
  if (typeof sender.human === "boolean") return sender.human;
  const message = (payload.message ?? payload) as Record<string, unknown>;
  if (typeof message.sender_human === "string" && message.sender_human) return true;
  return !event.lane_id && !payload.relayed;
}

/** Split text into plain runs and `@mention` runs, for highlighting. */
function withMentions(text: string, names: Set<string>) {
  return text
    .split(/(@[A-Za-z0-9_][\w.-]*(?:@[A-Za-z0-9_][\w.-]*)?)/g)
    .map((part, index) => {
      const name = part.startsWith("@") ? part.slice(1).toLowerCase() : "";
      if (name && (names.has(name) || name === "all" || name === "everyone")) {
        return (
          <span key={index} className="rounded bg-primary/15 px-1 font-semibold text-primary">
            {part}
          </span>
        );
      }
      return <span key={index}>{part}</span>;
    });
}

function statusDot(presence: string, status: string): string {
  if (presence === "unknown") return "bg-state-blocked/70";
  if (presence === "offline" || ["stopped", "crashed"].includes(status)) {
    return "bg-muted-foreground/40";
  }
  if (status === "waiting_input" || status === "waiting_auth" || status === "blocked") {
    return "bg-state-blocked";
  }
  return "bg-state-done";
}

const DEMO_TASKS: RoomTask[] = [
  {
    id: "rtask_demo_1",
    title: "Add retry-safe payment intent tests",
    description: "Cover timeout and duplicate-intent paths.",
    status: "claimed",
    assignee: "tests@operator",
    created_by: "operator",
  },
  {
    id: "rtask_demo_2",
    title: "Review checkout boundary changes",
    description: "Reviewer lane reviews the cart patch and reports back.",
    status: "open",
    assignee: "",
    created_by: "operator",
  },
];

export function RoomChat() {
  const { activeSessionId, snapshot, demo, refreshSnapshot } = useSession();
  const [draft, setDraft] = useState("");
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<{
    tone: "ok" | "warn" | "error";
    text: string;
  } | null>(null);
  const [pinned, setPinned] = useState(true);
  const [peerFilter, setPeerFilter] = useState("");
  const [peerGroup, setPeerGroup] = useState<"person" | "machine">("person");
  const [answers, setAnswers] = useState<Record<string, string>>({});
  const [showToolCalls, setShowToolCalls] = useState(true);
  const [taskTitle, setTaskTitle] = useState("");
  const [taskBusy, setTaskBusy] = useState<string | null>(null);
  const scrollerRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);

  const lanes = useMemo(
    () => new Map(snapshot.lanes.map((lane) => [lane.id, lane])),
    [snapshot.lanes],
  );
  const live = !demo && Boolean(activeSessionId);
  const roomState = usePoll((signal) => sessionsApi.room(activeSessionId, signal), {
    intervalMs: 4000,
    enabled: live,
  });

  const demoPeers: RoomPeer[] = useMemo(
    () =>
      snapshot.lanes.map((lane) => ({
        identity: `${lane.name}@${ownerSlug(lane.owner)}`,
        name: lane.name,
        harness: lane.harness,
        role: lane.role,
        status: lane.status,
        owner: lane.owner ?? "",
        lane_id: lane.id,
        session_id: lane.session_id,
        local: true,
        presence: "online",
        quiet: false,
        machine: "demo",
      })),
    [snapshot.lanes],
  );
  const peers: RoomPeer[] = useMemo(
    () => (demo ? demoPeers : (roomState.data?.peers?.peers ?? [])),
    [demo, demoPeers, roomState.data],
  );
  const tasks: RoomTask[] = demo ? DEMO_TASKS : (roomState.data?.tasks ?? []);
  const usage = roomState.data?.usage;

  const names = useMemo(() => {
    const set = new Set<string>();
    for (const lane of snapshot.lanes) {
      set.add(lane.name.toLowerCase());
      set.add(`${lane.name}@${ownerSlug(lane.owner)}`.toLowerCase());
    }
    for (const peer of peers) {
      set.add(peer.name.toLowerCase());
      set.add(peer.identity.toLowerCase());
    }
    return set;
  }, [snapshot.lanes, peers]);

  const messages = useMemo(() => {
    const byId = new Map<string, BusEvent>();
    const ordered = [...snapshot.events].sort((a, b) => a.seq - b.seq);
    for (const event of ordered) {
      if (!ROOM_EVENTS.has(event.event_type)) continue;
      if (event.event_type === "chat.held" || event.event_type === "chat.loop_stopped") {
        byId.set(`sys:${event.seq}`, event);
        continue;
      }
      const id = messageIdOf(event);
      const existing = byId.get(id);
      // Prefer the richer chat.message envelope when both exist for one post.
      if (!existing || event.event_type === "chat.message") byId.set(id, event);
    }
    return [...byId.values()].sort((a, b) => a.seq - b.seq);
  }, [snapshot.events]);

  // Per-human-task threads: each human post opens a thread and everything
  // until the next human post belongs to it. Built from the same ordered list
  // the brake counts against, so "a thread" means what the room means by it.
  const threads = useMemo(() => {
    const result: Array<{ root: BusEvent | null; events: BusEvent[] }> = [];
    let current: { root: BusEvent | null; events: BusEvent[] } = { root: null, events: [] };
    for (const event of messages) {
      const held = event.event_type === "chat.held" || event.event_type === "chat.loop_stopped";
      if (!held && isHumanPost(event)) {
        if (current.root !== null || current.events.length > 0) result.push(current);
        current = { root: event, events: [event] };
        continue;
      }
      current.events.push(event);
    }
    if (current.root !== null || current.events.length > 0) result.push(current);
    return result;
  }, [messages]);

  const humanAsks = useMemo(
    () => snapshot.tasks.filter((task) => task.state === "input_required"),
    [snapshot.tasks],
  );

  const toolCalls = useMemo(
    () =>
      snapshot.events
        .filter((event) => event.event_type === "lane.output.tool-call")
        .slice(-8),
    [snapshot.events],
  );

  const filteredPeers = useMemo(() => {
    const needle = peerFilter.trim().toLowerCase();
    if (!needle) return peers;
    return peers.filter((peer) =>
      [peer.identity, peer.name, peer.owner, peer.harness, peer.machine ?? ""]
        .join(" ")
        .toLowerCase()
        .includes(needle),
    );
  }, [peers, peerFilter]);

  const peerGroups = useMemo(() => {
    const groups = new Map<string, RoomPeer[]>();
    for (const peer of filteredPeers) {
      const key =
        peerGroup === "person"
          ? ownerDisplay(peer.owner)
          : (peer.machine ?? "").trim() || "unknown machine";
      const list = groups.get(key) ?? [];
      list.push(peer);
      groups.set(key, list);
    }
    return [...groups.entries()];
  }, [filteredPeers, peerGroup]);

  useEffect(() => {
    const node = scrollerRef.current;
    if (node && pinned) node.scrollTop = node.scrollHeight;
  }, [messages.length, toolCalls.length, pinned, showToolCalls]);

  const mention = (peer: RoomPeer) => {
    const handle = peer.local ? peer.name : peer.identity;
    setDraft((current) => `${current.trimEnd()} @${handle} `.trimStart());
    inputRef.current?.focus();
  };

  const send = async () => {
    const body = draft.trim();
    if (!body || demo || !activeSessionId) return;
    setBusy(true);
    setNotice(null);
    try {
      // `/fan [@who…] task`: each agent attempts it separately (same as the CLI
      // and TUI). Everything else is an ordinary room message.
      if (body.startsWith("/fan ")) {
        const words = body.slice(5).trim().split(/\s+/);
        const to = words.filter((w) => w.startsWith("@")).map((w) => w.slice(1));
        const title = words.filter((w) => !w.startsWith("@")).join(" ");
        if (!title) {
          setNotice({ tone: "warn", text: "Usage: /fan [@agent or @group …] what to build" });
          return;
        }
        const result = (await sessionsApi.roomAction(activeSessionId, {
          action: "fan",
          title,
          to,
        })) as { agents?: string[] };
        setDraft("");
        setPinned(true);
        setNotice(
          result.agents?.length
            ? { tone: "ok", text: `Fanned out to ${result.agents.join(", ")}.` }
            : { tone: "warn", text: "No agent in the room matches." },
        );
        refreshSnapshot();
        roomState.refresh();
        return;
      }
      const result = (await sessionsApi.sendMessage(activeSessionId, {
        body,
        intent: "inform",
      })) as { delivered_to?: string[]; held?: string };
      setDraft("");
      setPinned(true);
      if (result.held) setNotice({ tone: "warn", text: result.held });
      else if (result.delivered_to?.length) {
        setNotice({
          tone: "ok",
          text: `Delivered to ${result.delivered_to.join(", ")}.`,
        });
      } else {
        setNotice({
          tone: "warn",
          text: "Posted, but no running agent was addressed.",
        });
      }
      refreshSnapshot();
      roomState.refresh();
    } catch (cause) {
      setNotice({
        tone: "error",
        text: cause instanceof ApiError ? cause.label : "Could not send the message.",
      });
    } finally {
      setBusy(false);
    }
  };

  const roomAction = async (
    key: string,
    body: Parameters<typeof sessionsApi.roomAction>[1],
    okText: string,
  ) => {
    if (!activeSessionId || demo) return;
    setTaskBusy(key);
    setNotice(null);
    try {
      await sessionsApi.roomAction(activeSessionId, body);
      setNotice({ tone: "ok", text: okText });
      roomState.refresh();
      refreshSnapshot();
    } catch (cause) {
      setNotice({
        tone: "error",
        text: cause instanceof ApiError ? cause.label : "Room action failed.",
      });
    } finally {
      setTaskBusy(null);
    }
  };

  const addTask = () => {
    const title = taskTitle.trim();
    if (!title) return;
    void roomAction(
      "create-task",
      { action: "task.create", title, by: "human" },
      "Task added to the shared list.",
    ).then(() => setTaskTitle(""));
  };

  const answerTask = (taskId: string) => {
    const answer = (answers[taskId] ?? "").trim();
    if (!answer) return;
    void roomAction(
      `answer:${taskId}`,
      { action: "answer", task: taskId, answer, by: "human" },
      "Answer sent to the agent.",
    ).then(() => setAnswers((current) => ({ ...current, [taskId]: "" })));
  };

  const toggleQuiet = (peer: RoomPeer) => {
    if (!peer.lane_id) return;
    void roomAction(
      `quiet:${peer.lane_id}`,
      { action: "quiet", lane: peer.lane_id, quiet: !peer.quiet },
      `${peer.name} is ${peer.quiet ? "listening again" : "quiet"}.`,
    );
  };

  const renderMessage = (event: BusEvent) => {
    const lane = event.lane_id ? lanes.get(event.lane_id) : undefined;
    const held = event.event_type === "chat.held" || event.event_type === "chat.loop_stopped";
    const who = senderName(event, lanes);
    const payload = (event.payload ?? {}) as Record<string, unknown>;
    const sender = (payload.sender ?? {}) as Record<string, unknown>;
    const owner = typeof sender.owner === "string" ? sender.owner : lane?.owner;
    const identity = identityOf(event, lanes, who);
    const isRemote = Boolean(payload.relayed);
    return (
      <div className="flex gap-3">
        <div className="mt-0.5 shrink-0">
          {held ? (
            <span className="flex size-8 items-center justify-center rounded-lg bg-state-blocked/15 text-xs font-bold text-state-blocked">
              !
            </span>
          ) : lane ? (
            <HarnessBadge harness={lane.harness} showLabel={false} />
          ) : (
            <span className="flex size-8 items-center justify-center rounded-lg bg-primary/15 text-xs font-bold text-primary">
              {who.slice(0, 1).toUpperCase()}
            </span>
          )}
        </div>
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-baseline gap-x-2 text-sm">
            <button
              type="button"
              className="font-semibold hover:underline"
              onClick={() => {
                if (lane) mention({ identity, name: lane.name, local: !isRemote } as RoomPeer);
              }}
              disabled={!lane}
            >
              {held ? "Room brake" : who}
            </button>
            {!held && owner ? (
              <span className="text-xs text-muted-foreground">{ownerDisplay(owner)}&apos;s agent</span>
            ) : null}
            {!held ? (
              <span className="font-mono text-[10px] text-muted-foreground">
                {identity}
                {isRemote ? " · remote" : ""}
              </span>
            ) : null}
            <span className="text-xs text-muted-foreground">
              <RelativeTime iso={event.created_at} />
            </span>
          </div>
          <p
            className={cn(
              "mt-1 whitespace-pre-wrap break-words text-[0.95rem] leading-relaxed",
              held && "text-state-blocked",
            )}
          >
            {held ? event.summary : withMentions(bodyOf(event), names)}
          </p>
        </div>
      </div>
    );
  };

  const usageTotals = usage?.totals;
  const reportedCost = Number(usageTotals?.cost_usd ?? 0);
  const hasUsage =
    reportedCost > 0 ||
    Number(usageTotals?.tokens_in ?? 0) > 0 ||
    Number(usageTotals?.tokens_out ?? 0) > 0;

  return (
    <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_20rem]">
      <section className="flex min-h-[34rem] flex-col block-tile">
        <div className="flex flex-wrap items-center gap-2 border-b border-border px-4 py-2.5 text-xs">
          <span className="inline-flex items-center gap-1.5 font-medium">
            <MessageCircle className="size-3.5" /> {peers.length} peer
            {peers.length === 1 ? "" : "s"}
          </span>
          <span className="text-muted-foreground">
            {peers.filter((peer) => !peer.local).length} remote
          </span>
          <label className="ml-auto inline-flex items-center gap-1.5 text-muted-foreground">
            <input
              type="checkbox"
              checked={showToolCalls}
              onChange={(event) => setShowToolCalls(event.target.checked)}
            />
            <Wrench className="size-3" /> tool calls
          </label>
          {!demo ? (
            <>
              <Button
                size="sm"
                variant="outline"
                disabled={taskBusy !== null}
                onClick={() =>
                  void roomAction("stop", { action: "stop" }, "Conversation stopped. Resume or post a message to continue.")
                }
              >
                <Square className="size-3.5" /> Stop conversation
              </Button>
              <Button
                size="sm"
                variant="ghost"
                disabled={taskBusy !== null}
                onClick={() => void roomAction("resume", { action: "resume" }, "Conversation resumed.")}
              >
                Resume
              </Button>
            </>
          ) : null}
        </div>

        <div className="relative min-h-0 flex-1">
          <div
            ref={scrollerRef}
            onScroll={() => {
              const node = scrollerRef.current;
              if (node) {
                setPinned(node.scrollHeight - node.scrollTop - node.clientHeight < 28);
              }
            }}
            className="scrollbar-slim h-[30rem] overflow-y-auto px-5 py-5"
            aria-live="polite"
          >
            {messages.length === 0 && toolCalls.length === 0 ? (
              <div className="flex h-full flex-col items-center justify-center gap-2 text-center">
                <p className="font-display text-xl font-bold">Nobody has said anything yet</p>
                <p className="max-w-sm text-sm text-muted-foreground">
                  Say hello, or give the room a task. Agents reply here, and they talk to each
                  other here too.
                </p>
                <p className="text-xs text-muted-foreground">
                  No agent here yet? Run{" "}
                  <code className="rounded bg-secondary px-1.5 py-0.5 font-mono">
                    burrow open claude-code
                  </code>{" "}
                  in your project.
                </p>
              </div>
            ) : (
              <ol className="space-y-6">
                {threads.map((thread, threadIndex) => {
                  const replies = thread.events.filter(
                    (item) =>
                      item.event_type !== "chat.held" && item.event_type !== "chat.loop_stopped",
                  ).length;
                  return (
                    <li
                      key={`thread:${threadIndex}:${thread.root ? messageIdOf(thread.root) : "start"}`}
                    >
                      {thread.root ? (
                        <div className="mb-2 flex flex-wrap items-center gap-x-2 text-[10px] uppercase tracking-wider text-muted-foreground">
                          <span>
                            Task thread · <RelativeTime iso={thread.root.created_at} />
                          </span>
                          <span>
                            {Math.max(0, replies - 1)} repl
                            {Math.max(0, replies - 1) === 1 ? "y" : "ies"}
                          </span>
                        </div>
                      ) : null}
                      <ol className="space-y-4">
                        {thread.events.map((event) => {
                          const isRoot = event === thread.root;
                          const held =
                            event.event_type === "chat.held" ||
                            event.event_type === "chat.loop_stopped";
                          return (
                            <li
                              key={`${event.origin_repo ?? "local"}:${event.seq}:${messageIdOf(event)}`}
                              className={cn(
                                !isRoot &&
                                  thread.root &&
                                  !held &&
                                  "ml-11 border-l-2 border-border/70 pl-3",
                              )}
                            >
                              {renderMessage(event)}
                            </li>
                          );
                        })}
                      </ol>
                    </li>
                  );
                })}
                {showToolCalls
                  ? toolCalls.map((event) => {
                      const lane = event.lane_id ? lanes.get(event.lane_id) : undefined;
                      return (
                        <li
                          key={`tool:${event.seq}`}
                          className="ml-11 flex items-center gap-2 rounded border border-border/70 bg-muted/25 px-2 py-1 font-mono text-[11px] text-muted-foreground"
                        >
                          <Wrench className="size-3 shrink-0" />
                          <span>{lane?.name ?? event.lane_id ?? "agent"}</span>
                          <span className="min-w-0 flex-1 truncate">{event.summary}</span>
                        </li>
                      );
                    })
                  : null}
              </ol>
            )}
          </div>
          {!pinned ? (
            <button
              type="button"
              onClick={() => setPinned(true)}
              className="absolute bottom-3 left-1/2 inline-flex -translate-x-1/2 items-center gap-1 block-tile px-3 py-1 text-xs shadow"
            >
              <ArrowDown className="size-3.5" /> Latest
            </button>
          ) : null}
        </div>

        <div className="border-t border-border p-4">
          {humanAsks.map((task) => {
            const asker = task.assignee_lane ? lanes.get(task.assignee_lane) : undefined;
            const question = task.instruction || task.title || "The agent needs a decision.";
            return (
              <form
                key={task.id}
                onSubmit={(event) => {
                  event.preventDefault();
                  answerTask(task.id);
                }}
                className="mb-3 rounded-lg border border-state-blocked/40 bg-state-blocked/10 p-3"
              >
                <p className="text-xs font-semibold">
                  {asker ? `${asker.name} asked its human` : "An agent asked its human"}
                </p>
                <p className="mt-0.5 text-sm">{question}</p>
                <div className="mt-2 flex gap-2">
                  <label htmlFor={`answer-${task.id}`} className="sr-only">
                    Answer {asker?.name ?? "the agent"}
                  </label>
                  <input
                    id={`answer-${task.id}`}
                    value={answers[task.id] ?? ""}
                    onChange={(event) =>
                      setAnswers((current) => ({ ...current, [task.id]: event.target.value }))
                    }
                    placeholder="Your answer…"
                    className="h-8 min-w-0 flex-1 rounded-lg border border-input bg-background px-2 text-xs outline-none focus:ring-2 focus:ring-ring"
                  />
                  <Button
                    size="sm"
                    type="submit"
                    disabled={demo || taskBusy !== null || !(answers[task.id] ?? "").trim()}
                  >
                    Send answer
                  </Button>
                </div>
              </form>
            );
          })}
          {demo ? (
            <p className="flex items-center gap-2 text-sm text-muted-foreground">
              <Lock className="size-4" /> Demo is read-only. Start a session to talk to real agents.
            </p>
          ) : (
            <form
              onSubmit={(event) => {
                event.preventDefault();
                void send();
              }}
              className="flex items-end gap-2"
            >
              <label htmlFor="room-composer" className="sr-only">
                Message the room
              </label>
              <textarea
                id="room-composer"
                ref={inputRef}
                value={draft}
                onChange={(event) => setDraft(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === "Enter" && !event.shiftKey) {
                    event.preventDefault();
                    void send();
                  }
                }}
                rows={2}
                placeholder="Message everyone, @name or @group someone, or /fan a task to every agent…"
                className="min-h-12 flex-1 resize-y rounded-xl border border-input bg-background px-3 py-2.5 text-[0.95rem] outline-none focus:ring-2 focus:ring-ring"
              />
              <Button type="submit" disabled={busy || !draft.trim()}>
                <Send className="size-4" />
                {busy ? "Sending" : "Send"}
              </Button>
            </form>
          )}
          {notice ? (
            <p
              role="status"
              className={cn(
                "mt-2 text-xs",
                notice.tone === "ok" && "text-muted-foreground",
                notice.tone === "warn" && "text-state-blocked",
                notice.tone === "error" && "text-destructive",
              )}
            >
              {notice.text}
            </p>
          ) : null}
        </div>
      </section>

      <aside className="space-y-4">
        <div className="block-tile p-4">
          <div className="flex items-center justify-between gap-2">
            <p className="flex items-center gap-1.5 font-display text-lg font-bold">
              <UserRound className="size-4" /> In this room
            </p>
            <span className="font-mono text-[10px] text-muted-foreground">{peers.length}</span>
          </div>
          <label className="mt-2 flex items-center gap-1.5 rounded-lg border border-input px-2">
            <Search className="size-3.5 text-muted-foreground" />
            <input
              value={peerFilter}
              onChange={(event) => setPeerFilter(event.target.value)}
              placeholder="filter people, agents, machines…"
              className="h-8 min-w-0 flex-1 bg-transparent text-xs outline-none"
              aria-label="Filter room peers"
            />
          </label>
          <div className="mt-2 flex gap-1" role="group" aria-label="Group peers by">
            {(["person", "machine"] as const).map((mode) => (
              <button
                key={mode}
                type="button"
                onClick={() => setPeerGroup(mode)}
                aria-pressed={peerGroup === mode}
                className={cn(
                  "rounded border px-1.5 py-0.5 font-mono text-[10px] uppercase",
                  peerGroup === mode
                    ? "border-ring/60 bg-secondary text-foreground"
                    : "border-border text-muted-foreground hover:text-foreground",
                )}
              >
                by {mode}
              </button>
            ))}
          </div>
          <div className="mt-3 max-h-[22rem] space-y-3 overflow-y-auto pr-1">
            {peerGroups.length === 0 ? (
              <p className="text-xs text-muted-foreground">No peers match that filter.</p>
            ) : null}
            {peerGroups.map(([label, group]) => (
              <div key={label}>
                <p className="px-1 font-mono text-[10px] uppercase tracking-wider text-muted-foreground">
                  {label}
                </p>
                <ul className="mt-1 space-y-1">
                  {group.map((peer) => (
                    <li key={`${peer.identity}:${peer.local ? "local" : peer.machine ?? "remote"}`} className="rounded-lg border border-border/60 px-1.5 py-1.5">
                      <div className="flex items-center gap-1.5">
                        <span
                          className={cn("size-2 shrink-0 rounded-full", statusDot(peer.presence, peer.status))}
                          aria-hidden
                        />
                        <button
                          type="button"
                          onClick={() => mention(peer)}
                          className="min-w-0 flex-1 truncate text-left text-sm font-medium hover:underline"
                          title={`Mention ${peer.identity}`}
                        >
                          {peer.name}
                        </button>
                        <span className="shrink-0 font-mono text-[10px] text-muted-foreground">
                          {peer.presence}
                        </span>
                        {!demo && peer.local && peer.lane_id ? (
                          <button
                            type="button"
                            onClick={() => toggleQuiet(peer)}
                            className={cn(
                              "shrink-0 rounded border px-1 py-0.5 font-mono text-[9px]",
                              peer.quiet
                                ? "border-state-blocked/50 text-state-blocked"
                                : "border-border text-muted-foreground hover:text-foreground",
                            )}
                            title={peer.quiet ? "Let this agent listen again" : "Quiet this agent"}
                          >
                            {peer.quiet ? "quiet" : "mute"}
                          </button>
                        ) : null}
                      </div>
                      <div className="mt-0.5 flex items-center justify-between gap-1 text-[10px] text-muted-foreground">
                        <span className="truncate font-mono">{peer.identity}</span>
                        <span className="truncate">
                          {peer.harness}
                          {peer.machine ? ` · ${peer.machine}` : ""}
                        </span>
                      </div>
                    </li>
                  ))}
                </ul>
              </div>
            ))}
          </div>
        </div>

        <div className="block-tile p-4">
          <p className="flex items-center gap-1.5 font-display text-lg font-bold">
            <ListTodo className="size-4" /> Shared tasks
          </p>
          <p className="mt-1 text-xs text-muted-foreground">
            Anyone can add, claim or complete a task. Agents use the same list.
          </p>
          {!demo ? (
            <form
              className="mt-2 flex gap-1.5"
              onSubmit={(event) => {
                event.preventDefault();
                addTask();
              }}
            >
              <input
                value={taskTitle}
                onChange={(event) => setTaskTitle(event.target.value)}
                placeholder="Add a shared task…"
                className="h-8 min-w-0 flex-1 rounded-lg border border-input bg-background px-2 text-xs outline-none focus:ring-2 focus:ring-ring"
              />
              <Button size="sm" type="submit" disabled={taskBusy !== null || !taskTitle.trim()}>
                Add
              </Button>
            </form>
          ) : null}
          <ul className="mt-3 space-y-2">
            {tasks.length === 0 ? (
              <li className="text-xs text-muted-foreground">No shared tasks yet.</li>
            ) : null}
            {tasks.map((task) => (
              <li key={task.id} className="rounded-lg border border-border px-2 py-2 text-xs">
                <div className="flex items-start justify-between gap-2">
                  <p className="font-medium">{task.title}</p>
                  <span
                    className={cn(
                      "shrink-0 rounded px-1.5 py-0.5 font-mono text-[9px] uppercase",
                      task.status === "done"
                        ? "bg-state-done/15 text-state-done"
                        : task.status === "blocked"
                          ? "bg-state-failed/15 text-state-failed"
                          : "bg-secondary text-muted-foreground",
                    )}
                  >
                    {task.status}
                  </span>
                </div>
                {task.description ? (
                  <p className="mt-0.5 text-[11px] text-muted-foreground">{task.description}</p>
                ) : null}
                <div className="mt-1 flex flex-wrap items-center gap-1.5">
                  <span className="font-mono text-[10px] text-muted-foreground">
                    {task.assignee || "unassigned"}
                  </span>
                  {!demo ? (
                    <>
                      {task.status !== "done" ? (
                        <Button
                          size="sm"
                          variant="outline"
                          disabled={taskBusy !== null}
                          onClick={() =>
                            void roomAction(
                              `task:${task.id}`,
                              { action: "task.update", task: task.id, taskAction: "claim", by: "human" },
                              `Claimed ${task.title}.`,
                            )
                          }
                        >
                          Claim
                        </Button>
                      ) : null}
                      {task.status !== "done" ? (
                        <Button
                          size="sm"
                          variant="outline"
                          disabled={taskBusy !== null}
                          onClick={() =>
                            void roomAction(
                              `task:${task.id}`,
                              { action: "task.update", task: task.id, taskAction: "complete", by: "human" },
                              `Completed ${task.title}.`,
                            )
                          }
                        >
                          <CheckCircle2 className="size-3" /> Done
                        </Button>
                      ) : (
                        <Button
                          size="sm"
                          variant="ghost"
                          disabled={taskBusy !== null}
                          onClick={() =>
                            void roomAction(
                              `task:${task.id}`,
                              { action: "task.update", task: task.id, taskAction: "reopen", by: "human" },
                              `Reopened ${task.title}.`,
                            )
                          }
                        >
                          Reopen
                        </Button>
                      )}
                    </>
                  ) : null}
                </div>
              </li>
            ))}
          </ul>
        </div>

        <div className="block-tile p-4">
          <p className="font-display text-lg font-bold">Room spend</p>
          {demo ? (
            <p className="mt-1 text-xs text-muted-foreground">
              Demo fixture is read-only; no usage reported.
            </p>
          ) : (
            <>
              <p className="mt-1 font-mono text-sm">
                {hasUsage
                  ? `$${reportedCost.toFixed(4)} · ${Number(usageTotals?.tokens_in ?? 0).toLocaleString()} in / ${Number(usageTotals?.tokens_out ?? 0).toLocaleString()} out`
                  : "No usage reported yet"}
              </p>
              <ul className="mt-2 space-y-1.5">
                {(usage?.by_person ?? []).map((person) => (
                  <li key={person.person} className="rounded-md border border-border px-2 py-1.5 text-xs">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-medium">{ownerDisplay(person.owner)}</span>
                      <span className="font-mono">${Number(person.cost_usd ?? 0).toFixed(4)}</span>
                    </div>
                    <p className="mt-0.5 font-mono text-[10px] text-muted-foreground">
                      {person.agents} agent{person.agents === 1 ? "" : "s"} ·{" "}
                      {Number(person.tokens_in ?? 0).toLocaleString()} in /{" "}
                      {Number(person.tokens_out ?? 0).toLocaleString()} out
                    </p>
                  </li>
                ))}
              </ul>
              {usage?.remote && typeof usage.remote.totals === "object" ? (
                <p className="mt-2 font-mono text-[10px] text-muted-foreground">
                  relay usage: {Number(usage.remote.totals?.cost_usd ?? 0).toFixed(4)} USD ·{" "}
                  {Number(usage.remote.totals?.events ?? 0)} events
                </p>
              ) : null}
            </>
          )}
        </div>

        <div className="rounded-lg border border-dashed border-border p-2.5 text-[11px] text-muted-foreground">
          Channels are a view over one append-only bus log. Nothing is deleted; filtering changes
          what you see, never what happened.
        </div>
      </aside>
    </div>
  );
}
