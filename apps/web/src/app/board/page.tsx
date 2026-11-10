"use client";

import { useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { Activity, ArrowRight, Plus, Radio, Search, Sparkles } from "lucide-react";

import { DaemonOfflinePanel } from "@/components/daemon-offline-panel";
import { HarnessBadge } from "@/components/harness-badge";
import { useSession } from "@/components/session-provider";
import { StatusBadge } from "@/components/status-badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { EmptyState, LoadingState } from "@/components/ui/states";
import { formatDuration, LANE_LABELS, LANE_TONES, SESSION_TONES } from "@/lib/format";
import { cn } from "@/lib/utils";
import type { Lane } from "@/types/openburrow";

export default function BoardPage() {
  const router = useRouter();
  const {
    sessions,
    activeSessionId,
    selectSession,
    demo,
    enterDemo,
    daemonStatus,
    daemonError,
    daemonLoading,
    refreshDaemon,
    snapshot,
    alerts,
    sessionHref,
    refreshSnapshot,
  } = useSession();
  const [laneFilter, setLaneFilter] = useState("");

  // The Board has to stay readable when a room brings dozens of agents: search
  // across name, harness, owner, role, branch and claims, then group the lanes
  // by the person whose agent each one is.
  const laneGroups = useMemo(() => {
    const needle = laneFilter.trim().toLowerCase();
    const groups = new Map<string, Lane[]>();
    for (const lane of snapshot.lanes) {
      const haystack = [
        lane.name,
        lane.harness,
        lane.owner,
        lane.role,
        lane.branch ?? "",
        ...(lane.claims ?? []),
        typeof lane.metadata?.machine === "string" ? lane.metadata.machine : "",
      ]
        .join(" ")
        .toLowerCase();
      if (needle && !haystack.includes(needle)) continue;
      const owner = (lane.owner ?? "").trim() || "unowned";
      const key = owner.slice(0, 1).toUpperCase() + owner.slice(1);
      const list = groups.get(key) ?? [];
      list.push(lane);
      groups.set(key, list);
    }
    return [...groups.entries()];
  }, [snapshot.lanes, laneFilter]);

  if (!demo && daemonLoading && !daemonStatus) {
    return (
      <div className="space-y-8">
        <h1 className="page-title">Board</h1>
        <LoadingState label="Asking the daemon what is running…" />
      </div>
    );
  }

  if (!demo && daemonError && !daemonStatus) {
    return (
      <div className="space-y-8">
        <h1 className="page-title">Board</h1>
        <DaemonOfflinePanel error={daemonError} onRetry={refreshDaemon} retrying={false} />
        <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
          <span>No daemon yet? The deterministic demo fixture runs entirely in the page.</span>
          <Button variant="outline" size="sm" onClick={enterDemo}>
            <Sparkles className="size-3.5" />
            Open demo session
          </Button>
        </div>
      </div>
    );
  }

  const visibleSessions = demo
    ? snapshot.session
      ? [snapshot.session]
      : []
    : sessions;
  const blockingTasks = snapshot.tasks.filter(
    (task) => task.state === "input_required" || task.state === "auth_required",
  ).length;
  const pendingApprovals = snapshot.approvals.filter(
    (approval) => approval.status === "pending",
  ).length;
  const latestEvent = snapshot.events[snapshot.events.length - 1] ?? null;

  const openSession = (sessionId: string) => {
    selectSession(sessionId);
    router.push(sessionHref("/world", sessionId));
  };

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="page-title">Board</h1>
          <p className="mt-3 max-w-3xl text-base leading-relaxed text-muted-foreground">
            What is running, and what needs a human. Everything here is polled from the daemon or
            from the explicit demo fixture.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button variant="outline" size="sm" onClick={demo ? refreshSnapshot : refreshDaemon}>
            <Activity className="size-3.5" />
            Refresh
          </Button>
          <Button asChild size="sm">
            <Link href={sessionHref("/sessions/new")}>
              <Plus className="size-3.5" />
              New task
            </Link>
          </Button>
        </div>
      </div>

      {snapshot.error && snapshot.session ? (
        <div className="rounded-lg border border-state-blocked/40 bg-state-blocked/10 px-3 py-2 text-xs text-state-blocked">
          The last poll failed ({snapshot.error.code}). What is below may be out of date.
        </div>
      ) : null}

      <div className="grid gap-5 sm:grid-cols-2 xl:grid-cols-4">
        <div className="pixel-corners stat-block">
          <p className="text-xs font-medium text-muted-foreground">
            Open sessions
          </p>
          <p className="stat-value">{visibleSessions.length}</p>
        </div>
        <div className="pixel-corners stat-block">
          <p className="text-xs font-medium text-muted-foreground">
            Running lanes
          </p>
          <p className="stat-value">{snapshot.lanes.length}</p>
        </div>
        <div
          className={cn(
            "pixel-corners stat-block",
            alerts.length > 0
              ? "bg-state-blocked/15"
              : "",
          )}
        >
          <p className="text-xs font-medium text-muted-foreground">
            Needs attention
          </p>
          <p className="stat-value">
            {blockingTasks + pendingApprovals + alerts.length}
          </p>
        </div>
        <div className="pixel-corners stat-block">
          <p className="text-xs font-medium text-muted-foreground">
            Daemon / relay
          </p>
          <p className="mt-1 flex items-center gap-2 text-sm font-medium">
            <span
              aria-hidden="true"
              className={cn(
                "size-2 rounded-lg",
                daemonStatus ? "bg-state-done" : "bg-state-idle",
              )}
            />
            {daemonStatus ? `v${daemonStatus.version}` : demo ? "demo fixture" : "offline"}
            {daemonStatus?.relay?.enabled ? (
              <span className="inline-flex items-center gap-1 text-xs text-muted-foreground">
                <Radio className="size-3" />
                {daemonStatus.relay.connected ? "relay up" : "relay down"}
              </span>
            ) : null}
          </p>
        </div>
      </div>

      <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_20rem]">
        <section className="space-y-8">
          <div className="flex items-center justify-between">
            <h2 className="font-display text-xl font-bold tracking-tight">Open sessions</h2>
            <span className="font-mono text-[11.5px] text-muted-foreground">
              {visibleSessions.length} open
            </span>
          </div>

          {visibleSessions.length === 0 ? (
            <EmptyState
              title="No open sessions"
              description="A session is one goal, a set of harness lanes, one bus log and one reel."
              action={
                <div className="flex flex-wrap items-center justify-center gap-2">
                  <Button asChild size="sm">
                    <Link href="/sessions/new">Start a task</Link>
                  </Button>
                  <Button variant="outline" size="sm" onClick={enterDemo}>
                    Open demo session
                  </Button>
                </div>
              }
            />
          ) : (
            <div className="overflow-hidden block-tile">
              {visibleSessions.map((session) => {
                const active = session.id === activeSessionId;
                return (
                  <button
                    key={session.id}
                    type="button"
                    onClick={() => openSession(session.id)}
                    className={cn(
                      "flex w-full flex-wrap items-center justify-between gap-3 rounded-xl px-4 py-3 text-left transition-colors",
                      active ? "bg-secondary/50" : "hover:bg-secondary/30",
                    )}
                  >
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="truncate text-sm font-medium">{session.name}</span>
                        <StatusBadge
                          tone={SESSION_TONES[session.status]}
                          label={session.status}
                        />
                        {active ? (
                          <span className="rounded border border-ring/60 px-1.5 py-0.5 font-mono text-[11.5px] text-muted-foreground">
                            active
                          </span>
                        ) : null}
                      </div>
                      <p className="mt-1 line-clamp-1 text-xs text-muted-foreground">
                        {session.description || "no description"}
                      </p>
                      <p className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-0.5 text-xs text-muted-foreground">
                        <span className="font-mono">{session.branch}</span>
                        <span>owner {session.owner}</span>
                        {session.tags.length > 0 ? <span>{session.tags.join(", ")}</span> : null}
                      </p>
                    </div>
                    <ArrowRight className="size-4 shrink-0 text-muted-foreground" />
                  </button>
                );
              })}
            </div>
          )}

          {snapshot.session ? (
            <div className="space-y-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h2 className="font-display text-xl font-bold tracking-tight">
                  Active session lanes
                  <span className="ml-2 font-normal text-muted-foreground">
                    {snapshot.session.name}
                  </span>
                </h2>
                <div className="flex items-center gap-2">
                  <label className="flex items-center gap-1.5 rounded-lg border border-input px-2">
                    <Search className="size-3.5 text-muted-foreground" />
                    <input
                      value={laneFilter}
                      onChange={(event) => setLaneFilter(event.target.value)}
                      placeholder="filter agents, people, harnesses…"
                      aria-label="Filter session lanes"
                      className="h-8 w-48 min-w-0 bg-transparent text-xs outline-none"
                    />
                  </label>
                  <Link
                    href={sessionHref("/world")}
                    className="text-xs text-muted-foreground hover:text-foreground hover:underline"
                  >
                    open world
                  </Link>
                </div>
              </div>
              {snapshot.lanes.length === 0 ? (
                <p className="rounded-lg border border-dashed border-border p-4 text-xs text-muted-foreground">
                  No running lanes. Open the world in Pro view to start one.
                </p>
              ) : laneGroups.length === 0 ? (
                <p className="rounded-lg border border-dashed border-border p-4 text-xs text-muted-foreground">
                  No lane matches that filter.
                </p>
              ) : (
                <div className="space-y-5">
                  {laneGroups.map(([person, lanes]) => (
                    <div key={person}>
                      <p className="mb-2 font-mono text-[10px] uppercase tracking-wider text-muted-foreground">
                        {person}&apos;s agents ({lanes.length})
                      </p>
                      <div className="grid gap-2.5 sm:grid-cols-2">
                        {lanes.map((lane) => (
                          <button
                            key={lane.id}
                            type="button"
                            onClick={() => openSession(lane.session_id)}
                            className="block-tile p-6 text-left transition-colors hover:bg-accent/60"
                          >
                            <div className="flex items-center justify-between gap-2">
                              <span className="flex min-w-0 items-center gap-2">
                                <HarnessBadge harness={lane.harness} showLabel={false} />
                                <span className="truncate text-sm font-medium">{lane.name}</span>
                              </span>
                              <StatusBadge
                                tone={LANE_TONES[lane.status]}
                                label={LANE_LABELS[lane.status]}
                                pulse={lane.status === "working" || lane.status === "negotiating"}
                              />
                            </div>
                            <div className="mt-1.5 flex flex-wrap items-center gap-x-2 text-xs text-muted-foreground">
                              <HarnessBadge harness={lane.harness} />
                              <span className="truncate font-mono">
                                {lane.branch ?? "no branch"}
                              </span>
                              {typeof lane.metadata?.machine === "string" ? (
                                <span className="truncate">{String(lane.metadata.machine)}</span>
                              ) : null}
                            </div>
                            {lane.claims.length > 0 ? (
                              <div className="mt-2 flex flex-wrap gap-1">
                                {lane.claims.slice(0, 3).map((claim) => (
                                  <span
                                    key={claim}
                                    className="rounded border border-border bg-secondary px-1.5 py-0.5 font-mono text-[11.5px] text-muted-foreground"
                                  >
                                    {claim}
                                  </span>
                                ))}
                              </div>
                            ) : null}
                          </button>
                        ))}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          ) : null}
        </section>

        <aside className="space-y-4">
          <Card>
            <CardHeader className="pb-2">
              <CardTitle>
                Needs a human ({alerts.length})
              </CardTitle>
            </CardHeader>
            <CardContent className="space-y-2 pt-0">
              {alerts.length === 0 ? (
                <p className="text-xs text-muted-foreground">Nothing waiting on a decision.</p>
              ) : (
                alerts.slice(0, 6).map((alert) => (
                  <Link
                    key={alert.id}
                    href={sessionHref(alert.href.split("?")[0] ?? alert.href)}
                    className="block rounded-xl bg-muted/45 px-2.5 py-2 text-xs hover:bg-accent/60"
                  >
                    <span className="block text-xs font-medium text-state-blocked">
                      {alert.kind}
                    </span>
                    <span className="mt-0.5 block truncate">{alert.detail}</span>
                  </Link>
                ))
              )}
            </CardContent>
          </Card>

          <Card>
            <CardHeader className="pb-2">
              <CardTitle>
                Latest bus event
              </CardTitle>
            </CardHeader>
            <CardContent className="pt-0">
              {latestEvent ? (
                <div className="text-xs">
                  <p className="font-mono text-xs text-muted-foreground">
                    #{latestEvent.seq} {latestEvent.event_type}
                  </p>
                  <p className="mt-1">{latestEvent.summary}</p>
                  <Link
                    href={sessionHref("/chat")}
                    className="mt-2 inline-block text-xs text-state-working hover:underline"
                  >
                    open chat
                  </Link>
                </div>
              ) : (
                <p className="text-xs text-muted-foreground">No events yet.</p>
              )}
            </CardContent>
          </Card>

          <Card>
            <CardHeader className="pb-2">
              <CardTitle>
                Runtime
              </CardTitle>
            </CardHeader>
            <CardContent className="space-y-1.5 pt-0 text-xs">
              <div className="flex justify-between gap-2">
                <span className="text-muted-foreground">uptime</span>
                <span className="font-mono">
                  {daemonStatus ? formatDuration(daemonStatus.uptime_s) : "—"}
                </span>
              </div>
              <div className="flex justify-between gap-2">
                <span className="text-muted-foreground">sessions</span>
                <span className="font-mono">{daemonStatus?.open_sessions ?? "—"}</span>
              </div>
              <div className="flex justify-between gap-2">
                <span className="text-muted-foreground">relay</span>
                <span className="font-mono">
                  {daemonStatus?.relay?.enabled
                    ? daemonStatus.relay.connected
                      ? "connected"
                      : "disconnected"
                    : "off"}
                </span>
              </div>
              <div className="flex flex-wrap gap-2 pt-1">
                <Link href={sessionHref("/harnesses")} className="text-state-working hover:underline">
                  Harnesses
                </Link>
                <Link href={sessionHref("/system")} className="text-state-working hover:underline">
                  System
                </Link>
                <Link href={sessionHref("/reels")} className="text-state-working hover:underline">
                  Reels
                </Link>
              </div>
            </CardContent>
          </Card>

          {!demo && sessions.length === 0 ? (
            <button
              type="button"
              onClick={enterDemo}
              className="w-full rounded-lg border border-dashed border-border p-3 text-left text-xs text-muted-foreground hover:border-state-governance/50 hover:text-foreground"
            >
              <Sparkles className="mb-1 size-3.5 text-state-governance" />
              No sessions yet? Open the demo fixture to explore every screen without installing a
              harness.
            </button>
          ) : null}
        </aside>
      </div>
    </div>
  );
}
