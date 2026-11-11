"use client";

import { useMemo, useState } from "react";
import { RelativeTime } from "@/components/relative-time";
import { LifeBuoy, RotateCcw } from "lucide-react";

import { SessionPage } from "@/components/session-page";
import { useSession } from "@/components/session-provider";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { ApiError, sessions as sessionsApi } from "@/lib/api";

import { usePoll } from "@/lib/use-poll";
import { cn } from "@/lib/utils";

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

export default function RecoveryPage() {
  const {
    activeSessionId,
    snapshot,
    demo,
    daemonStatus,
    refreshSnapshot,
    refreshDaemon,
  } = useSession();
  const [busy, setBusy] = useState(false);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [status, setStatus] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const recovery = asRecord(daemonStatus?.recovery);
  const deadLettered = Array.isArray(recovery.dead_lettered_lanes)
    ? recovery.dead_lettered_lanes.map(String)
    : [];
  const breakers = asRecord(recovery.circuit_breakers);
  const bulkhead = asRecord(recovery.bulkhead);
  const retryCounts = asRecord(recovery.retry_counts);

  const events = useMemo(
    () =>
      snapshot.events
        .filter((event) =>
          /^(recovery|checkpoint|session\.resumed|session\.resume|governance\.flag)/.test(
            event.event_type,
          ),
        )
        .slice()
        .reverse()
        .slice(0, 30),
    [snapshot.events],
  );

  const checkpointsState = usePoll(
    (signal) => sessionsApi.recoveryCheckpoints(activeSessionId, signal),
    { intervalMs: 5000, enabled: !demo && Boolean(activeSessionId) },
  );
  const checkpoints = checkpointsState.data ?? [];

  const act = async (key: string, action: () => Promise<unknown>, okMessage: string) => {
    if (!activeSessionId || demo) return;
    setBusy(true);
    setBusyKey(key);
    setStatus(null);
    setError(null);
    try {
      await action();
      setStatus(okMessage);
      refreshSnapshot();
      refreshDaemon();
      checkpointsState.refresh();
    } catch (cause) {
      setError(cause instanceof ApiError ? cause.label : "Recovery action failed.");
    } finally {
      setBusy(false);
      setBusyKey(null);
    }
  };

  const requeueOrphans = () =>
    act(
      "requeue",
      () => sessionsApi.requeueOrphans(activeSessionId, 60),
      "Orphaned lanes older than 60s were requeued from checkpoints.",
    );

  const resetBreaker = (harness: string) =>
    act(
      `breaker:${harness}`,
      () => sessionsApi.resetBreaker(activeSessionId, harness),
      `Circuit breaker for ${harness} reset to closed.`,
    );

  const clearDeadLetter = (laneId: string) =>
    act(
      `dead:${laneId}`,
      () => sessionsApi.clearDeadLetter(activeSessionId, laneId),
      `Dead letter cleared for ${laneId}.`,
    );

  const resume = async () => {
    if (!activeSessionId || demo) return;
    setBusy(true);
    setStatus(null);
    setError(null);
    try {
      const result = await sessionsApi.resume(activeSessionId, "manual resume from dashboard");
      setStatus(
        `Resume requested: ${JSON.stringify(result).slice(0, 240)}`,
      );
      refreshSnapshot();
      refreshDaemon();
    } catch (cause) {
      setError(cause instanceof ApiError ? cause.label : "Resume failed.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <SessionPage
      title="Recovery Center"
      description="Crash recovery, checkpoints, dead letters and circuit breakers. The status comes from the daemon's RecoveryManager, not a guess."
      actions={
        <>
          <Button variant="outline" size="sm" onClick={refreshDaemon}>
            Refresh status
          </Button>
          {!demo ? (
            <Button
              variant="outline"
              size="sm"
              disabled={busy}
              onClick={() => void requeueOrphans()}
            >
              {busyKey === "requeue" ? "Requeuing…" : "Requeue orphans"}
            </Button>
          ) : null}
          {!demo ? (
            <Button variant="outline" size="sm" disabled={busy} onClick={() => void resume()}>
              <RotateCcw className="size-3.5" />
              {busy ? "Resuming…" : "Resume session"}
            </Button>
          ) : null}
        </>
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
      {demo ? (
        <p className="rounded-lg border border-state-governance/40 bg-state-governance/10 px-3 py-2 text-xs text-state-governance">
          Demo mode is read-only. Recovery status below is the live daemon&apos;s, while the event list
          comes from the demo fixture.
        </p>
      ) : null}

      <div className="grid gap-5 sm:grid-cols-2 lg:grid-cols-4">
        <div className="pixel-corners stat-block">
          <p className="text-xs font-medium text-muted-foreground">
            Auto resume
          </p>
          <p className="mt-1 text-lg font-semibold">
            {recovery.auto_resume === undefined
              ? "—"
              : recovery.auto_resume
                ? "on"
                : "off"}
          </p>
        </div>
        <div className="pixel-corners stat-block">
          <p className="text-xs font-medium text-muted-foreground">
            Checkpoint interval
          </p>
          <p className="mt-1 text-lg font-semibold tabular-nums">
            {typeof recovery.checkpoint_interval_s === "number"
              ? `${recovery.checkpoint_interval_s}s`
              : "—"}
          </p>
        </div>
        <div className="pixel-corners stat-block">
          <p className="text-xs font-medium text-muted-foreground">
            Dead letter after
          </p>
          <p className="mt-1 text-lg font-semibold tabular-nums">
            {typeof recovery.dead_letter_after === "number"
              ? `${recovery.dead_letter_after} failures`
              : "—"}
          </p>
        </div>
        <div
          className={cn(
            "pixel-corners stat-block",
            deadLettered.length > 0
              ? "bg-state-failed/15"
              : "",
          )}
        >
          <p className="text-xs font-medium text-muted-foreground">
            Dead-lettered lanes
          </p>
          <p className="mt-1 text-lg font-semibold tabular-nums">{deadLettered.length}</p>
        </div>
      </div>

      {deadLettered.length > 0 ? (
        <div className="rounded-lg border border-state-failed/40 bg-state-failed/10 p-3">
          <p className="flex items-center gap-1.5 text-xs font-medium text-state-failed">
            <LifeBuoy className="size-3.5" />
            Lanes that exceeded the retry ceiling
          </p>
          <ul className="mt-1.5 space-y-1 font-mono text-xs">
            {deadLettered.map((laneId) => (
              <li key={laneId} className="flex items-center justify-between gap-2">
                <span className="truncate">{laneId}</span>
                {!demo ? (
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={busy}
                    onClick={() => void clearDeadLetter(laneId)}
                  >
                    Clear
                  </Button>
                ) : null}
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
        <Card>
          <CardHeader className="pb-2">
            <CardTitle>
              Circuit breakers by harness
            </CardTitle>
          </CardHeader>
          <CardContent className="pt-0">
            {Object.keys(breakers).length === 0 ? (
              <p className="text-xs text-muted-foreground">
                No breaker activity yet — no harness has failed a spawn repeatedly.
              </p>
            ) : (
              <ul className="space-y-2">
                {Object.entries(breakers).map(([harness, raw]) => {
                  const state = asRecord(raw);
                  const open = Boolean(state.open);
                  return (
                    <li
                      key={harness}
                      className={cn(
                        "flex items-center justify-between gap-2 rounded-lg border px-2.5 py-2 text-xs",
                        open
                          ? "bg-state-failed/15"
                          : "border-border bg-background",
                      )}
                    >
                      <span className="font-mono">{harness}</span>
                      <span className="flex items-center gap-2 font-mono text-xs text-muted-foreground">
                        failures {String(state.failures ?? 0)} ·{" "}
                        <span className={open ? "text-state-failed" : "text-state-done"}>
                          {open ? "open" : "closed"}
                        </span>
                        {!demo ? (
                          <Button
                            variant="outline"
                            size="sm"
                            disabled={busy}
                            onClick={() => void resetBreaker(harness)}
                          >
                            Reset
                          </Button>
                        ) : null}
                      </span>
                    </li>
                  );
                })}
              </ul>
            )}
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="pb-2">
            <CardTitle>
              Bulkhead and retries
            </CardTitle>
          </CardHeader>
          <CardContent className="space-y-3 pt-0 text-xs">
            <div>
              <p className="text-xs font-medium text-muted-foreground">
                Bulkhead
              </p>
              {Object.keys(bulkhead).length === 0 ? (
                <p className="mt-1 text-muted-foreground">No bulkhead data.</p>
              ) : (
                <pre className="transcript mt-1 max-h-32 overflow-auto rounded-xl bg-muted/45 p-2 text-xs">
                  {JSON.stringify(bulkhead, null, 2)}
                </pre>
              )}
            </div>
            <div>
              <p className="text-xs font-medium text-muted-foreground">
                Retry counts
              </p>
              {Object.keys(retryCounts).length === 0 ? (
                <p className="mt-1 text-muted-foreground">No lane retries recorded.</p>
              ) : (
                <ul className="mt-1 space-y-1 font-mono text-xs">
                  {Object.entries(retryCounts).map(([laneId, count]) => (
                    <li key={laneId} className="flex justify-between">
                      <span className="truncate">{laneId}</span>
                      <span>{String(count)}</span>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </CardContent>
        </Card>
      </div>

      <Card>
        <CardHeader className="pb-2">
          <CardTitle>
            Checkpoints ({checkpoints.length})
          </CardTitle>
        </CardHeader>
        <CardContent className="pt-0">
          {checkpoints.length === 0 ? (
            <p className="text-xs text-muted-foreground">
              No checkpoints recorded for this session yet.
            </p>
          ) : (
            <ul className="space-y-1.5">
              {checkpoints.slice(0, 12).map((checkpoint, index) => (
                <li
                  key={String(checkpoint.id ?? index)}
                  className="rounded-lg border border-border px-2.5 py-2 font-mono text-xs"
                >
                  {JSON.stringify(checkpoint)}
                </li>
              ))}
            </ul>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader className="pb-2">
          <CardTitle>
            Recovery timeline ({events.length})
          </CardTitle>
        </CardHeader>
        <CardContent className="pt-0">
          {events.length === 0 ? (
            <p className="text-xs text-muted-foreground">
              No recovery, checkpoint or governance alert events in this session&apos;s bus window.
            </p>
          ) : (
            <ol className="space-y-2">
              {events.map((event) => (
                <li key={event.id} className="rounded-lg border border-border px-2.5 py-2 text-xs">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-mono text-xs text-muted-foreground">
                      #{event.seq} {event.event_type}
                    </span>
                    <span className="text-[11.5px] text-muted-foreground">
                      <RelativeTime iso={event.created_at} />
                    </span>
                  </div>
                  <p className="mt-1">{event.summary}</p>
                </li>
              ))}
            </ol>
          )}
        </CardContent>
      </Card>
    </SessionPage>
  );
}
