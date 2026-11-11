"use client";

import { useMemo } from "react";
import { RefreshCw, ScrollText } from "lucide-react";

import { SessionPage } from "@/components/session-page";
import { useSession } from "@/components/session-provider";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { LoadingState } from "@/components/ui/states";
import { sessions as sessionsApi } from "@/lib/api";
import { usePoll } from "@/lib/use-poll";

function firstArray(value: unknown): Array<Record<string, unknown>> {
  if (!Array.isArray(value)) return [];
  return value.filter(
    (item): item is Record<string, unknown> => Boolean(item) && typeof item === "object",
  );
}

export default function AuditPage() {
  const { activeSessionId, demo, refreshSnapshot } = useSession();
  const live = !demo && Boolean(activeSessionId);
  const reportState = usePoll(
    (signal) => sessionsApi.governance(activeSessionId, signal),
    { intervalMs: 3000, enabled: live },
  );
  const report = reportState.data;
  const audit = useMemo(() => report?.audit ?? {}, [report]);
  const scorecard = useMemo(() => report?.scorecard ?? {}, [report]);

  const records = useMemo(() => {
    const direct = firstArray(audit.records);
    if (direct.length > 0) return direct;
    return firstArray(audit.events).concat(firstArray(audit.entries));
  }, [audit]);

  const counts = useMemo(() => {
    const entries = Object.entries(audit).filter(([, value]) => typeof value === "number");
    return entries as Array<[string, number]>;
  }, [audit]);

  return (
    <SessionPage
      title="Audit Ledger"
      description="Append-only governance records for this session: delegations, policy decisions, and authority use. The scorecard rolls the same log into counts."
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
          Demo fixture is read-only. Connect a live session to read its audit ledger.
        </div>
      ) : null}

      {live && reportState.loading && !report ? (
        <LoadingState label="Loading audit ledger…" />
      ) : null}

      <div className="grid gap-6 md:grid-cols-2">
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <ScrollText className="size-4" /> Ledger counts
            </CardTitle>
            <CardDescription>Record families reported by the audit endpoint.</CardDescription>
          </CardHeader>
          <CardContent>
            {counts.length === 0 ? (
              <p className="text-xs text-muted-foreground">No numeric summaries reported.</p>
            ) : (
              <dl className="grid grid-cols-2 gap-2 sm:grid-cols-3">
                {counts.map(([key, value]) => (
                  <div key={key} className="rounded-lg border border-border p-2">
                    <dt className="text-xs font-medium text-muted-foreground">{key}</dt>
                    <dd className="mt-0.5 text-lg font-semibold tabular-nums">{value}</dd>
                  </div>
                ))}
              </dl>
            )}
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>Scorecard</CardTitle>
            <CardDescription>Derived governance health for the session.</CardDescription>
          </CardHeader>
          <CardContent>
            <pre className="max-h-64 overflow-auto rounded bg-secondary p-3 font-mono text-xs">
              {JSON.stringify(scorecard, null, 2)}
            </pre>
          </CardContent>
        </Card>
      </div>

      <Card>
        <CardHeader>
          <CardTitle>Audit records ({records.length})</CardTitle>
          <CardDescription>Delegation and policy records in append order.</CardDescription>
        </CardHeader>
        <CardContent>
          {records.length === 0 ? (
            <div className="space-y-2">
              <p className="text-xs text-muted-foreground">
                No tabular records in the audit payload. Raw audit object:
              </p>
              <pre className="max-h-96 overflow-auto rounded bg-secondary p-3 font-mono text-xs">
                {JSON.stringify(audit, null, 2)}
              </pre>
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="text-[11.5px] uppercase text-muted-foreground">
                  <tr>
                    {Object.keys(records[0] ?? {}).slice(0, 8).map((key) => (
                      <th key={key} className="px-2 py-1.5 font-mono">
                        {key}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {records.map((record, index) => (
                    <tr key={String(record.id ?? record.seq ?? index)}>
                      {Object.keys(records[0] ?? {}).slice(0, 8).map((key) => (
                        <td key={key} className="max-w-64 truncate px-2 py-1.5 font-mono text-xs">
                          {typeof record[key] === "object"
                            ? JSON.stringify(record[key])
                            : String(record[key] ?? "")}
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </CardContent>
      </Card>
    </SessionPage>
  );
}
