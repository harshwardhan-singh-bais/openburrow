"use client";

import { FlaskConical, RefreshCw } from "lucide-react";
import { RelativeTime } from "@/components/relative-time";

import { SessionPage } from "@/components/session-page";
import { useSession } from "@/components/session-provider";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { EmptyState } from "@/components/ui/states";


const FAMILIES = [
  {
    key: "kill",
    title: "Lane kill",
    env: "OPENBURROW_CHAOS_KILL_LANE_AFTER_S=8",
    detail: "Supervisor treats a lane as crashed, restarts it, and recovery resumes from checkpoints.",
  },
  {
    key: "malform",
    title: "Malformed plan output",
    env: "OPENBURROW_CHAOS_MALFORM_PLAN_OUTPUT=true",
    detail: "Corrupts structured output to exercise fallback parsing and dead-letter handling.",
  },
  {
    key: "hang",
    title: "Hanging approval",
    env: "OPENBURROW_CHAOS_HANG_APPROVAL=true",
    detail: "Approvals never resolve on their own; timeout policy and escalation are exercised.",
  },
  {
    key: "drop",
    title: "Relay message drop",
    env: "OPENBURROW_CHAOS_DROP_RELAY_MESSAGES=0.3",
    detail: "Drops a fraction of relay messages to exercise reconnect and reconciliation.",
  },
];

export default function ChaosPage() {
  const { demo, daemonStatus, snapshot, refreshSnapshot, daemonLoading } = useSession();
  const chaos = (daemonStatus?.chaos ?? {}) as {
    enabled?: boolean;
    seed?: number;
    targeted_lanes?: string[] | string;
    scenario?: string[];
    events_injected?: number;
    recent?: Array<{ kind: string; lane: string; at: string; detail?: string }>;
  };
  const recent = chaos.recent ?? [];
  const injectedEvents = snapshot.events.filter((event) => event.event_type.startsWith("chaos."));
  const command = `OPENBURROW_CHAOS_ENABLED=true OPENBURROW_CHAOS_SEED=${chaos.seed ?? 42} uv run burrow daemon start`;

  return (
    <SessionPage
      title="Chaos Lab"
      description="Deterministic, seeded fault injection for the four recovery families. Chaos is armed with environment variables at daemon start and refuses to run in production mode."
      actions={
        <Button
          variant="outline"
          size="sm"
          onClick={() => {
            refreshSnapshot();
          }}
        >
          <RefreshCw className="size-3.5" /> Refresh
        </Button>
      }
    >
      {demo ? (
        <div className="rounded-lg border border-state-governance/40 bg-state-governance/10 px-3 py-2 text-xs text-state-governance">
          Demo fixture is read-only. Start a daemon with chaos flags to run scenarios.
        </div>
      ) : null}

      <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_22rem]">
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <FlaskConical className="size-4" /> Engine status
            </CardTitle>
            <CardDescription>
              {chaos.enabled
                ? `Armed · seed ${chaos.seed ?? "?"} · ${chaos.events_injected ?? 0} faults injected`
                : "Not armed. The daemon is running a clean scenario."}
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-3 text-xs">
            <div className="grid gap-2 sm:grid-cols-3">
              <div className="rounded-lg border border-border p-2">
                <p className="text-xs font-medium text-muted-foreground">Enabled</p>
                <p className="mt-0.5 font-mono text-sm">{String(Boolean(chaos.enabled))}</p>
              </div>
              <div className="rounded-lg border border-border p-2">
                <p className="text-xs font-medium text-muted-foreground">Seed</p>
                <p className="mt-0.5 font-mono text-sm">{chaos.seed ?? "unknown"}</p>
              </div>
              <div className="rounded-lg border border-border p-2">
                <p className="text-xs font-medium text-muted-foreground">Injected</p>
                <p className="mt-0.5 font-mono text-sm">{chaos.events_injected ?? 0}</p>
              </div>
            </div>
            {Array.isArray(chaos.scenario) && chaos.scenario.length > 0 ? (
              <ul className="space-y-1">
                {chaos.scenario.map((line, index) => (
                  <li key={index} className="rounded-lg border border-border px-2 py-1 font-mono text-xs">
                    {line}
                  </li>
                ))}
              </ul>
            ) : (
              <p className="text-muted-foreground">
                {daemonLoading
                  ? "Waiting for daemon status…"
                  : "No scripted scenario active. Arm the engine with the environment flags below."}
              </p>
            )}
            {recent.length > 0 ? (
              <div>
                <p className="mb-1 text-xs font-medium text-muted-foreground">Recent injections</p>
                <ul className="space-y-1">
                  {recent.map((item, index) => (
                    <li key={index} className="flex flex-wrap items-center gap-2 rounded-lg border border-border px-2 py-1 text-xs">
                      <span className="font-mono">{item.kind}</span>
                      <span className="min-w-0 flex-1 truncate text-muted-foreground">{item.lane} · {item.detail}</span>
                      <span className="text-muted-foreground"><RelativeTime iso={item.at} /></span>
                    </li>
                  ))}
                </ul>
              </div>
            ) : null}
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>Arm a scenario</CardTitle>
            <CardDescription>Restart the daemon with these variables.</CardDescription>
          </CardHeader>
          <CardContent className="space-y-2 text-xs">
            <pre className="overflow-x-auto whitespace-pre-wrap rounded bg-secondary p-2 font-mono text-[11.5px]">
              {command}
            </pre>
            <p className="text-xs text-muted-foreground">
              The engine is advisory: the supervisor, approval gate, planner, and relay each consult it at their own injection point.
            </p>
            <Button
              size="sm"
              variant="outline"
              onClick={() => void navigator.clipboard?.writeText(command)}
            >
              Copy command
            </Button>
          </CardContent>
        </Card>
      </div>

      <div className="grid gap-5 sm:grid-cols-2">
        {FAMILIES.map((family) => (
          <Card key={family.key}>
            <CardHeader>
              <CardTitle>{family.title}</CardTitle>
              <CardDescription>{family.detail}</CardDescription>
            </CardHeader>
            <CardContent>
              <code className="block overflow-x-auto rounded bg-secondary px-2 py-1 font-mono text-[11.5px]">
                {family.env}
              </code>
            </CardContent>
          </Card>
        ))}
      </div>

      <Card>
        <CardHeader>
          <CardTitle>Chaos events in this session ({injectedEvents.length})</CardTitle>
          <CardDescription>Events emitted onto the bus by the engine and recovery loop.</CardDescription>
        </CardHeader>
        <CardContent>
          {injectedEvents.length === 0 ? (
            <EmptyState
              title="No chaos events recorded"
              description="Either chaos is off or no fault has fired yet for this session."
            />
          ) : (
            <ul className="space-y-1.5">
              {injectedEvents.map((event) => (
                <li key={event.seq} className="flex flex-wrap items-center gap-2 rounded-xl bg-muted/45 px-3 py-2 text-xs">
                  <span className="font-mono text-[11.5px] text-muted-foreground">#{event.seq}</span>
                  <span className="font-mono">{event.event_type}</span>
                  <span className="min-w-0 flex-1 truncate">{event.summary}</span>
                  <span className="text-xs text-muted-foreground"><RelativeTime iso={event.created_at} /></span>
                </li>
              ))}
            </ul>
          )}
        </CardContent>
      </Card>
    </SessionPage>
  );
}
