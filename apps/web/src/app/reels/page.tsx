"use client";

import Link from "next/link";
import { RelativeTime } from "@/components/relative-time";

import { Button } from "@/components/ui/button";
import { EmptyState, ErrorState, LoadingState } from "@/components/ui/states";
import { formatBytes, formatDuration } from "@/lib/format";
import { request } from "@/lib/api";
import { usePoll } from "@/lib/use-poll";

/**
 * The reel index.
 *
 * A reel is the durable artefact of a session: a faithful terminal recording per
 * lane, plus a timeline that says what caused what. It is what you hand to
 * someone who was not there.
 *
 * This list reads the reels directory rather than asking the daemon, because a
 * reel is finished output — the daemon wrote it and moved on. The directory is
 * the index.
 */

interface ReelSummary {
  id: string;
  session_id: string | null;
  session_name: string | null;
  duration_s: number | null;
  lane_count: number | null;
  event_count: number | null;
  governance_event_count: number | null;
  exported_at: string | null;
  has_static_viewer: boolean;
  files: number;
  bytes: number;
}

export default function ReelsPage() {
  const state = usePoll(
    (signal) =>
      request<{ reels: ReelSummary[]; directory: string }>("/api/reels", { signal }),
    { intervalMs: 15_000 },
  );

  const reels = state.data?.reels ?? [];

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="page-title">Reels</h1>
          <p className="mt-3 max-w-3xl text-base leading-relaxed text-muted-foreground">
            Replay a session: what each lane printed, and why each thing happened.
          </p>
        </div>
        <Button variant="outline" size="sm" onClick={state.refresh}>
          Refresh
        </Button>
      </div>

      {state.loading && !state.data ? (
        <LoadingState label="Reading the reels directory…" />
      ) : state.error && !state.data ? (
        <ErrorState error={state.error} onRetry={state.refresh} title="Could not list reels" />
      ) : reels.length === 0 ? (
        <EmptyState
          title="No reels yet"
          description="A reel is written when a session is exported. Nothing has been exported in this repo."
          action={
            <div className="rounded-xl bg-muted/45 px-3 py-2 text-left">
              <code className="block font-mono text-xs">burrow reel export --session &lt;id&gt;</code>
            </div>
          }
        />
      ) : (
        <div className="overflow-hidden block-tile">
          {reels.map((reel) => (
            <Link
              key={reel.id}
              href={`/reels/${encodeURIComponent(reel.id)}`}
              className="flex items-center gap-3 rounded-xl px-3 py-3 transition-colors hover:bg-secondary/50"
            >
              <div className="min-w-0 flex-1">
                <p className="truncate text-sm font-medium">
                  {reel.session_name ?? reel.session_id ?? reel.id}
                </p>
                <p className="mt-0.5 flex flex-wrap items-center gap-x-2 text-xs text-muted-foreground">
                  <span className="font-mono">{reel.id}</span>
                  {reel.has_static_viewer ? (
                    <>
                      <span aria-hidden="true">·</span>
                      <span>self-contained viewer</span>
                    </>
                  ) : null}
                </p>
              </div>

              <div className="hidden shrink-0 items-center gap-4 text-xs text-muted-foreground sm:flex">
                {typeof reel.lane_count === "number" ? (
                  <span className="tabular-nums">
                    {reel.lane_count} {reel.lane_count === 1 ? "lane" : "lanes"}
                  </span>
                ) : null}
                {typeof reel.event_count === "number" ? (
                  <span className="tabular-nums">{reel.event_count} events</span>
                ) : null}
                {reel.governance_event_count ? (
                  // Surfaced in the list because a reel with refusals in it is a
                  // more interesting reel, and the count is the fastest way to
                  // spot one worth opening.
                  <span className="text-governance tabular-nums">
                    {reel.governance_event_count} governance
                  </span>
                ) : null}
                {typeof reel.duration_s === "number" ? (
                  <span className="tabular-nums">{formatDuration(reel.duration_s)}</span>
                ) : null}
                <span className="w-16 text-right tabular-nums">{formatBytes(reel.bytes)}</span>
                <span className="w-20 text-right">
                  {reel.exported_at ? <RelativeTime iso={reel.exported_at} /> : "—"}
                </span>
              </div>
            </Link>
          ))}
        </div>
      )}

      {state.data?.directory ? (
        <p className="text-xs text-muted-foreground">
          Reading from <span className="font-mono break-all">{state.data.directory}</span>
        </p>
      ) : null}
    </div>
  );
}
