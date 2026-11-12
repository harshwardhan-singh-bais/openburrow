"use client";

import Link from "next/link";
import { RelativeTime } from "@/components/relative-time";
import { useState } from "react";
import { Eye, RefreshCw, Share2, ShieldOff } from "lucide-react";

import { SessionPage } from "@/components/session-page";
import { useSession } from "@/components/session-provider";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { EmptyState, ErrorState, LoadingState } from "@/components/ui/states";
import { ApiError, reelCatalog, reels as reelsApi, system as systemApi } from "@/lib/api";
import { formatBytes, formatDuration } from "@/lib/format";
import { usePoll } from "@/lib/use-poll";

const SECRET_PATTERN = /(sk-[A-Za-z0-9_-]{12,}|ghp_[A-Za-z0-9]{20,}|AKIA[0-9A-Z]{16}|-----BEGIN [A-Z ]+PRIVATE KEY-----)/g;

function findMatches(value: unknown, path = ""): string[] {
  if (typeof value === "string") {
    const matches = value.match(SECRET_PATTERN) ?? [];
    return matches.map((match) => `${path || "value"}: ${match.slice(0, 6)}…`);
  }
  if (Array.isArray(value)) {
    return value.flatMap((item, index) => findMatches(item, `${path}[${index}]`));
  }
  if (value && typeof value === "object") {
    return Object.entries(value as Record<string, unknown>).flatMap(([key, item]) =>
      findMatches(item, path ? `${path}.${key}` : key),
    );
  }
  return [];
}

