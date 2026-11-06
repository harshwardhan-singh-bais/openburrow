"use client";

import { useState } from "react";
import { OctagonAlert, Siren } from "lucide-react";

import { useSession } from "@/components/session-provider";
import { Button } from "@/components/ui/button";
import { ApiError, daemon as daemonApi, sessions as sessionsApi } from "@/lib/api";

/**
 * Panic control: stop every running lane in the active session.
 *
 * It is deliberately a two-step confirmation because stopping lanes interrupts
 * live work, while the worktree, branch and bus log remain intact. The result
 * reports partial failure explicitly instead of claiming "stopped" when one
 * lane refused.
 */
export function PanicControls() {
  const { activeSessionId, snapshot, demo, daemonStatus, refreshDaemon, refreshSnapshot, sessionHref } = useSession();
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState("panic stop requested from dashboard");
  const [pauseAdmission, setPauseAdmission] = useState(true);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const lanes = snapshot.lanes;
  const disabled = demo || !activeSessionId || lanes.length === 0;
  const reportedCost = lanes.reduce(
    (sum, lane) => sum + (typeof lane.cost_usd === "number" ? lane.cost_usd : 0),
    0,
  );
  const anyUsage = lanes.some(
    (lane) =>
      (typeof lane.cost_usd === "number" && lane.cost_usd > 0) ||
      (typeof lane.tokens_in === "number" && lane.tokens_in > 0) ||
      (typeof lane.tokens_out === "number" && lane.tokens_out > 0),
  );

  const run = async () => {
    if (!activeSessionId) return;
    setBusy(true);
    setError(null);
    setResult(null);
    try {
      const notes: string[] = [];
      if (pauseAdmission) {
        const paused = await daemonApi.pauseAdmission(true, reason.trim() || "panic pause");
        notes.push(paused.paused ? "Lane admission paused." : "Admission pause was not applied.");
      }
      const response = await sessionsApi.stopAll(activeSessionId, reason.trim() || undefined);
      setResult(
        `Stopped ${response.stopped.length} of ${response.total} lane(s).` +
          (response.failed.length
            ? ` Failed: ${response.failed.map((item) => `${item.lane_id} (${item.message})`).join("; ")}`
            : "") +
          (notes.length ? ` ${notes.join(" ")}` : ""),
      );
      refreshSnapshot();
      refreshDaemon();
    } catch (cause) {
      setError(cause instanceof ApiError ? cause.label : "The stop request failed.");
    } finally {
      setBusy(false);
    }
  };

  const resumeAdmission = async () => {
    setBusy(true);
    setError(null);
    try {
      await daemonApi.pauseAdmission(false, "resumed from panic dialog");
      setResult("Lane admission resumed.");
      refreshDaemon();
    } catch (cause) {
      setError(cause instanceof ApiError ? cause.label : "Could not resume admission.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <Button
        variant="outline"
        size="sm"
        disabled={disabled}
        title={
          demo
            ? "Demo mode is read-only"
            : lanes.length === 0
              ? "No running lanes in this session"
              : "Stop all running lanes"
        }
        className="gap-1.5 rounded-full border-state-failed/40 text-state-failed hover:bg-state-failed/10"
        onClick={() => {
          setResult(null);
          setError(null);
          setOpen(true);
        }}
        data-testid="panic-button"
      >
        <Siren className="size-3.5" />
        <span className="hidden sm:inline">Panic</span>
      </Button>

      {open ? (
        <div className="fixed inset-0 z-50 flex items-center justify-center px-4">
          <button
            type="button"
            aria-label="Cancel panic stop"
            className="absolute inset-0 bg-black/55"
            onClick={() => setOpen(false)}
          />
          <div
            role="alertdialog"
            aria-modal="true"
            aria-labelledby="panic-title"
            className="relative w-full max-w-md rounded-lg border border-state-failed/40 bg-card p-5 shadow-2xl"
          >
            <div className="flex items-start gap-3">
              <OctagonAlert className="mt-0.5 size-5 shrink-0 text-state-failed" />
              <div>
                <h2 id="panic-title" className="text-sm font-semibold">
                  Stop all lanes?
                </h2>
                <p className="mt-1 text-xs text-muted-foreground">
                  This interrupts {lanes.length} running lane{lanes.length === 1 ? "" : "s"} in{" "}
                  {snapshot.session?.name ?? "this session"}. Worktrees, branches and the append-only
                  bus log are kept.
                </p>
                <p className="mt-1 font-mono text-xs text-muted-foreground">
                  reported spend: {anyUsage ? `$${reportedCost.toFixed(4)}` : "not reported"}
                  {daemonStatus?.admission_paused ? " · admission already paused" : ""}
                </p>
              </div>
            </div>

            {lanes.length > 0 ? (
              <ul className="mt-3 max-h-28 space-y-1 overflow-y-auto rounded-xl bg-muted/45 p-2 font-mono text-xs">
                {lanes.map((lane) => (
                  <li key={lane.id} className="flex items-center justify-between gap-2">
                    <span className="truncate">{lane.name}</span>
                    <span className="text-muted-foreground">{lane.harness}</span>
                  </li>
                ))}
              </ul>
            ) : null}

            <label className="mt-3 block text-xs">
              <span className="text-muted-foreground">Reason recorded on the bus</span>
              <input
                value={reason}
                onChange={(event) => setReason(event.target.value)}
                className="mt-1 h-8 w-full rounded-lg border border-input bg-background px-2 text-xs outline-none focus:ring-2 focus:ring-ring"
              />
            </label>

            <label className="mt-3 flex items-center gap-2 text-xs text-muted-foreground">
              <input
                type="checkbox"
                checked={pauseAdmission}
                onChange={(event) => setPauseAdmission(event.target.checked)}
              />
              Also pause new lane admission until resumed
            </label>

            {daemonStatus?.admission_paused ? (
              <Button
                variant="outline"
                size="sm"
                className="mt-2"
                disabled={busy}
                onClick={() => void resumeAdmission()}
              >
                Resume lane admission
              </Button>
            ) : null}

            {result ? (
              <p role="status" className="mt-3 rounded-xl bg-muted/45 p-2 text-xs">
                {result}
              </p>
            ) : null}
            {error ? (
              <p role="alert" className="mt-3 rounded-lg border border-state-failed/40 bg-state-failed/10 p-2 text-xs text-state-failed">
                {error}
              </p>
            ) : null}

            <div className="mt-4 flex flex-wrap items-center justify-end gap-2">
              <Button variant="ghost" size="sm" onClick={() => setOpen(false)}>
                {result ? "Close" : "Cancel"}
              </Button>
              <a
                href={sessionHref("/recovery")}
                className="mr-auto text-xs text-muted-foreground hover:text-foreground hover:underline"
              >
                Open Recovery
              </a>
              <Button variant="destructive" size="sm" disabled={busy} onClick={() => void run()}>
                {busy ? "Stopping…" : "Stop all lanes"}
              </Button>
            </div>
          </div>
        </div>
      ) : null}
    </>
  );
}
