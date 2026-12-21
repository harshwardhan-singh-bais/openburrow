"use client";

import Link from "next/link";
import { useParams } from "next/navigation";
import { useCallback, useMemo } from "react";

import { ReelPlayer } from "@/components/reel/reel-player";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { DetailRow, EmptyState, ErrorState, LoadingState } from "@/components/ui/states";
import { reels, type ReelPayload } from "@/lib/api";
import { formatBytes, formatDuration } from "@/lib/format";
import { parseBundle } from "@/lib/reel";
import { usePoll } from "@/lib/use-poll";

/**
 * One reel, replayed.
 *
 * The bundle is parsed with `parseBundle` rather than cast to the type, because
 * a reel is a file on disk that may have been written by an older exporter or
 * hand-edited. `parseBundle` fills in every field defensively and returns an
 * empty structure rather than throwing, so a malformed reel renders as a mostly
 * empty page with a visible warning instead of a white screen.
 *
 * The manifest is shown alongside because it is the reel's provenance: which
 * exporter version wrote it, whether it was signed, whether it was redacted
 * before signing. A reel you cannot attribute is a transcript you cannot cite.
 */

export default function ReelPage() {
  const params = useParams<{ id: string }>();
  const reelId = typeof params?.id === "string" ? params.id : "";

  const fetcher = useCallback(
    async (signal: AbortSignal): Promise<ReelPayload | null> => reels.bundle(reelId, signal),
    [reelId],
  );

  // A reel is immutable once written, so this polls once and stops being
  // interesting. `usePoll` still runs, but at a slow interval — the only thing
  // that can change is someone re-exporting over it.
  const state = usePoll(fetcher, { intervalMs: 30_000, enabled: Boolean(reelId) });

  const bundle = useMemo(
    () => (state.data ? parseBundle(state.data.bundle) : null),
    [state.data],
  );

  if (!reelId) {
    return <ErrorState error={{ code: "openburrow.web.missing_reel", message: "no reel id in the URL" } as never} />;
  }

  if (state.loading && !state.data) {
    return <LoadingState label={`Loading reel ${reelId}…`} />;
  }

  if (state.error && !state.data) {
    return (
      <div className="space-y-8">
        <Link href="/reels" className="text-xs text-muted-foreground hover:text-foreground">
          ← Reels
        </Link>
        <ErrorState error={state.error} onRetry={state.refresh} title="Could not load this reel" />
      </div>
    );
  }

  // A 404 is returned as `null` by `reels.bundle`, not thrown — "no reel here"
  // is a normal state with a useful next step, not a failure.
  if (!state.data || !bundle) {
    return (
      <div className="space-y-8">
        <Link href="/reels" className="text-xs text-muted-foreground hover:text-foreground">
          ← Reels
        </Link>
        <EmptyState
          title="No reel here"
          description={`There is nothing at ${reelId}. The reel may have been moved or deleted, or this may be a different repo.`}
          action={
            <div className="rounded-xl bg-muted/45 px-3 py-2 text-left">
              <code className="block font-mono text-xs">burrow reel export --session &lt;id&gt;</code>
            </div>
          }
        />
      </div>
    );
  }

  const payload = state.data;
  const manifest = payload.manifest;

  return (
    <div className="space-y-6">
      <div>
        <Link href="/reels" className="text-xs text-muted-foreground hover:text-foreground">
          ← Reels
        </Link>
        <div className="mt-2 flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0">
            <h1 className="page-title">
              {bundle.session.name || payload.id}
            </h1>
            <p className="flex flex-wrap items-center gap-x-3 mt-3 max-w-3xl text-base leading-relaxed text-muted-foreground">
              <span className="font-mono">{payload.id}</span>
              {bundle.session.id ? (
                <span className="font-mono">session {bundle.session.id}</span>
              ) : null}
              <span>{formatDuration(bundle.session.duration_s)}</span>
              <span>
                {bundle.lanes.length} lanes · {bundle.timeline.length} entries
              </span>
            </p>
          </div>
          {payload.has_static_viewer ? (
            <Button variant="outline" size="sm" asChild>
              <a
                href={`/api/reels/${encodeURIComponent(payload.id)}/file?file=index.html`}
                target="_blank"
                rel="noreferrer"
              >
                Open exported viewer ↗
              </a>
            </Button>
          ) : null}
        </div>
      </div>

      <ReelPlayer
        bundle={bundle}
        staticViewerUrl={
          payload.has_static_viewer
            ? `/api/reels/${encodeURIComponent(payload.id)}/file?file=index.html`
            : null
        }
      />

      <div className="grid gap-6 lg:grid-cols-2">
        <Card>
          <CardHeader className="pb-2">
            <CardTitle>Provenance</CardTitle>
          </CardHeader>
          <CardContent className="pt-0">
            {manifest ? (
              <dl>
                <DetailRow label="Exporter" value={manifest.exporter} mono />
                <DetailRow label="Viewer version" value={manifest.viewer_version} mono />
                <DetailRow label="Public" value={manifest.public ? "yes" : "no"} />
                <DetailRow
                  label="Signed"
                  value={
                    // `signed` is added by the exporter after redaction. Reading
                    // the field defensively because an older manifest may not
                    // have it at all.
                    (manifest as { signed?: boolean }).signed ? "yes" : "no"
                  }
                />
                {manifest.allowed_orgs && manifest.allowed_orgs.length > 0 ? (
                  <DetailRow label="Allowed orgs" value={manifest.allowed_orgs.join(", ")} mono />
                ) : null}
                <DetailRow
                  label="Negotiations"
                  value={manifest.negotiation_count}
                  mono
                />
                <DetailRow
                  label="Governance events"
                  value={manifest.governance_event_count}
                  mono
                />
                {typeof manifest.total_cost_usd === "number" ? (
                  <DetailRow label="Cost" value={`$${manifest.total_cost_usd.toFixed(4)}`} mono />
                ) : null}
              </dl>
            ) : (
              <p className="text-xs text-muted-foreground">
                This reel has no <span className="font-mono">manifest.json</span>. It was either
                written by an older exporter or produced by hand — the replay below still works, but
                there is no provenance to cite.
              </p>
            )}
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="pb-2">
            <CardTitle>Contents</CardTitle>
          </CardHeader>
          <CardContent className="pt-0">
            {payload.files.length === 0 ? (
              <p className="text-xs text-muted-foreground">
                This reel is a single <span className="font-mono">reel.json</span> rather than a
                directory, so there is no file inventory.
              </p>
            ) : (
              <ul>
                {payload.files.map((file) => (
                  <li key={file.name} className="flex items-center justify-between gap-3 py-1.5 text-xs">
                    <span className="font-mono break-all">{file.name}</span>
                    <span className="shrink-0 text-muted-foreground tabular-nums">
                      {formatBytes(file.bytes)}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </CardContent>
        </Card>
      </div>

      {payload.readme ? (
        <Card>
          <CardHeader className="pb-2">
            <CardTitle>Exporter notes</CardTitle>
          </CardHeader>
          <CardContent className="pt-0">
            <pre className="scrollbar-slim transcript max-h-64 overflow-auto text-xs">
              {payload.readme}
            </pre>
          </CardContent>
        </Card>
      ) : null}
    </div>
  );
}
