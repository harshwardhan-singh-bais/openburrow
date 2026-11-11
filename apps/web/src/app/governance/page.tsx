"use client";

import { useMemo } from "react";
import { RelativeTime } from "@/components/relative-time";
import { AlertTriangle, Scale, ShieldCheck } from "lucide-react";

import { SessionPage } from "@/components/session-page";
import { useSession } from "@/components/session-provider";
import { Button } from "@/components/ui/button";
import { ErrorState, LoadingState } from "@/components/ui/states";
import {
  sessions as sessionsApi,
  type DelegationRow,
  type GovernanceReport,
} from "@/lib/api";

import { usePoll } from "@/lib/use-poll";
import { cn } from "@/lib/utils";

const FAMILY_LABELS: Record<string, string> = {
  prompt_injection: "Prompt injection",
  poisoned_lesson: "Poisoned lesson",
  adversarial_intent: "Adversarial intent",
  impersonation: "Impersonation",
  capability_mismatch: "Capability mismatch",
  authority_creep: "Authority creep",
};

interface FamilyRow {
  description: string;
  flags: number;
  refused: number;
  events: string[];
}

function recordValue(value: unknown): string {
  if (value === null || value === undefined) return "—";
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

export default function GovernancePage() {
  const {
    activeSessionId,
    snapshot,
    demo,
    refreshSnapshot,
  } = useSession();

  const liveReport = usePoll((signal) => sessionsApi.governance(activeSessionId, signal), {
    intervalMs: 3000,
    enabled: !demo && Boolean(activeSessionId),
  });

  const demoReport = useMemo<GovernanceReport | null>(() => {
    if (!demo) return null;
    const govEvents = snapshot.events.filter((event) =>
      /^(governance|delegation|policy|lesson\.promotion_refused)/.test(event.event_type),
    );
    const families: Record<string, FamilyRow> = {};
    for (const [key, label] of Object.entries(FAMILY_LABELS)) {
      families[key] = { description: label, flags: 0, refused: 0, events: [] };
    }
    for (const event of govEvents) {
      const payload = event.payload ?? {};
      const kind =
        (typeof payload.kind === "string" ? payload.kind : "") ||
        (Array.isArray(payload.kinds) ? String(payload.kinds[0] ?? "") : "");
      const key = kind in families ? kind : "authority_creep";
      if (event.event_type === "governance.flag") {
        families[key]!.flags += 1;
        families[key]!.events.push(event.summary.slice(0, 160));
      } else if (
        ["delegation.rejected", "lesson.promotion_refused", "governance.policy_denied"].includes(
          event.event_type,
        )
      ) {
        families[key]!.refused += 1;
      }
    }
    const flags = Object.values(families).reduce((sum, item) => sum + item.flags, 0);
    const refused = Object.values(families).reduce((sum, item) => sum + item.refused, 0);
    const byActor: Record<string, number> = {};
    for (const event of govEvents) {
      const actor = event.lane_id ?? "system";
      byActor[actor] = (byActor[actor] ?? 0) + 1;
    }
    const violations = govEvents
      .filter((event) => event.event_type === "governance.flag")
      .map((event) => ({
        event: event.event_type,
        severity: "violation",
        summary: event.summary,
        actor_lane: event.lane_id ?? "",
        at: event.created_at,
      }));
    return {
      scorecard: {
        families,
        totals: { flags, refused },
        note: "flags are detections; refusals are enforcement actions. Demo fixture values are derived from fixture events.",
      },
      audit: {
        report: {
          session_id: snapshot.session?.id ?? "demo",
          total_records: govEvents.length,
          by_actor: byActor,
          by_boundary: { intra_repo: govEvents.length },
          violation_count: violations.length,
          violations,
        },
        records: govEvents.map((event) => ({
          seq: event.seq,
          event: event.event_type,
          severity: event.event_type === "governance.flag" ? "violation" : "info",
          summary: event.summary,
          actor_lane: event.lane_id ?? "",
          at: event.created_at,
        })),
      },
    };
  }, [demo, snapshot.events, snapshot.session]);

  const report = demo ? demoReport : liveReport.data;
  const scorecard = (report?.scorecard ?? {}) as {
    families?: Record<string, FamilyRow>;
    totals?: { flags?: number; refused?: number };
    note?: string;
  };
  const audit = (report?.audit ?? {}) as {
    report?: {
      total_records?: number;
      by_actor?: Record<string, number>;
      by_boundary?: Record<string, number>;
      violation_count?: number;
      violations?: Array<Record<string, unknown>>;
    };
    records?: Array<Record<string, unknown>>;
  };
  const families = scorecard.families ?? {};
  const totals = scorecard.totals ?? {};
  const reportBody = audit.report ?? {};
  const records = audit.records ?? [];

  // Who may ask whose agent to do what: the ledger's delegations, with both
  // sides shown as people-facing room identities. In demo mode the fixture has
  // no ledger rows, so anything shown is derived from delegation events.
  const delegations: DelegationRow[] = useMemo(() => {
    if (!demo) return report?.delegations?.delegations ?? [];
    return snapshot.events
      .filter((event) => event.event_type === "delegation.created")
      .map((event) => {
        const payload = (event.payload ?? {}) as Record<string, unknown>;
        const side = (laneId: unknown, owner: unknown) => ({
          lane_id: String(laneId ?? ""),
          name: String(laneId ?? "unknown"),
          identity: String(laneId ?? "unknown"),
          owner: String(owner ?? ""),
        });
        const scope = (payload.scope as Record<string, unknown> | undefined)?.capabilities;
        return {
          id: String(payload.id ?? event.id),
          status: String(payload.status ?? "active"),
          delegator: side(payload.delegator_lane, ""),
          delegatee: side(payload.delegatee_lane, payload.delegatee_owner),
          scope: Array.isArray(scope) ? scope.map(String) : [],
          narrowed: Boolean(payload.narrowed ?? true),
          depth: Number(payload.depth ?? 0),
          purpose: String(payload.purpose ?? ""),
          task_description: String(payload.task_description ?? ""),
          trust_boundary: String(payload.trust_boundary ?? "intra_repo"),
          authorized_by: String(payload.authorized_by ?? ""),
          explicit_consent: Boolean(payload.explicit_consent),
          transferable: Boolean(payload.transferable),
          parent_delegation_id: String(payload.parent_delegation_id ?? ""),
          created_at: event.created_at,
        } satisfies DelegationRow;
      });
  }, [demo, report, snapshot.events]);

  const governanceEvents = useMemo(
    () =>
      snapshot.events
        .filter((event) =>
          /^(governance|delegation|policy|approval\.denied|lesson\.promotion_refused)/.test(
            event.event_type,
          ),
        )
        .slice()
        .reverse()
        .slice(0, 20),
    [snapshot.events],
  );

  const maxActor = Math.max(1, ...Object.values(reportBody.by_actor ?? {}));

  return (
    <SessionPage
      title="Governance Wall"
      description="Delegation ledger, audit accountability and the attacks-caught scorecard. Detection flags; enforcement refuses — the two are counted separately."
      actions={
        <Button
          variant="outline"
          size="sm"
          onClick={demo ? refreshSnapshot : liveReport.refresh}
          disabled={demo}
        >
          Refresh
        </Button>
      }
    >
      {!demo && liveReport.loading && !liveReport.data ? (
        <LoadingState label="Reading the governance ledger and scorecard…" />
      ) : null}
      {!demo && liveReport.error && !liveReport.data ? (
        <ErrorState
          title="Could not load governance data"
          error={liveReport.error}
          onRetry={liveReport.refresh}
        />
      ) : null}

      {report ? (
        <>
          <div className="grid gap-5 sm:grid-cols-4">
            <div className="pixel-corners stat-block bg-governance/10">
              <p className="text-xs font-medium text-muted-foreground">
                Flags detected
              </p>
              <p className="stat-value flex items-center gap-2">
                <AlertTriangle className="size-4 text-governance" />
                {totals.flags ?? 0}
              </p>
            </div>
            <div className="pixel-corners stat-block">
              <p className="text-xs font-medium text-muted-foreground">
                Refusals enforced
              </p>
              <p className="stat-value flex items-center gap-2">
                <ShieldCheck className="size-4 text-state-done" />
                {totals.refused ?? 0}
              </p>
            </div>
            <div className="pixel-corners stat-block">
              <p className="text-xs font-medium text-muted-foreground">
                Audit records
              </p>
              <p className="stat-value">
                {reportBody.total_records ?? 0}
              </p>
            </div>
            <div
              className={cn(
                "pixel-corners stat-block",
                (reportBody.violation_count ?? 0) > 0
                  ? "bg-state-failed/15"
                  : "",
              )}
            >
              <p className="text-xs font-medium text-muted-foreground">
                Violations
              </p>
              <p
                className={cn(
                  "stat-value",
                  (reportBody.violation_count ?? 0) > 0 && "text-state-failed",
                )}
              >
                {reportBody.violation_count ?? 0}
              </p>
            </div>
          </div>

          <div className="grid gap-5 xl:grid-cols-[minmax(0,1.1fr)_minmax(0,1fr)]">
            <section className="space-y-8">
              <div className="block-tile p-6">
                <div className="flex items-center gap-2">
                  <Scale className="size-4 text-governance" />
                  <h2 className="font-display text-xl font-bold tracking-tight">Attacks caught</h2>
                </div>
                <div className="mt-3 grid gap-2 sm:grid-cols-2">
                  {Object.entries(families).map(([key, family]) => (
                    <div
                      key={key}
                      className={cn(
                        "rounded-lg border p-2.5",
                        family.flags > 0
                          ? "border-governance/40 bg-governance/5"
                          : "border-border bg-background",
                      )}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-xs font-medium">
                          {FAMILY_LABELS[key] ?? key}
                        </span>
                        <span className="font-mono text-[11.5px] text-muted-foreground">
                          {family.flags} flag{family.flags === 1 ? "" : "s"} · {family.refused}{" "}
                          refused
                        </span>
                      </div>
                      <p className="mt-1 text-xs text-muted-foreground">{family.description}</p>
                      {family.events && family.events.length > 0 ? (
                        <ul className="mt-1.5 space-y-0.5 text-[11.5px] text-muted-foreground">
                          {family.events.slice(0, 2).map((line, index) => (
                            <li key={index} className="truncate">
                              · {line}
                            </li>
                          ))}
                        </ul>
                      ) : null}
                    </div>
                  ))}
                </div>
                {scorecard.note ? (
                  <p className="mt-3 text-xs text-muted-foreground">{scorecard.note}</p>
                ) : null}
              </div>

              <div className="block-tile p-6">
                <h2 className="font-display text-xl font-bold tracking-tight">Accountability by actor</h2>
                {Object.keys(reportBody.by_actor ?? {}).length === 0 ? (
                  <p className="mt-2 text-xs text-muted-foreground">No audit records yet.</p>
                ) : (
                  <ul className="mt-2 space-y-2">
                    {Object.entries(reportBody.by_actor ?? {})
                      .sort((a, b) => b[1] - a[1])
                      .map(([actor, count]) => (
                        <li key={actor} className="text-xs">
                          <div className="flex items-center justify-between gap-2">
                            <span className="truncate font-mono">{actor}</span>
                            <span className="font-mono text-xs tabular-nums text-muted-foreground">
                              {count}
                            </span>
                          </div>
                          <div className="mt-1 h-1.5 overflow-hidden rounded-lg bg-muted">
                            <div
                              className="h-full rounded-lg bg-governance/70"
                              style={{ width: `${(count / maxActor) * 100}%` }}
                            />
                          </div>
                        </li>
                      ))}
                  </ul>
                )}
                {reportBody.by_boundary ? (
                  <div className="mt-3 flex flex-wrap gap-2 pt-1 text-xs text-muted-foreground">
                    {Object.entries(reportBody.by_boundary).map(([boundary, count]) => (
                      <span
                        key={boundary}
                        className="rounded border border-border bg-secondary px-1.5 py-0.5 font-mono"
                      >
                        {boundary}: {count}
                      </span>
                    ))}
                  </div>
                ) : null}
              </div>
              <div className="block-tile p-6">
                <div className="flex items-center gap-2">
                  <ShieldCheck className="size-4 text-governance" />
                  <h2 className="font-display text-xl font-bold tracking-tight">
                    Who may ask whose agent
                  </h2>
                </div>
                <p className="mt-1 text-xs text-muted-foreground">
                  Delegations from the ledger: which person&apos;s agent granted which
                  person&apos;s agent what, and on whose authority. A delegation only ever
                  narrows authority, and another person&apos;s request never counts as
                  approval.
                </p>
                {delegations.length === 0 ? (
                  <p className="mt-2 text-xs text-muted-foreground">
                    No delegation has been granted in this session.
                  </p>
                ) : (
                  <ul className="mt-3 space-y-2">
                    {delegations.map((row) => (
                      <li
                        key={row.id}
                        className="rounded-lg border border-border bg-background p-3 text-xs"
                      >
                        <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                          <span className="font-mono font-semibold">
                            {row.delegator.identity}
                          </span>
                          <span aria-hidden className="text-muted-foreground">
                            →
                          </span>
                          <span className="font-mono font-semibold">
                            {row.delegatee.identity}
                          </span>
                          {row.delegator.owner ? (
                            <span className="text-muted-foreground">
                              ({row.delegator.owner} → {row.delegatee.owner || "?"})
                            </span>
                          ) : null}
                          <span
                            className={cn(
                              "ml-auto rounded border px-1.5 py-0.5 font-mono text-[11px]",
                              row.status === "active"
                                ? "border-state-done/40 text-state-done"
                                : row.status === "revoked"
                                  ? "border-state-failed/40 text-state-failed"
                                  : "border-border text-muted-foreground",
                            )}
                          >
                            {row.status}
                          </span>
                        </div>
                        {row.purpose || row.task_description ? (
                          <p className="mt-1 text-muted-foreground">
                            {row.purpose || row.task_description}
                          </p>
                        ) : null}
                        <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
                          {(row.scope ?? []).map((capability) => (
                            <span
                              key={capability}
                              className="rounded border border-border bg-secondary px-1.5 py-0.5 font-mono text-[11px]"
                            >
                              {capability}
                            </span>
                          ))}
                          <span className="rounded border border-border bg-secondary px-1.5 py-0.5 font-mono text-[11px] text-muted-foreground">
                            {row.trust_boundary}
                          </span>
                          {row.depth > 0 ? (
                            <span className="font-mono text-[11px] text-muted-foreground">
                              depth {row.depth}
                            </span>
                          ) : null}
                          {row.transferable ? (
                            <span className="font-mono text-[11px] text-state-blocked">
                              transferable
                            </span>
                          ) : null}
                          <span className="text-[11px] text-muted-foreground">
                            authorized by {row.authorized_by || "unknown"}
                          </span>
                        </div>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            </section>

            <aside className="space-y-4">
              <div className="block-tile p-6">
                <h2 className="font-display text-xl font-bold tracking-tight">Governance events</h2>
                {governanceEvents.length === 0 ? (
                  <p className="mt-2 text-xs text-muted-foreground">
                    No governance events recorded on the bus.
                  </p>
                ) : (
                  <ol className="mt-2 space-y-2">
                    {governanceEvents.map((event) => (
                      <li key={event.id} className="rounded-xl bg-muted/45 px-3 py-2 text-xs">
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-mono text-governance">
                            #{event.seq} {event.event_type}
                          </span>
                          <span className="text-[11.5px] text-muted-foreground">
                            <RelativeTime iso={event.created_at} />
                          </span>
                        </div>
                        <p className="mt-0.5 text-foreground/90">{event.summary}</p>
                      </li>
                    ))}
                  </ol>
                )}
              </div>

              <div className="block-tile p-6">
                <h2 className="font-display text-xl font-bold tracking-tight">Audit records ({records.length})</h2>
                {records.length === 0 ? (
                  <p className="mt-2 text-xs text-muted-foreground">No audit records yet.</p>
                ) : (
                  <div className="mt-2 max-h-80 overflow-y-auto">
                    <table className="w-full text-left text-xs">
                      <thead className="sticky top-0 bg-card text-[11.5px] text-muted-foreground">
                        <tr>
                          <th className="px-2 py-1.5 font-medium">Event</th>
                          <th className="px-2 py-1.5 font-medium">Actor</th>
                          <th className="px-2 py-1.5 font-medium">Severity</th>
                        </tr>
                      </thead>
                      <tbody>
                        {records.slice(0, 60).map((record, index) => (
                          <tr key={`${recordValue(record.seq)}-${index}`}>
                            <td className="max-w-[12rem] px-2 py-1.5">
                              <span className="block truncate font-mono">
                                {recordValue(record.event)}
                              </span>
                              <span className="block truncate text-[11.5px] text-muted-foreground">
                                {recordValue(record.summary)}
                              </span>
                            </td>
                            <td className="max-w-[8rem] truncate px-2 py-1.5 font-mono">
                              {recordValue(record.actor_lane)}
                            </td>
                            <td className="px-2 py-1.5">
                              <span
                                className={cn(
                                  "font-mono text-[11.5px]",
                                  recordValue(record.severity) === "violation" &&
                                    "text-state-failed",
                                )}
                              >
                                {recordValue(record.severity)}
                              </span>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            </aside>
          </div>
        </>
      ) : null}
    </SessionPage>
  );
}
