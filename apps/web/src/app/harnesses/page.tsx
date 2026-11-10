"use client";

import { useMemo } from "react";
import Link from "next/link";
import { CheckCircle2, Circle, ExternalLink, RefreshCw, XCircle } from "lucide-react";

import { HarnessBadge } from "@/components/harness-badge";
import { useSession } from "@/components/session-provider";
import { StatusBadge } from "@/components/status-badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { ErrorState, LoadingState } from "@/components/ui/states";
import { adapters, daemon, type AdapterDescription } from "@/lib/api";
import { usePoll } from "@/lib/use-poll";

export default function HarnessesPage() {
  const {
    daemonStatus,
    daemonError,
    refreshDaemon,
    sessions,
    demo,
    enterDemo,
  } = useSession();

  const adapterState = usePoll((signal) => adapters.list(signal), {
    intervalMs: 30_000,
    enabled: !demo,
  });
  const healthState = usePoll((signal) => daemon.health(signal), {
    intervalMs: 15_000,
    enabled: !demo && daemonStatus !== null,
  });

  const rows = adapterState.data ?? [];
  const available = rows.filter((row) => row.available);
  const unavailable = rows.filter((row) => !row.available);
  const health = healthState.data;

  const checks = useMemo(
    () => [
      {
        id: "daemon",
        label: "Daemon reachable",
        ok: Boolean(daemonStatus),
        detail: daemonStatus
          ? `version ${daemonStatus.version}, pid ${daemonStatus.pid}`
          : "start it with `burrow daemon start`",
        href: "/system",
      },
      {
        id: "database",
        label: "SQLite state healthy",
        ok: Boolean(health?.database.ok),
        detail: health?.database.ok ? "healthcheck passed" : (health?.database.error ?? "not probed yet"),
        href: "/system",
      },
      {
        id: "harness",
        label: "At least one harness available",
        ok: available.length > 0,
        detail:
          available.length > 0
            ? available.map((row) => row.name).join(", ")
            : "install a harness binary or use mock",
        href: "#adapters",
      },
      {
        id: "governance",
        label: "Governance ledger enabled",
        ok: Boolean(health?.governance.enabled),
        detail: health?.governance.enabled
          ? `max delegation depth ${health.governance.max_delegation_depth}`
          : "disabled in config",
        href: "/governance",
      },
      {
        id: "session",
        label: "A session is open (or demo is running)",
        ok: demo || sessions.length > 0 || Boolean(daemonStatus),
        detail: demo ? "demo fixture" : `${sessions.length} open`,
        href: "/sessions/new",
      },
    ],
    [available, daemonStatus, demo, health, sessions.length],
  );

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="page-title">Harness Hub</h1>
          <p className="max-w-3xl mt-3 max-w-3xl text-base leading-relaxed text-muted-foreground">
            Every adapter this machine can run, its capabilities, and a first-run checklist. The
            daemon reports availability; the dashboard does not guess from PATH.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <Button
            variant="outline"
            size="sm"
            onClick={() => {
              adapterState.refresh();
              healthState.refresh();
              refreshDaemon();
            }}
          >
            <RefreshCw className="size-3.5" />
            Re-probe
          </Button>
        </div>
      </div>

      {demo ? (
        <div className="rounded-lg border border-state-governance/40 bg-state-governance/10 p-3 text-xs text-state-governance">
          Demo mode is read-only: adapter probing is disabled because the demo session does not need
          a live daemon. Exit demo to probe the harnesses installed on this machine.
        </div>
      ) : null}

      {daemonError && !daemonStatus ? (
        <div className="flex flex-wrap items-center gap-3 rounded-lg border border-state-failed/40 bg-state-failed/10 p-3 text-xs text-state-failed">
          <span>
            Daemon offline ({daemonError.code}). Adapter probing needs the daemon;
            <code className="mx-1 font-mono">burrow adapters health</code> works from the CLI too.
          </span>
          <Button variant="outline" size="sm" onClick={refreshDaemon}>
            Retry
          </Button>
          <Button variant="outline" size="sm" onClick={enterDemo}>
            Open demo
          </Button>
        </div>
      ) : null}

      <Card>
        <CardHeader className="pb-2">
          <CardTitle>First-run setup</CardTitle>
        </CardHeader>
        <CardContent className="grid gap-2 pt-0 sm:grid-cols-2 lg:grid-cols-3">
          {checks.map((check) => (
            <Link
              key={check.id}
              href={demo && check.href.startsWith("/") ? `${check.href}?demo=1` : check.href}
              className="flex items-start gap-2 rounded-xl bg-muted/45 p-2.5 text-xs transition-colors hover:bg-accent/60"
            >
              {check.ok ? (
                <CheckCircle2 className="mt-0.5 size-4 shrink-0 text-state-done" />
              ) : check.id === "daemon" || check.id === "database" ? (
                <XCircle className="mt-0.5 size-4 shrink-0 text-state-failed" />
              ) : (
                <Circle className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
              )}
              <span className="min-w-0">
                <span className="block font-medium">{check.label}</span>
                <span className="mt-0.5 block truncate text-xs text-muted-foreground">
                  {check.detail}
                </span>
              </span>
            </Link>
          ))}
        </CardContent>
      </Card>

      {adapterState.loading && !adapterState.data ? (
        <LoadingState label="Probing adapters…" />
      ) : null}
      {adapterState.error && !adapterState.data ? (
        <ErrorState
          title="Could not list adapters"
          error={adapterState.error}
          onRetry={adapterState.refresh}
        />
      ) : null}

      {adapterState.data ? (
        <div id="adapters" className="space-y-5">
          <section className="space-y-2.5">
            <div className="flex items-center justify-between">
              <h2 className="font-display text-xl font-bold tracking-tight">Available on this machine ({available.length})</h2>
              <span className="font-mono text-[11.5px] text-muted-foreground">
                {rows.length} adapters registered
              </span>
            </div>
            {available.length === 0 ? (
              <p className="rounded-lg border border-dashed border-border p-4 text-xs text-muted-foreground">
                No harness binary is installed. The mock adapter is built in and can still run a
                deterministic lane demo.
              </p>
            ) : (
              <div className="grid gap-5 md:grid-cols-2 xl:grid-cols-3">
                {available.map((adapter) => (
                  <AdapterCard key={adapter.name} adapter={adapter} />
                ))}
              </div>
            )}
          </section>

          {unavailable.length > 0 ? (
            <section className="space-y-2.5">
              <h2 className="font-display text-xl font-bold tracking-tight">
                Registered but not runnable here ({unavailable.length})
              </h2>
              <p className="text-xs text-muted-foreground">
                Shown rather than hidden: if you expected one of these, seeing the binary probe fail
                is more useful than its absence from the list.
              </p>
              <div className="grid gap-5 md:grid-cols-2 xl:grid-cols-3">
                {unavailable.map((adapter) => (
                  <AdapterCard key={adapter.name} adapter={adapter} muted />
                ))}
              </div>
            </section>
          ) : null}
        </div>
      ) : null}

      <div className="rounded-lg border border-dashed border-border p-3 text-xs text-muted-foreground">
        Need a custom adapter? Drop a Python file in the configured custom adapter directory and
        restart the daemon. The registry loads it when the trust policy allows it. See{" "}
        <span className="font-mono">docs/adapters/registry.md</span>.
      </div>
    </div>
  );
}

