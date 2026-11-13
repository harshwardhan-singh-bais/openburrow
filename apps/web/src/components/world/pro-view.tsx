"use client";

import { useMemo, useState } from "react";
import Link from "next/link";
import { Play, ShieldAlert } from "lucide-react";

import { BusFeed } from "@/components/bus-feed";
import { HarnessBadge } from "@/components/harness-badge";
import { useSession } from "@/components/session-provider";
import { StatusBadge } from "@/components/status-badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { ApiError, adapters, lanes as lanesApi } from "@/lib/api";
import { LANE_LABELS, LANE_TONES } from "@/lib/format";
import { usePoll } from "@/lib/use-poll";
import { cn } from "@/lib/utils";
import { claimConflicts } from "@/lib/world/voxel";

export function ProView({
  selectedLaneId,
  onSelectLane,
}: {
  selectedLaneId: string;
  onSelectLane: (laneId: string) => void;
}) {
  const {
    activeSessionId,
    snapshot,
    demo,
    refreshSnapshot,
    sessionHref,
  } = useSession();
  const conflictIds = useMemo(
    () => new Set(claimConflicts(snapshot.claims).flatMap((pair) => [pair.a, pair.b])),
    [snapshot.claims],
  );

  const [laneName, setLaneName] = useState("agent-2");
  const [harness, setHarness] = useState("mock");
  const [claimsText, setClaimsText] = useState("");
  const [starting, setStarting] = useState(false);
  const [startStatus, setStartStatus] = useState<string | null>(null);
  const [startError, setStartError] = useState<string | null>(null);

  const adapterState = usePoll((signal) => adapters.list(signal), {
    intervalMs: 60_000,
    enabled: !demo && Boolean(activeSessionId),
  });
  const adapterNames = (adapterState.data ?? []).map((adapter) => adapter.name);

  const startLane = async () => {
    if (!activeSessionId || demo || !laneName.trim()) return;
    setStarting(true);
    setStartError(null);
    setStartStatus(null);
    try {
      await lanesApi.start(activeSessionId, {
        name: laneName.trim(),
        harness,
        claims: claimsText
          .split(",")
          .map((item) => item.trim())
          .filter(Boolean),
      });
      setStartStatus(`Lane ${laneName.trim()} started.`);
      setClaimsText("");
      refreshSnapshot();
    } catch (cause) {
      setStartError(cause instanceof ApiError ? cause.label : "Could not start the lane.");
    } finally {
      setStarting(false);
    }
  };

  const blockingTasks = snapshot.tasks.filter(
    (task) => task.state === "input_required" || task.state === "auth_required",
  );
  const pendingApprovals = snapshot.approvals.filter((approval) => approval.status === "pending");

  return (
    <div className="space-y-8">
      <div className="grid gap-5 sm:grid-cols-4">
        {[
          { label: "Running lanes", value: snapshot.lanes.length, href: "/world" },
          { label: "Active claims", value: snapshot.claims.length, href: "/changes" },
          { label: "Blocking tasks", value: blockingTasks.length, href: "/approvals" },
          { label: "Pending approvals", value: pendingApprovals.length, href: "/approvals" },
        ].map((item) => (
          <Link
            key={item.label}
            href={sessionHref(item.href)}
            className="block-tile px-3 py-2.5 transition-colors hover:border-ring/60"
          >
            <p className="text-xs font-medium text-muted-foreground">
              {item.label}
            </p>
            <p className="stat-value">{item.value}</p>
          </Link>
        ))}
      </div>

      <div className="grid gap-5 xl:grid-cols-[minmax(0,1.35fr)_minmax(0,1fr)]">
        <section className="space-y-8">
          <Card>
            <CardHeader className="pb-2">
              <CardTitle className="flex items-center justify-between">
                <span>Lanes</span>
                <span className="font-mono">{snapshot.lanes.length} running</span>
              </CardTitle>
            </CardHeader>
            <CardContent className="space-y-2 pt-0">
              {snapshot.lanes.length === 0 ? (
                <p className="text-xs text-muted-foreground">
                  No running lanes in this session.
                </p>
              ) : (
                snapshot.lanes.map((lane) => {
                  const selected = lane.id === selectedLaneId;
                  return (
                    <button
                      key={lane.id}
                      type="button"
                      onClick={() => onSelectLane(lane.id)}
                      className={cn(
                        "w-full rounded-lg border p-3 text-left transition-colors",
                        selected
                          ? "border-ring bg-secondary/60"
                          : "border-border bg-background hover:bg-accent/60",
                      )}
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex min-w-0 items-center gap-2">
                          <HarnessBadge harness={lane.harness} showLabel={false} />
                          <span className="truncate text-sm font-medium">{lane.name}</span>
                        </div>
                        <StatusBadge
                          tone={LANE_TONES[lane.status]}
                          label={LANE_LABELS[lane.status]}
                          pulse={lane.status === "working" || lane.status === "negotiating"}
                        />
                      </div>
                      <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
                        <HarnessBadge harness={lane.harness} />
                        <span className="truncate font-mono">{lane.branch ?? "no branch"}</span>
                        <span className="truncate" title={lane.owner}>
                          owner {lane.owner || "—"}
                        </span>
                      </div>
                      {lane.last_error ? (
                        <p className="mt-2 text-xs text-state-failed">{lane.last_error}</p>
                      ) : null}
                    </button>
                  );
                })
              )}
            </CardContent>
          </Card>

          <Card>
            <CardHeader className="pb-2">
              <CardTitle>
                Claims and files
              </CardTitle>
            </CardHeader>
            <CardContent className="space-y-1.5 pt-0">
              {snapshot.claims.length === 0 ? (
                <p className="text-xs text-muted-foreground">No active claims.</p>
              ) : (
                snapshot.claims.map((claim) => {
                  const lane = snapshot.lanes.find((item) => item.id === claim.lane_id);
                  const conflict = conflictIds.has(claim.id);
                  return (
                    <button
                      key={claim.id}
                      type="button"
                      onClick={() => onSelectLane(claim.lane_id)}
                      className={cn(
                        "flex w-full items-center justify-between gap-3 rounded-lg border px-2.5 py-2 text-left text-xs",
                        conflict
                          ? "border-state-failed/50 bg-state-failed/10"
                          : "border-border bg-muted/20 hover:bg-accent/60",
                      )}
                    >
                      <span className="min-w-0">
                        <span className="block truncate font-mono">{claim.resource}</span>
                        <span className="mt-0.5 block truncate text-xs text-muted-foreground">
                          {lane?.name ?? claim.lane_id}
                          {claim.intent ? ` · ${claim.intent}` : ""}
                        </span>
                      </span>
                      {conflict ? (
                        <span className="shrink-0 font-mono text-[11.5px] text-state-failed">
                          collision
                        </span>
                      ) : null}
                    </button>
                  );
                })
              )}
            </CardContent>
          </Card>

          {!demo ? (
            <Card>
              <CardHeader className="pb-2">
                <CardTitle>
                  Start a lane
                </CardTitle>
              </CardHeader>
              <CardContent className="pt-0">
                <form
                  className="grid gap-2 sm:grid-cols-2"
                  onSubmit={(event) => {
                    event.preventDefault();
                    void startLane();
                  }}
                >
                  <label className="text-xs">
                    <span className="text-muted-foreground">Name</span>
                    <input
                      value={laneName}
                      onChange={(event) => setLaneName(event.target.value)}
                      className="mt-1 h-8 w-full rounded-lg border border-input bg-background px-2 text-xs outline-none focus:ring-2 focus:ring-ring"
                    />
                  </label>
                  <label className="text-xs">
                    <span className="text-muted-foreground">Harness</span>
                    <select
                      value={harness}
                      onChange={(event) => setHarness(event.target.value)}
                      className="mt-1 h-8 w-full rounded-lg border border-input bg-background px-2 text-xs outline-none focus:ring-2 focus:ring-ring"
                    >
                      {adapterNames.length === 0 ? <option value="mock">mock</option> : null}
                      {adapterNames.map((name) => (
                        <option key={name} value={name}>
                          {name}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label className="text-xs">
                    <span className="text-muted-foreground">Claims (comma separated)</span>
                    <input
                      value={claimsText}
                      onChange={(event) => setClaimsText(event.target.value)}
                      placeholder="src/checkout/*"
                      className="mt-1 h-8 w-full rounded-lg border border-input bg-background px-2 font-mono text-xs outline-none focus:ring-2 focus:ring-ring"
                    />
                  </label>
                  <div className="flex items-center gap-2 sm:col-span-2">
                    <Button type="submit" size="sm" disabled={starting || !activeSessionId}>
                      <Play className="size-3.5" />
                      {starting ? "Starting…" : "Start lane"}
                    </Button>
                    {startStatus ? (
                      <span role="status" className="text-xs text-muted-foreground">
                        {startStatus}
                      </span>
                    ) : null}
                    {startError ? (
                      <span role="alert" className="text-xs text-state-failed">
                        {startError}
                      </span>
                    ) : null}
                  </div>
                </form>
              </CardContent>
            </Card>
          ) : null}
        </section>

        <aside className="space-y-4">
          <Card>
            <CardHeader className="pb-2">
              <CardTitle className="flex items-center justify-between">
                <span>Bus feed</span>
                <Link href={sessionHref("/chat")} className="hover:text-foreground hover:underline">
                  open chat
                </Link>
              </CardTitle>
            </CardHeader>
            <CardContent className="pt-0">
              <BusFeed
                events={snapshot.events}
                refreshing={snapshot.refreshing}
                emptyHint="No events yet in this session."
              />
            </CardContent>
          </Card>

          <Card>
            <CardHeader className="pb-2">
              <CardTitle>
                Needs a human
              </CardTitle>
            </CardHeader>
            <CardContent className="space-y-2 pt-0">
              {blockingTasks.length === 0 && pendingApprovals.length === 0 ? (
                <p className="text-xs text-muted-foreground">Nothing blocked on a human.</p>
              ) : null}
              {pendingApprovals.map((approval) => (
                <Link
                  key={approval.id}
                  href={sessionHref("/approvals")}
                  className="flex items-start gap-2 rounded-lg border border-state-blocked/40 bg-state-blocked/10 p-2 text-xs"
                >
                  <ShieldAlert className="mt-0.5 size-3.5 shrink-0 text-state-blocked" />
                  <span className="min-w-0">
                    <span className="block truncate font-mono">{approval.action}</span>
                    <span className="block text-xs text-muted-foreground">
                      {approval.risk_tier ?? "unknown"} risk · {approval.status}
                    </span>
                  </span>
                </Link>
              ))}
              {blockingTasks.map((task) => (
                <Link
                  key={task.id}
                  href={sessionHref("/approvals")}
                  className="block rounded-xl bg-muted/45 p-2 text-xs hover:bg-accent/60"
                >
                  <span className="block truncate font-medium">
                    {task.title || task.description || task.id}
                  </span>
                  <span className="mt-0.5 block text-xs text-muted-foreground">
                    {task.assignee_lane ?? task.lane_id ?? "unassigned"} · {task.state}
                  </span>
                  {task.blocking_reason ? (
                    <span className="mt-0.5 block text-xs text-state-blocked">
                      {task.blocking_reason}
                    </span>
                  ) : null}
                </Link>
              ))}
            </CardContent>
          </Card>
        </aside>
      </div>
    </div>
  );
}
