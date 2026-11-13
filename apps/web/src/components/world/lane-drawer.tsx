"use client";

import { useEffect, useMemo, useState } from "react";
import { RelativeTime } from "@/components/relative-time";
import Link from "next/link";
import { ExternalLink, Lock, RotateCcw, Send, Square, Terminal, Unlock, X } from "lucide-react";

import { HarnessBadge } from "@/components/harness-badge";
import { useSession } from "@/components/session-provider";
import { StatusBadge } from "@/components/status-badge";
import { Button } from "@/components/ui/button";
import { ApiError, lanes as lanesApi, system as systemApi } from "@/lib/api";
import { eventTone, LANE_LABELS, LANE_TONES } from "@/lib/format";
import { usePoll } from "@/lib/use-poll";
import { cn } from "@/lib/utils";
import { claimConflicts } from "@/lib/world/voxel";

export function LaneDrawer({
  laneId,
  onClose,
  highlightResource,
}: {
  laneId: string;
  onClose: () => void;
  highlightResource?: string | null;
}) {
  const {
    activeSessionId,
    snapshot,
    demo,
    daemonStatus,
    refreshSnapshot,
    sessionHref,
  } = useSession();
  const [prompt, setPrompt] = useState("");
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [rollbackPath, setRollbackPath] = useState("");
  const [confirmRollback, setConfirmRollback] = useState(false);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [onClose]);

  const lane = snapshot.lanes.find((item) => item.id === laneId) ?? null;
  const tasks = useMemo(
    () =>
      snapshot.tasks.filter(
        (task) => task.lane_id === laneId || task.assignee_lane === laneId,
      ),
    [snapshot.tasks, laneId],
  );
  const claims = useMemo(
    () => snapshot.claims.filter((claim) => claim.lane_id === laneId),
    [snapshot.claims, laneId],
  );
  const events = useMemo(
    () =>
      snapshot.events
        .filter((event) => event.lane_id === laneId)
        .slice()
        .reverse()
        .slice(0, 12),
    [snapshot.events, laneId],
  );
  const conflictIds = useMemo(
    () => new Set(claimConflicts(snapshot.claims).flatMap((pair) => [pair.a, pair.b])),
    [snapshot.claims],
  );
  const locked = Boolean(lane?.metadata && lane.metadata.human_lock);
  const lockHolder =
    lane?.metadata && typeof lane.metadata.human_lock_by === "string"
      ? lane.metadata.human_lock_by
      : "";
  const terminalState = usePoll(
    (signal) => systemApi.logs({ lines: 60, lane: laneId }, signal),
    { intervalMs: 3000, enabled: !demo && Boolean(lane) },
  );
  const terminalLines = useMemo(() => {
    if (demo) {
      return snapshot.events
        .filter((event) => event.lane_id === laneId)
        .slice(-12)
        .map((event) => `#${event.seq} [${event.event_type}] ${event.summary}`);
    }
    return terminalState.data?.lines ?? [];
  }, [demo, snapshot.events, laneId, terminalState.data]);
  const breakerRaw =
    daemonStatus?.recovery && typeof daemonStatus.recovery === "object"
      ? (daemonStatus.recovery as Record<string, unknown>).circuit_breakers
      : undefined;
  let breakerState = "closed";
  if (breakerRaw && typeof breakerRaw === "object") {
    const value = (breakerRaw as Record<string, unknown>)[lane?.harness ?? ""];
    if (typeof value === "string") breakerState = value;
    else if (value && typeof value === "object") breakerState = JSON.stringify(value);
  }
  const blockingTasks = tasks.filter((task) => task.state !== "completed" && task.blocking_reason);
  const usageCost = typeof lane?.cost_usd === "number" ? lane.cost_usd : null;
  const tokensIn = typeof lane?.tokens_in === "number" ? lane.tokens_in : 0;
  const tokensOut = typeof lane?.tokens_out === "number" ? lane.tokens_out : 0;

  const sendPrompt = async () => {
    if (!lane || !prompt.trim() || demo) return;
    setBusy(true);
    setError(null);
    setStatus(null);
    try {
      await lanesApi.prompt(activeSessionId, lane.id, prompt.trim());
      setPrompt("");
      setStatus("Prompt delivered as an A2A task.");
      refreshSnapshot();
    } catch (cause) {
      setError(cause instanceof ApiError ? cause.label : "The prompt failed.");
    } finally {
      setBusy(false);
    }
  };

  const toggleLock = async () => {
    if (!lane || demo) return;
    setBusy(true);
    setError(null);
    setStatus(null);
    try {
      await lanesApi.lock(activeSessionId, lane.id, !locked, "human typing from world drawer");
      setStatus(locked ? "Human-typing lock released." : "Human-typing lock engaged; agent prompts are blocked.");
      refreshSnapshot();
    } catch (cause) {
      setError(cause instanceof ApiError ? cause.label : "The lock request failed.");
    } finally {
      setBusy(false);
    }
  };

  const rollbackFile = async () => {
    if (!lane || demo || !rollbackPath.trim()) return;
    setBusy(true);
    setError(null);
    setStatus(null);
    try {
      await lanesApi.rollback(activeSessionId, lane.id, rollbackPath.trim());
      setStatus(`Rolled back ${rollbackPath.trim()} to HEAD in this lane worktree.`);
      setRollbackPath("");
      setConfirmRollback(false);
      refreshSnapshot();
    } catch (cause) {
      setError(cause instanceof ApiError ? cause.label : "Rollback failed.");
    } finally {
      setBusy(false);
    }
  };

  const stopLane = async () => {
    if (!lane || demo) return;
    setBusy(true);
    setError(null);
    setStatus(null);
    try {
      await lanesApi.stop(activeSessionId, lane.id, "stopped from world drawer");
      setStatus("Lane stop requested.");
      refreshSnapshot();
    } catch (cause) {
      setError(cause instanceof ApiError ? cause.label : "The stop request failed.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="fixed inset-0 z-40 flex justify-end">
      <button
        type="button"
        aria-label="Close lane details"
        className="absolute inset-0 bg-black/35"
        onClick={onClose}
      />
      <aside
        role="dialog"
        aria-modal="true"
        aria-label={lane ? `Lane ${lane.name}` : "Lane details"}
        className="relative z-10 flex h-full w-full max-w-md flex-col border-l border-border bg-card shadow-2xl"
      >
        <div className="flex items-start justify-between gap-3 border-b border-border px-4 py-3">
          <div className="min-w-0">
            <p className="text-xs font-medium text-muted-foreground">
              Lane drawer
            </p>
            <h2 className="truncate text-sm font-semibold">
              {lane ? lane.name : "Lane is no longer running"}
            </h2>
            {lane ? (
              <div className="mt-1 flex flex-wrap items-center gap-2">
                <HarnessBadge harness={lane.harness} />
                <StatusBadge
                  tone={LANE_TONES[lane.status]}
                  label={LANE_LABELS[lane.status]}
                  pulse={lane.status === "working" || lane.status === "negotiating"}
                />
              </div>
            ) : null}
          </div>
          <Button variant="ghost" size="icon-sm" onClick={onClose} aria-label="Close lane drawer">
            <X className="size-4" />
          </Button>
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto px-4 py-4">
          {!lane ? (
            <p className="text-xs text-muted-foreground">
              This lane is not in the live running set. Its bus history is still in the session
              reel and on the bus feed.
            </p>
          ) : (
            <div className="space-y-5">
              <dl className="grid grid-cols-2 gap-x-3 gap-y-2 text-xs">
                <div>
                  <dt className="text-muted-foreground">Owner</dt>
                  <dd className="mt-0.5 truncate font-medium" title={lane.owner}>
                    {lane.owner || "unowned"}
                  </dd>
                </div>
                <div className="col-span-2">
                  <dt className="text-muted-foreground">Lane id</dt>
                  <dd className="mt-0.5 truncate font-mono text-xs">{lane.id}</dd>
                </div>
                {lane.branch ? (
                  <div className="col-span-2">
                    <dt className="text-muted-foreground">Branch</dt>
                    <dd className="mt-0.5 truncate font-mono text-xs">{lane.branch}</dd>
                  </div>
                ) : null}
                {lane.worktree ? (
                  <div className="col-span-2">
                    <dt className="text-muted-foreground">Worktree</dt>
                    <dd className="mt-0.5 break-all font-mono text-xs">{lane.worktree}</dd>
                  </div>
                ) : null}
              </dl>

              {lane.last_error ? (
                <p className="rounded-lg border border-state-failed/40 bg-state-failed/10 p-2 text-xs text-state-failed">
                  {lane.last_error}
                </p>
              ) : null}

              {locked ? (
                <div className="flex items-start gap-2 rounded-lg border border-state-blocked/50 bg-state-blocked/10 p-2 text-xs text-state-blocked">
                  <Lock className="mt-0.5 size-3.5 shrink-0" />
                  <span>
                    Human-typing lock held{lockHolder ? ` by ${lockHolder}` : ""}. Agent prompts are blocked by the daemon until the lock is released.
                  </span>
                </div>
              ) : null}

              {blockingTasks.length > 0 || lane.last_error ? (
                <section>
                  <h3 className="text-xs font-medium text-muted-foreground">
                    Why blocked
                  </h3>
                  <ul className="mt-1.5 space-y-1 text-xs">
                    {blockingTasks.map((task) => (
                      <li key={task.id} className="rounded border border-state-blocked/40 bg-state-blocked/10 px-2 py-1">
                        {task.blocking_reason}
                      </li>
                    ))}
                    {lane.last_error ? (
                      <li className="rounded border border-state-failed/40 bg-state-failed/10 px-2 py-1">
                        {lane.last_error}
                      </li>
                    ) : null}
                  </ul>
                </section>
              ) : null}

              <section>
                <h3 className="text-xs font-medium text-muted-foreground">
                  Permissions and usage
                </h3>
                <dl className="mt-1.5 grid grid-cols-2 gap-x-3 gap-y-1.5 text-xs">
                  <div>
                    <dt className="text-muted-foreground">Trust boundary</dt>
                    <dd className="font-mono">{lane.trust_boundary ?? "intra_repo"}</dd>
                  </div>
                  <div>
                    <dt className="text-muted-foreground">Can delegate</dt>
                    <dd className="font-mono">{String(lane.can_delegate ?? true)}</dd>
                  </div>
                  <div>
                    <dt className="text-muted-foreground">Breaker</dt>
                    <dd className="font-mono">{breakerState}</dd>
                  </div>
                  <div>
                    <dt className="text-muted-foreground">Cost</dt>
                    <dd className="font-mono">{usageCost === null ? "unknown" : `$${usageCost.toFixed(4)}`}</dd>
                  </div>
                  <div className="col-span-2">
                    <dt className="text-muted-foreground">Authority scope</dt>
                    <dd className="mt-0.5 flex flex-wrap gap-1">
                      {(lane.authority_scope ?? []).length > 0 ? (
                        (lane.authority_scope ?? []).map((scope) => (
                          <span key={scope} className="rounded border border-border px-1 py-0.5 font-mono text-[11.5px]">
                            {scope}
                          </span>
                        ))
                      ) : (
                        <span className="text-muted-foreground">not declared</span>
                      )}
                    </dd>
                  </div>
                  <div className="col-span-2">
                    <dt className="text-muted-foreground">Tokens</dt>
                    <dd className="font-mono text-[11.5px]">
                      {tokensIn.toLocaleString()} in / {tokensOut.toLocaleString()} out
                      {tokensIn + tokensOut === 0 ? " (not reported)" : ""}
                    </dd>
                  </div>
                </dl>
              </section>

              <section>
                <h3 className="flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
                  <Terminal className="size-3.5" /> Terminal transcript
                </h3>
                {terminalLines.length === 0 ? (
                  <p className="mt-1.5 text-xs text-muted-foreground">
                    No lane transcript lines yet. The daemon writes one JSONL file per lane.
                  </p>
                ) : (
                  <pre className="mt-1.5 max-h-56 overflow-auto rounded bg-black/80 p-2 font-mono text-[11.5px] leading-relaxed text-state-done">
                    {terminalLines.join("\n")}
                  </pre>
                )}
              </section>

              <section>
                <h3 className="text-xs font-medium text-muted-foreground">
                  Claims ({claims.length})
                </h3>
                {claims.length === 0 ? (
                  <p className="mt-1.5 text-xs text-muted-foreground">No active claims.</p>
                ) : (
                  <ul className="mt-1.5 space-y-1.5">
                    {claims.map((claim) => {
                      const conflict = conflictIds.has(claim.id);
                      const highlighted = highlightResource === claim.resource;
                      return (
                        <li
                          key={claim.id}
                          className={cn(
                            "rounded-lg border px-2 py-1.5 text-xs",
                            conflict
                              ? "border-state-failed/50 bg-state-failed/10"
                              : highlighted
                                ? "border-ring bg-secondary"
                                : "border-border bg-muted/30",
                          )}
                        >
                          <div className="flex items-center justify-between gap-2">
                            <span className="truncate font-mono">{claim.resource}</span>
                            {conflict ? (
                              <span className="shrink-0 text-[11.5px] text-state-failed">
                                collision
                              </span>
                            ) : null}
                          </div>
                          {claim.patterns && claim.patterns.length > 0 ? (
                            <p className="mt-0.5 truncate font-mono text-[11.5px] text-muted-foreground">
                              {claim.patterns.join(", ")}
                            </p>
                          ) : null}
                          {claim.intent ? (
                            <p className="mt-0.5 text-xs text-muted-foreground">
                              {claim.intent}
                            </p>
                          ) : null}
                        </li>
                      );
                    })}
                  </ul>
                )}
              </section>

              <section>
                <h3 className="text-xs font-medium text-muted-foreground">
                  Tasks ({tasks.length})
                </h3>
                {tasks.length === 0 ? (
                  <p className="mt-1.5 text-xs text-muted-foreground">No open tasks for this lane.</p>
                ) : (
                  <ul className="mt-1.5 space-y-2">
                    {tasks.map((task) => (
                      <li key={task.id} className="rounded-xl bg-muted/45 p-2 text-xs">
                        <div className="flex items-start justify-between gap-2">
                          <span className="font-medium">
                            {task.title || task.description || task.id}
                          </span>
                          <span className="shrink-0 font-mono text-[11.5px] text-muted-foreground">
                            {task.state}
                          </span>
                        </div>
                        {task.blocking_reason ? (
                          <p className="mt-1 text-xs text-state-blocked">{task.blocking_reason}</p>
                        ) : null}
                        {task.error ? (
                          <p className="mt-1 text-xs text-state-failed">{task.error}</p>
                        ) : null}
                      </li>
                    ))}
                  </ul>
                )}
              </section>

              <section>
                <h3 className="text-xs font-medium text-muted-foreground">
                  Prompt this lane
                </h3>
                {demo ? (
                  <p className="mt-1.5 text-xs text-muted-foreground">
                    Demo mode is read-only. Exit demo to prompt a real lane.
                  </p>
                ) : (
                  <>
                    <div className="mt-1.5 mb-2 flex flex-wrap gap-1.5">
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        disabled={busy}
                        onClick={() => void toggleLock()}
                      >
                        {locked ? <Unlock className="size-3.5" /> : <Lock className="size-3.5" />}
                        {locked ? "Release human-typing lock" : "Human-typing lock"}
                      </Button>
                    </div>
                    <form
                      className="space-y-2"
                      onSubmit={(event) => {
                        event.preventDefault();
                        void sendPrompt();
                      }}
                    >
                      <textarea
                        value={prompt}
                        onChange={(event) => setPrompt(event.target.value)}
                        rows={3}
                        disabled={locked}
                        placeholder={
                          locked
                            ? "Locked for human typing — release the lock to prompt the agent."
                            : "Ask for a change, a review, or a status update…"
                        }
                        className="w-full resize-y rounded-lg border border-input bg-background px-2 py-1.5 text-xs outline-none focus:ring-2 focus:ring-ring disabled:opacity-60"
                      />
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-[11.5px] text-muted-foreground">
                          {locked
                            ? "Agent prompts are refused by the daemon while locked."
                            : "Sent as an A2A task to this lane only."}
                        </span>
                        <Button type="submit" size="sm" disabled={busy || locked || !prompt.trim()}>
                          <Send className="size-3.5" />
                          {busy ? "Sending…" : "Send prompt"}
                        </Button>
                      </div>
                    </form>
                    <div className="mt-3 space-y-1.5 rounded-lg border border-border p-2">
                      <p className="text-xs font-medium text-muted-foreground">
                        Roll back a file in this worktree
                      </p>
                      <div className="flex gap-1.5">
                        <input
                          value={rollbackPath}
                          onChange={(event) => setRollbackPath(event.target.value)}
                          placeholder="src/checkout/cart.ts"
                          className="h-8 min-w-0 flex-1 rounded-lg border border-input bg-background px-2 font-mono text-xs"
                        />
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          disabled={busy || !rollbackPath.trim()}
                          onClick={() => setConfirmRollback(true)}
                        >
                          <RotateCcw className="size-3.5" /> Roll back
                        </Button>
                      </div>
                      {confirmRollback ? (
                        <div className="rounded border border-state-blocked/50 bg-state-blocked/10 p-2 text-xs">
                          Discard working-tree changes to {rollbackPath.trim()}? This runs git checkout in the lane worktree.
                          <div className="mt-1.5 flex gap-1.5">
                            <Button type="button" size="sm" variant="outline" onClick={() => setConfirmRollback(false)}>
                              Cancel
                            </Button>
                            <Button type="button" size="sm" disabled={busy} onClick={() => void rollbackFile()}>
                              Confirm rollback
                            </Button>
                          </div>
                        </div>
                      ) : null}
                    </div>
                  </>
                )}
              </section>

              <section>
                <h3 className="text-xs font-medium text-muted-foreground">
                  Recent events ({events.length})
                </h3>
                {events.length === 0 ? (
                  <p className="mt-1.5 text-xs text-muted-foreground">
                    No bus events attributed to this lane yet.
                  </p>
                ) : (
                  <ol className="mt-1.5 space-y-1.5">
                    {events.map((event) => (
                      <li key={event.id} className="rounded border border-border px-2 py-1.5 text-xs">
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-mono text-muted-foreground">
                            #{event.seq} · {event.event_type}
                          </span>
                          <span
                            aria-hidden="true"
                            className={cn(
                              "size-1.5 rounded-lg",
                              eventTone(event.event_type) === "failed"
                                ? "bg-state-failed"
                                : eventTone(event.event_type) === "done"
                                  ? "bg-state-done"
                                  : eventTone(event.event_type) === "governance"
                                    ? "bg-governance"
                                    : "bg-state-working",
                            )}
                          />
                        </div>
                        <p className="mt-0.5 text-foreground/90">{event.summary}</p>
                        <p className="mt-0.5 text-[11.5px] text-muted-foreground">
                          <RelativeTime iso={event.created_at} />
                        </p>
                      </li>
                    ))}
                  </ol>
                )}
              </section>

              {status ? (
                <p role="status" className="rounded-xl bg-muted/45 p-2 text-xs">
                  {status}
                </p>
              ) : null}
              {error ? (
                <p role="alert" className="rounded-lg border border-state-failed/40 bg-state-failed/10 p-2 text-xs text-state-failed">
                  {error}
                </p>
              ) : null}
            </div>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2 border-t border-border px-4 py-3">
          <Button asChild variant="outline" size="sm">
            <Link href={sessionHref("/chat")}>
              <ExternalLink className="size-3.5" />
              Open chat
            </Link>
          </Button>
          <Button asChild variant="ghost" size="sm">
            <Link href={sessionHref("/sessions")}>Session page</Link>
          </Button>
          {lane && !demo ? (
            <Button
              variant="outline"
              size="sm"
              className="ml-auto border-state-failed/40 text-state-failed hover:bg-state-failed/10"
              disabled={busy}
              onClick={() => void stopLane()}
            >
              <Square className="size-3.5" />
              Stop lane
            </Button>
          ) : null}
        </div>
      </aside>
    </div>
  );
}
