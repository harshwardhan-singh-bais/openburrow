"use client";

import { useMemo } from "react";
import { Users } from "lucide-react";

import { HarnessBadge } from "@/components/harness-badge";
import { SessionPage } from "@/components/session-page";
import { useSession } from "@/components/session-provider";
import { StatusBadge } from "@/components/status-badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { EmptyState } from "@/components/ui/states";
import { LANE_TONES } from "@/lib/format";

export default function TeamPage() {
  const { snapshot, demo } = useSession();
  const lanes = snapshot.lanes;
  const grouped = useMemo(() => {
    const map = new Map<string, typeof lanes>();
    for (const lane of lanes) {
      const owner = lane.owner || "unassigned";
      const list = map.get(owner) ?? [];
      list.push(lane);
      map.set(owner, list);
    }
    return [...map.entries()];
  }, [lanes]);

  return (
    <SessionPage
      title="Team and Ownership"
      description="Who acts for whom. Every lane names a human owner; the ownership map groups lanes, authority scopes, and live state for the session."
    >
      {demo ? (
        <div className="rounded-lg border border-state-governance/40 bg-state-governance/10 px-3 py-2 text-xs text-state-governance">
          Demo fixture is read-only.
        </div>
      ) : null}

      {lanes.length === 0 ? (
        <EmptyState title="No lanes in this session" description="Start a task to populate the team." />
      ) : (
        <div className="space-y-8">
          {grouped.map(([owner, owned]) => (
            <Card key={owner}>
              <CardHeader>
                <CardTitle className="flex items-center gap-2">
                  <Users className="size-4" /> {owner}
                  <span className="font-mono text-xs font-normal text-muted-foreground">
                    {owned.length} lane{owned.length === 1 ? "" : "s"}
                  </span>
                </CardTitle>
                <CardDescription>Session owner and accountability boundary for these lanes.</CardDescription>
              </CardHeader>
              <CardContent>
                <div className="grid gap-5 md:grid-cols-2">
                  {owned.map((lane) => {
                    const extended = lane as typeof lane & {
                      authority_scope?: string[];
                      declared_skills?: string[];
                      observed_skills?: string[];
                      trust_boundary?: string;
                      can_delegate?: boolean;
                      messages_sent?: number;
                      messages_received?: number;
                    };
                    return (
                      <div key={lane.id} className="rounded-lg border border-border p-3">
                        <div className="flex flex-wrap items-center gap-2">
                          <HarnessBadge harness={lane.harness} />
                          <span className="text-sm font-medium">{lane.name}</span>
                          <StatusBadge
                            tone={LANE_TONES[lane.status as keyof typeof LANE_TONES] ?? "idle"}
                            label={lane.status}
                          />
                        </div>
                        <dl className="mt-2 grid grid-cols-2 gap-x-3 gap-y-1 text-xs">
                          <dt className="text-muted-foreground">Role label</dt>
                          <dd className="font-mono">
                            {lane.role && lane.role !== "peer"
                              ? (extended as typeof extended & { role_label?: string }).role_label ??
                                lane.role
                              : "none (peer)"}
                          </dd>
                          <dt className="text-muted-foreground">Trust boundary</dt>
                          <dd className="font-mono">{extended.trust_boundary ?? "intra_repo"}</dd>
                          <dt className="text-muted-foreground">Can delegate</dt>
                          <dd className="font-mono">{String(extended.can_delegate ?? true)}</dd>
                          <dt className="text-muted-foreground">Messages</dt>
                          <dd className="font-mono">
                            {extended.messages_sent ?? 0} sent / {extended.messages_received ?? 0} received
                          </dd>
                        </dl>
                        <div className="mt-2 flex flex-wrap gap-1">
                          {(extended.authority_scope ?? []).length > 0 ? (
                            (extended.authority_scope ?? []).map((scope) => (
                              <span
                                key={scope}
                                className="rounded border border-border bg-secondary px-1.5 py-0.5 font-mono text-[11.5px]"
                              >
                                {scope}
                              </span>
                            ))
                          ) : (
                            <span className="text-xs text-muted-foreground">no explicit authority scope</span>
                          )}
                        </div>
                        {extended.observed_skills && extended.observed_skills.length > 0 ? (
                          <p className="mt-2 text-xs text-muted-foreground">
                            observed skills: {extended.observed_skills.join(", ")}
                          </p>
                        ) : null}
                      </div>
                    );
                  })}
                </div>
              </CardContent>
            </Card>
          ))}
        </div>
      )}
    </SessionPage>
  );
}
