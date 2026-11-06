"use client";

import { useSession } from "@/components/session-provider";
import { versionMismatch, WEB_API_VERSION } from "@/lib/version";
import { cn } from "@/lib/utils";

/**
 * Connection and contract banners.
 *
 * Shows only conditions the operator can act on: daemon unreachable, bridge
 * version mismatch, relay offline with queued events, and a degraded session
 * feed (polling fallback when the SSE stream drops). Demo mode never renders
 * this strip — there is no daemon to reconnect to.
 */
export function ConnectionBanner() {
  const { demo, daemonStatus, daemonError, snapshot, activeSessionId, refreshDaemon } =
    useSession();
  if (demo) return null;

  const relay = daemonStatus?.relay;
  const relayOffline = Boolean(relay?.enabled) && relay?.connected === false;
  const queued = Number(relay?.queued ?? 0);
  const dropped = Number(relay?.dropped_offline ?? 0);
  const mismatch = versionMismatch(daemonStatus?.api_version, WEB_API_VERSION);
  const daemonDown = !daemonStatus && Boolean(daemonError);
  const feedDown =
    Boolean(activeSessionId) &&
    !snapshot.demo &&
    !snapshot.loading &&
    snapshot.streamTransport === "poll" &&
    Boolean(snapshot.error);

  if (!daemonDown && !mismatch && !relayOffline && !feedDown) return null;

  return (
    <div
      role="status"
      aria-live="polite"
      className="border-b border-border bg-muted/40"
    >
      <div className="mx-auto flex w-full max-w-[1600px] flex-wrap items-center gap-2 px-4 py-1.5 text-xs sm:px-6">
        {daemonDown ? (
          <span className="rounded-lg border border-state-failed/50 bg-state-failed/10 px-2 py-0.5 text-state-failed">
            Daemon unreachable — retrying. Start it with <code className="font-mono">burrow daemon start</code>.
          </span>
        ) : null}
        {mismatch ? (
          <span
            className={cn(
              "rounded-lg border px-2 py-0.5",
              "border-state-blocked/50 bg-state-blocked/10 text-state-blocked",
            )}
          >
            API version mismatch: daemon reports{" "}
            <code className="font-mono">v{daemonStatus?.api_version}</code>, web bridge expects{" "}
            <code className="font-mono">v{WEB_API_VERSION}</code>. Reload or update the matching build.
          </span>
        ) : null}
        {relayOffline ? (
          <span className="rounded-lg border border-state-blocked/50 bg-state-blocked/10 px-2 py-0.5 text-state-blocked">
            Relay offline
            {queued > 0 ? ` · ${queued} queued` : ""}
            {dropped > 0 ? ` · ${dropped} dropped` : ""}
          </span>
        ) : null}
        {feedDown ? (
          <span className="rounded-lg border border-state-blocked/50 bg-state-blocked/10 px-2 py-0.5 text-state-blocked">
            Live stream disconnected — polling fallback active.
          </span>
        ) : null}
        <button
          type="button"
          onClick={refreshDaemon}
          className="ml-auto text-xs text-muted-foreground underline-offset-2 hover:text-foreground hover:underline"
        >
          retry now
        </button>
      </div>
    </div>
  );
}