function AdapterCard({
  adapter,
  muted = false,
}: {
  adapter: AdapterDescription;
  muted?: boolean;
}) {
  return (
    <article
      className={`block-tile p-3 ${muted ? "border-border opacity-80" : "border-border"}`}
    >
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <HarnessBadge harness={adapter.name} showLabel={false} size="md" />
            <div className="min-w-0">
              <h3 className="truncate text-sm font-medium">{adapter.name}</h3>
              <p className="truncate text-xs text-muted-foreground">
                {adapter.binary || adapter.executable || "no binary declared"}
              </p>
            </div>
          </div>
        </div>
        <StatusBadge
          tone={adapter.available ? "done" : "idle"}
          label={adapter.available ? "ready" : "unavailable"}
        />
      </div>
      {adapter.description ? (
        <p className="mt-2 line-clamp-2 text-xs text-muted-foreground">{adapter.description}</p>
      ) : null}
      <div className="mt-2 flex flex-wrap gap-1">
        {adapter.builtin ? (
          <span className="rounded border border-border bg-secondary px-1.5 py-0.5 font-mono text-[11.5px] text-muted-foreground">
            builtin
          </span>
        ) : (
          <span className="rounded border border-governance/40 bg-governance/10 px-1.5 py-0.5 font-mono text-[11.5px] text-governance">
            custom
          </span>
        )}
        {adapter.supports.slice(0, 5).map((support) => (
          <span
            key={support}
            className="rounded border border-border bg-secondary px-1.5 py-0.5 font-mono text-[11.5px] text-muted-foreground"
          >
            {support}
          </span>
        ))}
        {adapter.supports.length > 5 ? (
          <span className="px-1 text-[11.5px] text-muted-foreground">
            +{adapter.supports.length - 5}
          </span>
        ) : null}
      </div>
      {adapter.extra_skills && adapter.extra_skills.length > 0 ? (
        <p className="mt-2 truncate font-mono text-[11.5px] text-muted-foreground">
          skills: {adapter.extra_skills.join(", ")}
        </p>
      ) : null}
      {adapter.docs ? (
        <a
          href={adapter.docs}
          target="_blank"
          rel="noreferrer"
          className="mt-2 inline-flex items-center gap-1 text-xs text-state-working hover:underline"
        >
          docs <ExternalLink className="size-3" />
        </a>
      ) : null}
    </article>
  );
}