export default function SharesPage() {
  const { demo } = useSession();
  const catalogState = usePoll((signal) => reelCatalog.list(signal), {
    intervalMs: 15_000,
    enabled: !demo,
  });
  const reels = catalogState.data?.reels ?? [];
  const [selectedId, setSelectedId] = useState("");
  const activeId = selectedId || reels[0]?.id || "";
  const bundleState = usePoll(
    (signal) => (activeId ? reelsApi.bundle(activeId, signal) : Promise.resolve(null)),
    { intervalMs: 30_000, enabled: !demo && Boolean(activeId) },
  );
  const bundle = bundleState.data ?? null;
  const manifest = bundle?.manifest ?? null;
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState<ApiError | null>(null);

  const matches = bundle ? findMatches(bundle.bundle) : [];

  const revoke = async (reelId: string) => {
    setBusy(true);
    setError(null);
    setMessage("");
    try {
      const result = await systemApi.revokeShare(reelId);
      setMessage(
        result.revoked
          ? `Share secret removed for ${reelId}; existing signed links can no longer be verified.`
          : `Nothing to revoke: ${result.reason ?? "no active share secret"}`,
      );
      bundleState.refresh();
      catalogState.refresh();
    } catch (cause) {
      setError(
        cause instanceof ApiError
          ? cause
          : new ApiError({ code: "openburrow.web.action_failed", message: String(cause) }, 0),
      );
    } finally {
      setBusy(false);
    }
  };

  return (
    <SessionPage
      title="Share Manager"
      description="Exported reels, their signed-share state, and a redaction preview that scans the bundle for credential-shaped strings before a link is shared."
      actions={
        <Button
          variant="outline"
          size="sm"
          onClick={() => {
            catalogState.refresh();
            bundleState.refresh();
          }}
        >
          <RefreshCw className="size-3.5" /> Refresh
        </Button>
      }
    >
      {demo ? (
        <div className="rounded-lg border border-state-governance/40 bg-state-governance/10 px-3 py-2 text-xs text-state-governance">
          Demo fixture is read-only. Share management needs a live daemon and exported reels.
        </div>
      ) : null}
      {message ? (
        <div className="rounded-lg border border-state-done/40 bg-state-done/10 px-3 py-2 text-xs text-state-done">
          {message}
        </div>
      ) : null}
      {error ? (
        <div className="rounded-lg border border-state-failed/40 bg-state-failed/10 px-3 py-2 text-xs text-state-failed">
          {error.code}: {error.message}
        </div>
      ) : null}

      {catalogState.loading && !catalogState.data ? (
        <LoadingState label="Reading reels…" />
      ) : catalogState.error && !catalogState.data ? (
        <ErrorState error={catalogState.error} onRetry={catalogState.refresh} title="Could not list reels" />
      ) : reels.length === 0 ? (
        <EmptyState
          title="No exported reels"
          description="Export a session with burrow reel export --session <id> before sharing it."
        />
      ) : (
        <div className="grid gap-6 lg:grid-cols-[minmax(0,24rem)_minmax(0,1fr)]">
          <Card>
            <CardHeader>
              <CardTitle className="flex items-center gap-2">
                <Share2 className="size-4" /> Exports ({reels.length})
              </CardTitle>
            </CardHeader>
            <CardContent className="space-y-2">
              {reels.map((reel) => (
                <button
                  key={reel.id}
                  type="button"
                  onClick={() => setSelectedId(reel.id)}
                  className={`w-full rounded-lg border p-2 text-left text-xs transition-colors ${
                    activeId === reel.id ? "border-ring bg-accent/20" : "border-border hover:bg-accent/10"
                  }`}
                >
                  <p className="font-medium">{reel.session_name ?? reel.session_id ?? reel.id}</p>
                  <p className="mt-0.5 font-mono text-[11.5px] text-muted-foreground">{reel.id}</p>
                  <p className="mt-1 text-xs text-muted-foreground">
                    {reel.lane_count ?? "?"} lanes · {reel.event_count ?? "?"} events ·{" "}
                    {typeof reel.duration_s === "number" ? formatDuration(reel.duration_s) : "?"} ·{" "}
                    {formatBytes(reel.bytes)}
                    {reel.exported_at ? <> · <RelativeTime iso={reel.exported_at} /></> : null}
                  </p>
                </button>
              ))}
            </CardContent>
          </Card>

          <div className="space-y-8">
            {bundleState.loading && !bundle ? (
              <LoadingState label="Loading selected reel…" />
            ) : !bundle ? (
              <EmptyState title="Select a reel" description="Pick an export to inspect its manifest and redaction preview." />
            ) : (
              <>
                <Card>
                  <CardHeader>
                    <CardTitle className="flex flex-wrap items-center gap-2">
                      {bundle.id}
                      <span className="rounded bg-secondary px-1.5 py-0.5 font-mono text-[11.5px]">
                        {bundle.has_static_viewer ? "static viewer" : "bundle only"}
                      </span>
                    </CardTitle>
                    <CardDescription>
                      {manifest
                        ? `${manifest.session_name} · ${manifest.event_count} events · ${manifest.lane_count} lanes`
                        : "No manifest.json beside the bundle."}
                    </CardDescription>
                  </CardHeader>
                  <CardContent className="space-y-3 text-xs">
                    <div className="grid gap-2 sm:grid-cols-2">
                      <div className="rounded-lg border border-border p-2">
                        <p className="text-xs font-medium text-muted-foreground">Share state</p>
                        <p className="mt-1">
                          {manifest
                            ? manifest.signed
                              ? <>signed{manifest.expires_at ? <> · expires <RelativeTime iso={manifest.expires_at} /></> : null}</>
                              : "unsigned"
                            : "unknown"}
                        </p>
                      </div>
                      <div className="rounded-lg border border-border p-2">
                        <p className="text-xs font-medium text-muted-foreground">Visibility</p>
                        <p className="mt-1">
                          {manifest ? (manifest.public ? "public" : "private") : "unknown"}
                          {manifest?.allowed_orgs && manifest.allowed_orgs.length > 0
                            ? ` · orgs ${manifest.allowed_orgs.join(", ")}`
                            : ""}
                        </p>
                      </div>
                    </div>
                    <div className="flex flex-wrap gap-2">
                      <Button asChild size="sm" variant="outline">
                        <Link href={`/reels/${encodeURIComponent(bundle.id)}`}>Open replay</Link>
                      </Button>
                      {bundle.has_static_viewer ? (
                        <Button asChild size="sm" variant="outline">
                          <a href={reelsApi.fileUrl(bundle.id, "index.html")} target="_blank" rel="noreferrer">
                            <Eye className="size-3.5" /> Static viewer
                          </a>
                        </Button>
                      ) : null}
                      <Button
                        size="sm"
                        variant="outline"
                        disabled={busy}
                        onClick={() => void revoke(bundle.id)}
                      >
                        <ShieldOff className="size-3.5" /> Revoke share secret
                      </Button>
                    </div>
                  </CardContent>
                </Card>

                <Card>
                  <CardHeader>
                    <CardTitle>Redaction preview</CardTitle>
                    <CardDescription>
                      Credential-shaped strings found in the bundle: {matches.length}. Review before sharing; the bundle itself is unchanged.
                    </CardDescription>
                  </CardHeader>
                  <CardContent>
                    {matches.length === 0 ? (
                      <p className="text-xs text-state-done">
                        No obvious secrets matched the scan patterns.
                      </p>
                    ) : (
                      <ul className="space-y-1 text-xs">
                        {matches.slice(0, 20).map((match, index) => (
                          <li key={index} className="rounded bg-state-blocked/10 px-2 py-1 font-mono text-state-blocked">
                            {match}
                          </li>
                        ))}
                      </ul>
                    )}
                  </CardContent>
                </Card>
              </>
            )}
          </div>
        </div>
      )}
    </SessionPage>
  );
}
