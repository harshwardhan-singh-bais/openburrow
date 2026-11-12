"use client";

import { useMemo } from "react";
import { Gauge, RefreshCw } from "lucide-react";

import { HarnessBadge } from "@/components/harness-badge";
import { SessionPage } from "@/components/session-page";
import { useSession } from "@/components/session-provider";
import { StatusBadge } from "@/components/status-badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { EmptyState, LoadingState } from "@/components/ui/states";
import { sessions as sessionsApi } from "@/lib/api";
import { LANE_TONES, formatDuration } from "@/lib/format";
import { usePoll } from "@/lib/use-poll";

interface LaneUsage {
  cost_usd?: number;
  tokens_in?: number;
  tokens_out?: number;
  restarts?: number;
  max_runtime_s?: number;
  messages_sent?: number;
  messages_received?: number;
}

function money(value: number | undefined): string {
  if (typeof value !== "number") return "unknown";
  return `$${value.toFixed(4)}`;
}

export default function UsagePage() {
  const { activeSessionId, demo, snapshot, refreshSnapshot } = useSession();
  const live = !demo && Boolean(activeSessionId);
  const reportState = usePoll((signal) => sessionsApi.report(activeSessionId, signal), {
    intervalMs: 4000,
    enabled: live,
  });
  const report = reportState.data;
  const lanes = snapshot.lanes as Array<(typeof snapshot.lanes)[number] & LaneUsage>;

  const totals = useMemo(() => {
    const cost = lanes.reduce((sum, lane) => sum + (lane.cost_usd ?? 0), 0);
    const tokensIn = lanes.reduce((sum, lane) => sum + (lane.tokens_in ?? 0), 0);
    const tokensOut = lanes.reduce((sum, lane) => sum + (lane.tokens_out ?? 0), 0);
    const reported = lanes.some(
      (lane) => (lane.cost_usd ?? 0) > 0 || (lane.tokens_in ?? 0) > 0 || (lane.tokens_out ?? 0) > 0,
    );
    return { cost, tokensIn, tokensOut, reported };
  }, [lanes]);

  const metrics = report?.metrics ?? {};

  return (
    <SessionPage
      title="Usage and Cost"
      description="Per-lane spend and token counts as reported by the harnesses. Missing usage stays missing — nothing here is estimated."
      actions={
        <Button
          variant="outline"
          size="sm"
          onClick={() => {
            reportState.refresh();
            refreshSnapshot();
          }}
        >
          <RefreshCw className="size-3.5" /> Refresh
        </Button>
      }
    >
      {demo ? (
        <div className="rounded-lg border border-state-governance/40 bg-state-governance/10 px-3 py-2 text-xs text-state-governance">
          Demo fixture is read-only; the fixture lanes do not report usage.
        </div>
      ) : null}

      {live && reportState.loading && !report ? (
        <LoadingState label="Loading session report…" />
      ) : null}

      <div className="grid gap-5 sm:grid-cols-2 lg:grid-cols-4">
        <Card>
          <CardContent className="p-3">
            <p className="text-xs font-medium text-muted-foreground">Reported cost</p>
            <p className="stat-value">
              {totals.reported ? money(totals.cost) : "not reported"}
            </p>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="p-3">
            <p className="text-xs font-medium text-muted-foreground">Tokens in / out</p>
            <p className="stat-value">
              {totals.reported ? `${totals.tokensIn.toLocaleString()} / ${totals.tokensOut.toLocaleString()}` : "not reported"}
            </p>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="p-3">
            <p className="text-xs font-medium text-muted-foreground">Duration</p>
            <p className="stat-value">
              {typeof metrics.duration_s === "number" ? formatDuration(metrics.duration_s) : "unknown"}
            </p>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="p-3">
            <p className="text-xs font-medium text-muted-foreground">Approvals</p>
            <p className="stat-value">
              {typeof metrics.approvals === "number" ? metrics.approvals : "unknown"}
            </p>
          </CardContent>
        </Card>
      </div>

      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <Gauge className="size-4" /> Lane usage
          </CardTitle>
          <CardDescription>
            Cost, tokens, restarts, and runtime ceilings for each lane. “unknown” means the harness did not report it.
          </CardDescription>
        </CardHeader>
        <CardContent>
          {lanes.length === 0 ? (
            <EmptyState title="No lanes" description="This session has no lanes to account for." />
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="text-[11.5px] uppercase text-muted-foreground">
                  <tr>
                    <th className="px-2 py-1.5">Lane</th>
                    <th className="px-2 py-1.5">Status</th>
                    <th className="px-2 py-1.5 text-right">Cost</th>
                    <th className="px-2 py-1.5 text-right">Tokens in</th>
                    <th className="px-2 py-1.5 text-right">Tokens out</th>
                    <th className="px-2 py-1.5 text-right">Restarts</th>
                    <th className="px-2 py-1.5 text-right">Runtime cap</th>
                  </tr>
                </thead>
                <tbody>
                  {lanes.map((lane) => (
                    <tr key={lane.id}>
                      <td className="px-2 py-1.5">
                        <span className="inline-flex items-center gap-1.5">
                          <HarnessBadge harness={lane.harness} showLabel={false} />
                          {lane.name}
                        </span>
                      </td>
                      <td className="px-2 py-1.5">
                        <StatusBadge
                          tone={LANE_TONES[lane.status as keyof typeof LANE_TONES] ?? "idle"}
                          label={lane.status}
                        />
                      </td>
                      <td className="px-2 py-1.5 text-right font-mono tabular-nums">
                        {typeof lane.cost_usd === "number" ? money(lane.cost_usd) : "unknown"}
                      </td>
                      <td className="px-2 py-1.5 text-right font-mono tabular-nums">
                        {typeof lane.tokens_in === "number" ? lane.tokens_in.toLocaleString() : "unknown"}
                      </td>
                      <td className="px-2 py-1.5 text-right font-mono tabular-nums">
                        {typeof lane.tokens_out === "number" ? lane.tokens_out.toLocaleString() : "unknown"}
                      </td>
                      <td className="px-2 py-1.5 text-right font-mono tabular-nums">
                        {lane.restarts ?? 0}
                      </td>
                      <td className="px-2 py-1.5 text-right font-mono tabular-nums">
                        {lane.max_runtime_s ? formatDuration(lane.max_runtime_s) : "none"}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Report metrics</CardTitle>
          <CardDescription>Raw rollup from the daemon report endpoint; nulls are retained.</CardDescription>
        </CardHeader>
        <CardContent>
          <pre className="max-h-72 overflow-auto rounded bg-secondary p-3 font-mono text-xs">
            {JSON.stringify(metrics, null, 2)}
          </pre>
        </CardContent>
      </Card>
    </SessionPage>
  );
}
