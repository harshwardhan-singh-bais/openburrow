"use client";

import { useMemo, useState } from "react";
import { RelativeTime } from "@/components/relative-time";
import { GitBranch, Send, Unlock } from "lucide-react";

import { HarnessBadge } from "@/components/harness-badge";
import { SessionPage } from "@/components/session-page";
import { useSession } from "@/components/session-provider";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { ApiError, sessions as sessionsApi } from "@/lib/api";

import { usePoll } from "@/lib/use-poll";
import { cn } from "@/lib/utils";
import { claimConflicts } from "@/lib/world/voxel";

export default function ChangesPage() {
  const {
    activeSessionId,
    snapshot,
    demo,
    refreshSnapshot,
  } = useSession();
  const [busy, setBusy] = useState<string | null>(null);
  const [status, setStatus] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const [reviewer, setReviewer] = useState("");
  const [reviewStep, setReviewStep] = useState("");
  const [decision, setDecision] = useState<"accept" | "reject" | "counter">("accept");
  const [changeRequest, setChangeRequest] = useState("");

  const planState = usePoll((signal) => sessionsApi.plan(activeSessionId, signal), {
    intervalMs: 5000,
    enabled: !demo && Boolean(activeSessionId),
  });

  const lanesById = useMemo(
    () => new Map(snapshot.lanes.map((lane) => [lane.id, lane])),
    [snapshot.lanes],
  );
  const conflicts = useMemo(() => claimConflicts(snapshot.claims), [snapshot.claims]);
  const conflictIds = useMemo(
    () => new Set(conflicts.flatMap((pair) => [pair.a, pair.b])),
    [conflicts],
  );
  const claimById = useMemo(
    () => new Map(snapshot.claims.map((claim) => [claim.id, claim])),
    [snapshot.claims],
  );

  const release = async (resource: string) => {
    if (!activeSessionId || demo) return;
    setBusy(resource);
    setError(null);
    setStatus(null);
    try {
      await sessionsApi.releaseClaim(activeSessionId, resource);
      setStatus(`Released claim on ${resource}.`);
      refreshSnapshot();
    } catch (cause) {
      setError(cause instanceof ApiError ? cause.label : "Could not release the claim.");
    } finally {
      setBusy(null);
    }
  };

  const requestReview = async () => {
    if (!activeSessionId || demo || !reviewer) return;
    setBusy("review");
    setError(null);
    setStatus(null);
    try {
      const result = await sessionsApi.requestReview(activeSessionId, {
        reviewer,
        step: reviewStep,
        decision,
        requested_change: changeRequest.trim(),
      });
      setStatus(
        `Review ${result.agreed ? "accepted" : result.escalated ? "escalated" : "finished"}${
          typeof result.reason === "string" && result.reason ? `: ${result.reason}` : ""
        }`,
      );
      setChangeRequest("");
      refreshSnapshot();
    } catch (cause) {
      setError(cause instanceof ApiError ? cause.label : "Review request failed.");
    } finally {
      setBusy(null);
    }
  };

  const events = useMemo(
    () =>
      snapshot.events
        .filter((event) =>
          /^(claim|handoff|review|negotiation)\./.test(event.event_type),
        )
        .slice()
        .reverse()
        .slice(0, 20),
    [snapshot.events],
  );

  const steps = planState.data?.steps ?? [];

  return (
    <SessionPage
      title="Changes"
      description="What each lane claims, which claims collide, the branches and worktrees behind them, and the review exchange recorded on the bus."
      actions={
        <Button variant="outline" size="sm" onClick={refreshSnapshot} disabled={demo}>
          Refresh
        </Button>
      }
    >
      {status ? (
        <p role="status" className="rounded-xl bg-muted/45 px-3 py-2 text-xs">
          {status}
        </p>
      ) : null}
      {error ? (
        <p role="alert" className="rounded-lg border border-state-failed/40 bg-state-failed/10 px-3 py-2 text-xs text-state-failed">
          {error}
        </p>
      ) : null}

      <div className="grid gap-5 sm:grid-cols-3">
        <div className="pixel-corners stat-block">
          <p className="text-xs font-medium text-muted-foreground">
            Active claims
          </p>
          <p className="stat-value">{snapshot.claims.length}</p>
        </div>
        <div
          className={cn(
            "pixel-corners stat-block",
            conflicts.length > 0
              ? "bg-state-failed/15"
              : "",
          )}
        >
          <p className="text-xs font-medium text-muted-foreground">
            Collisions
          </p>
          <p
            className={cn(
              "stat-value",
              conflicts.length > 0 && "text-state-failed",
            )}
          >
            {conflicts.length}
          </p>
        </div>
        <div className="pixel-corners stat-block">
          <p className="text-xs font-medium text-muted-foreground">
            Worktrees
          </p>
          <p className="stat-value">
            {snapshot.lanes.filter((lane) => lane.worktree).length}
          </p>
        </div>
      </div>

      {conflicts.length > 0 ? (
        <div className="rounded-lg border border-state-failed/40 bg-state-failed/10 p-3">
          <p className="text-xs font-medium text-state-failed">
            Advisory claim collisions — not locks, but a negotiation signal
          </p>
          <ul className="mt-1.5 space-y-1 text-xs">
            {conflicts.map((pair) => {
              const a = claimById.get(pair.a);
              const b = claimById.get(pair.b);
              return (
                <li key={`${pair.a}:${pair.b}`} className="font-mono">
                  {a?.resource ?? pair.a} ({lanesById.get(a?.lane_id ?? "")?.name ?? a?.lane_id}) ↔{" "}
                  {b?.resource ?? pair.b} ({lanesById.get(b?.lane_id ?? "")?.name ?? b?.lane_id})
                </li>
              );
            })}
          </ul>
        </div>
      ) : null}

      <div className="grid gap-5 xl:grid-cols-[minmax(0,1.45fr)_minmax(0,1fr)]">
        <section className="space-y-8">
          <Card>
            <CardHeader className="pb-2">
              <CardTitle>
                Claims by resource
              </CardTitle>
            </CardHeader>
            <CardContent className="pt-0">
              {snapshot.claims.length === 0 ? (
                <p className="text-xs text-muted-foreground">No active claims.</p>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full text-left text-xs">
                    <thead className="text-[11.5px] text-muted-foreground">
                      <tr>
                        <th className="px-2.5 py-2 font-medium">Resource</th>
                        <th className="px-2.5 py-2 font-medium">Lane</th>
                        <th className="px-2.5 py-2 font-medium">Intent</th>
                        <th className="px-2.5 py-2 font-medium">State</th>
                        <th className="px-2.5 py-2" />
                      </tr>
                    </thead>
                    <tbody>
                      {snapshot.claims.map((claim) => {
                        const lane = lanesById.get(claim.lane_id);
                        const collision = conflictIds.has(claim.id);
                        return (
                          <tr
                            key={claim.id}
                            className={cn(collision && "bg-state-failed/10")}
                          >
                            <td className="max-w-[16rem] px-2.5 py-2">
                              <span className="block truncate font-mono">{claim.resource}</span>
                              {claim.patterns && claim.patterns.length > 0 ? (
                                <span className="block truncate font-mono text-[11.5px] text-muted-foreground">
                                  {claim.patterns.join(", ")}
                                </span>
                              ) : null}
                            </td>
                            <td className="px-2.5 py-2">
                              <span className="inline-flex items-center gap-1.5">
                                {lane ? <HarnessBadge harness={lane.harness} showLabel={false} /> : null}
                                <span className="truncate">{lane?.name ?? claim.lane_id}</span>
                              </span>
                            </td>
                            <td className="max-w-[12rem] truncate px-2.5 py-2 text-muted-foreground">
                              {claim.intent || "—"}
                            </td>
                            <td className="px-2.5 py-2">
                              {collision ? (
                                <span className="font-mono text-[11.5px] text-state-failed">
                                  collision
                                </span>
                              ) : (
                                <span className="font-mono text-[11.5px] text-muted-foreground">
                                  {claim.status ?? "active"}
                                </span>
                              )}
                            </td>
                            <td className="px-2.5 py-2 text-right">
                              {!demo ? (
                                <Button
                                  variant="ghost"
                                  size="sm"
                                  disabled={busy === claim.resource}
                                  onClick={() => void release(claim.resource)}
                                  title="Release this advisory claim"
                                >
                                  <Unlock className="size-3.5" />
                                  Release
                                </Button>
                              ) : null}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}
            </CardContent>
          </Card>

          <Card>
            <CardHeader className="pb-2">
              <CardTitle>
                Branches and worktrees
              </CardTitle>
            </CardHeader>
            <CardContent className="space-y-2 pt-0">
              {snapshot.lanes.length === 0 ? (
                <p className="text-xs text-muted-foreground">No running lanes.</p>
              ) : (
                snapshot.lanes.map((lane) => (
                  <div
                    key={lane.id}
                    className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-muted/45 px-2.5 py-2 text-xs"
                  >
                    <span className="flex min-w-0 items-center gap-2">
                      <HarnessBadge harness={lane.harness} showLabel={false} />
                      <span className="font-medium">{lane.name}</span>
                      <span className="font-mono text-xs text-muted-foreground">
                        <GitBranch className="mr-1 inline size-3" />
                        {lane.branch ?? "no branch"}
                      </span>
                    </span>
                    <span
                      className="max-w-full truncate font-mono text-[11.5px] text-muted-foreground"
                      title={lane.worktree ?? undefined}
                    >
                      {lane.worktree ?? "no worktree"}
                    </span>
                  </div>
                ))
              )}
            </CardContent>
          </Card>
        </section>

        <aside className="space-y-4">
          <Card>
            <CardHeader className="pb-2">
              <CardTitle>
                Request a review
              </CardTitle>
            </CardHeader>
            <CardContent className="space-y-2 pt-0">
              {demo ? (
                <p className="text-xs text-muted-foreground">
                  Demo mode is read-only. Exit demo to run an ACP review exchange.
                </p>
              ) : (
                <>
                  <label className="block text-xs">
                    <span className="text-muted-foreground">Reviewer lane</span>
                    <select
                      value={reviewer}
                      onChange={(event) => setReviewer(event.target.value)}
                      className="mt-1 h-8 w-full rounded-lg border border-input bg-background px-2 text-xs outline-none focus:ring-2 focus:ring-ring"
                    >
                      <option value="">Choose a lane…</option>
                      {snapshot.lanes.map((lane) => (
                        <option key={lane.id} value={lane.id}>
                          {lane.name}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label className="block text-xs">
                    <span className="text-muted-foreground">Step (optional)</span>
                    <select
                      value={reviewStep}
                      onChange={(event) => setReviewStep(event.target.value)}
                      className="mt-1 h-8 w-full rounded-lg border border-input bg-background px-2 text-xs outline-none focus:ring-2 focus:ring-ring"
                    >
                      <option value="">No plan step / free diff</option>
                      {steps.map((step) => (
                        <option key={step.id} value={step.id}>
                          {step.title}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label className="block text-xs">
                    <span className="text-muted-foreground">Decision</span>
                    <select
                      value={decision}
                      onChange={(event) =>
                        setDecision(event.target.value as "accept" | "reject" | "counter")
                      }
                      className="mt-1 h-8 w-full rounded-lg border border-input bg-background px-2 text-xs outline-none focus:ring-2 focus:ring-ring"
                    >
                      <option value="accept">accept</option>
                      <option value="reject">reject</option>
                      <option value="counter">counter with a change</option>
                    </select>
                  </label>
                  {decision === "counter" ? (
                    <label className="block text-xs">
                      <span className="text-muted-foreground">Requested change</span>
                      <input
                        value={changeRequest}
                        onChange={(event) => setChangeRequest(event.target.value)}
                        placeholder="extract pricing helper"
                        className="mt-1 h-8 w-full rounded-lg border border-input bg-background px-2 text-xs outline-none focus:ring-2 focus:ring-ring"
                      />
                    </label>
                  ) : null}
                  <Button
                    size="sm"
                    disabled={busy === "review" || !reviewer || (!reviewStep && !reviewer)}
                    onClick={() => void requestReview()}
                  >
                    <Send className="size-3.5" />
                    {busy === "review" ? "Requesting…" : "Run review exchange"}
                  </Button>
                  <p className="text-[11.5px] text-muted-foreground">
                    Runs an ACP propose → accept/reject/counter exchange and records every move on
                    the bus.
                  </p>
                </>
              )}
            </CardContent>
          </Card>

          <Card>
            <CardHeader className="pb-2">
              <CardTitle>
                Change and review timeline ({events.length})
              </CardTitle>
            </CardHeader>
            <CardContent className="space-y-2 pt-0">
              {events.length === 0 ? (
                <p className="text-xs text-muted-foreground">No claim, handoff or review events yet.</p>
              ) : (
                <ol className="space-y-2">
                  {events.map((event) => (
                    <li key={event.id} className="text-xs">
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-mono text-muted-foreground">
                          #{event.seq} {event.event_type}
                        </span>
                        <span className="text-[11.5px] text-muted-foreground">
                          <RelativeTime iso={event.created_at} />
                        </span>
                      </div>
                      <p className="mt-0.5 text-foreground/90">{event.summary}</p>
                    </li>
                  ))}
                </ol>
              )}
            </CardContent>
          </Card>
        </aside>
      </div>
    </SessionPage>
  );
}
