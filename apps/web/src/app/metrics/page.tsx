"use client";

import { useMemo } from "react";
import { BarChart3, RefreshCw } from "lucide-react";

import { SessionPage } from "@/components/session-page";
import { useSession } from "@/components/session-provider";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { EmptyState, LoadingState } from "@/components/ui/states";
import { sessions as sessionsApi } from "@/lib/api";
import { eventTone } from "@/lib/format";
import { usePoll } from "@/lib/use-poll";

function Bar({ label, value, max }: { label: string; value: number; max: number }) {
  const pct = max > 0 ? Math.round((value / max) * 100) : 0;
  return (
    <div className="space-y-1">
      <div className="flex items-center justify-between text-xs">
        <span className="font-mono">{label}</span>
        <span className="tabular-nums text-muted-foreground">{value}</span>
      </div>
      <div className="h-2 overflow-hidden rounded-lg bg-secondary">
        <div className="h-full rounded-lg bg-state-working" style={{ width: `${pct}%` }} />
      </div>
    </div>
  );
}

export default function MetricsPage() {
  const { activeSessionId, demo, snapshot, refreshSnapshot } = useSession();
  const live = !demo && Boolean(activeSessionId);
  const reportState = usePoll((signal) => sessionsApi.report(activeSessionId, signal), {
    intervalMs: 4000,
    enabled: live,
  });
  const governanceState = usePoll((signal) => sessionsApi.governance(activeSessionId, signal), {
    intervalMs: 4000,
    enabled: live,
  });

  const eventFamilies = useMemo(() => {
    const counts = new Map<string, number>();
    for (const event of snapshot.events) {
      const family = event.event_type.split(".")[0] ?? event.event_type;
      counts.set(family, (counts.get(family) ?? 0) + 1);
    }
    return [...counts.entries()].sort((a, b) => b[1] - a[1]);
  }, [snapshot.events]);
  const maxFamily = eventFamilies[0]?.[1] ?? 0;
  const metrics = reportState.data?.metrics ?? {};
  const scorecard = governanceState.data?.scorecard ?? {};

  return (
    <SessionPage
      title="Metrics"
      description="Session analytics derived from the report rollup, the bus log, and the governance scorecard. Counts are exact; rates with no denominator stay null."
      actions={
        <Button
          variant="outline"
          size="sm"
          onClick={() => {
            reportState.refresh();
            governanceState.refresh();
            refreshSnapshot();
          }}
        >
          <RefreshCw className="size-3.5" /> Refresh
        </Button>
      }
    >
      {demo ? (
        <div className="rounded-lg border border-state-governance/40 bg-state-governance/10 px-3 py-2 text-xs text-state-governance">
          Demo fixture is read-only. Event family counts are computed from fixture events.
        </div>
      ) : null}

      {live && reportState.loading && !reportState.data ? (
        <LoadingState label="Loading metrics…" />
      ) : null}

      <div className="grid gap-6 lg:grid-cols-2">
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <BarChart3 className="size-4" /> Report rollup
            </CardTitle>
            <CardDescription>Null values are shown as “unknown”, never as zero.</CardDescription>
          </CardHeader>
          <CardContent>
            {Object.keys(metrics).length === 0 ? (
              <EmptyState title="No report yet" description="A report appears once the session has events." />
            ) : (
              <dl className="grid grid-cols-2 gap-2 sm:grid-cols-3">
                {Object.entries(metrics).map(([key, value]) => (
                  <div key={key} className="rounded-lg border border-border p-2">
                    <dt className="text-xs font-medium text-muted-foreground">{key}</dt>
                    <dd className="mt-0.5 font-mono text-sm tabular-nums">
                      {value === null || value === undefined
                        ? "unknown"
                        : typeof value === "number"
                          ? value.toLocaleString()
                          : String(value)}
                    </dd>
                  </div>
                ))}
              </dl>
            )}
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>Event families</CardTitle>
            <CardDescription>Bus events in this session grouped by event_type prefix.</CardDescription>
          </CardHeader>
          <CardContent>
            {eventFamilies.length === 0 ? (
              <p className="text-xs text-muted-foreground">No events yet.</p>
            ) : (
              <div className="max-h-80 space-y-2 overflow-auto pr-1">
                {eventFamilies.map(([family, count]) => (
                  <Bar key={family} label={family} value={count} max={maxFamily} />
                ))}
              </div>
            )}
          </CardContent>
        </Card>
      </div>

      <div className="grid gap-6 lg:grid-cols-2">
        <Card>
          <CardHeader>
            <CardTitle>Recent event tone samples</CardTitle>
            <CardDescription>Shows the state colour mapping used across the dashboard.</CardDescription>
          </CardHeader>
          <CardContent>
            <div className="flex flex-wrap gap-1.5">
              {snapshot.events.slice(-18).map((event) => (
                <span
                  key={event.seq}
                  className={`rounded border px-1.5 py-0.5 font-mono text-[11.5px] ${eventTone(event.event_type)}`}
                >
                  {event.event_type}
                </span>
              ))}
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>Governance scorecard</CardTitle>
            <CardDescription>Counts and risk flags from governance.scorecard.</CardDescription>
          </CardHeader>
          <CardContent>
            <pre className="max-h-72 overflow-auto rounded bg-secondary p-3 font-mono text-xs">
              {JSON.stringify(scorecard, null, 2)}
            </pre>
          </CardContent>
        </Card>
      </div>
    </SessionPage>
  );
}
