"use client";

import { useMemo, useState } from "react";
import { Bot, Copy, Network } from "lucide-react";

import { HarnessBadge } from "@/components/harness-badge";
import { SessionPage } from "@/components/session-page";
import { useSession } from "@/components/session-provider";
import { StatusBadge } from "@/components/status-badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { EmptyState } from "@/components/ui/states";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { LANE_TONES } from "@/lib/format";
import type { Lane } from "@/types/openburrow";

function AgentCardView({ lane }: { lane: Lane }) {
  const card = {
    name: lane.name,
    description: "OpenBurrow lane",
    url: lane.agent_card_url || `/${lane.id}/.well-known/agent-card.json`,
    endpoint: lane.a2a_endpoint || "",
    version: "0.3.0",
    capabilities: {
      streaming: true,
      pushNotifications: false,
      stateTransitionHistory: true,
    },
    defaultInputModes: ["text/plain", "application/json"],
    defaultOutputModes: ["text/plain", "application/json"],
    skills: lane.declared_skills ?? [],
    authority_scope: lane.authority_scope ?? [],
    x_openburrow: {
      lane_id: lane.id,
      harness: lane.harness,
      owner: lane.owner,
      trust_boundary: lane.trust_boundary,
      can_delegate: lane.can_delegate,
      transferable: lane.transferable,
    },
  };
  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex flex-wrap items-center gap-2">
          <HarnessBadge harness={lane.harness} />
          {lane.name}
          <StatusBadge
            tone={LANE_TONES[lane.status as keyof typeof LANE_TONES] ?? "idle"}
            label={lane.status}
          />
        </CardTitle>
        <CardDescription>Agent Card projection. The live server serves the same shape at the card URL.</CardDescription>
      </CardHeader>
      <CardContent className="space-y-3">
        <div className="grid gap-2 sm:grid-cols-2">
          <div className="rounded-lg border border-border p-2">
            <p className="text-xs font-medium text-muted-foreground">Agent Card URL</p>
            <p className="mt-1 break-all font-mono text-xs">{card.url}</p>
          </div>
          <div className="rounded-lg border border-border p-2">
            <p className="text-xs font-medium text-muted-foreground">A2A endpoint</p>
            <p className="mt-1 break-all font-mono text-xs">
              {card.endpoint || "not assigned yet"}
            </p>
          </div>
        </div>
        <div className="flex flex-wrap gap-1.5">
          {(card.skills.length > 0 ? card.skills : ["no declared skills"]).map((skill) => (
            <span key={skill} className="rounded border border-border bg-secondary px-1.5 py-0.5 font-mono text-[11.5px]">
              {skill}
            </span>
          ))}
        </div>
        <div>
          <div className="mb-1 flex items-center justify-between">
            <p className="text-xs font-medium text-muted-foreground">Agent Card JSON</p>
            <Button
              variant="ghost"
              size="sm"
              onClick={() => void navigator.clipboard?.writeText(JSON.stringify(card, null, 2))}
            >
              <Copy className="size-3" /> Copy
            </Button>
          </div>
          <pre className="max-h-72 overflow-auto rounded bg-secondary p-3 font-mono text-xs">
            {JSON.stringify(card, null, 2)}
          </pre>
        </div>
      </CardContent>
    </Card>
  );
}

function LaneJson({ lane }: { lane: Lane }) {
  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <HarnessBadge harness={lane.harness} />
          {lane.name}
        </CardTitle>
        <CardDescription>Raw lane record from the daemon.</CardDescription>
      </CardHeader>
      <CardContent>
        <pre className="max-h-[28rem] overflow-auto rounded bg-secondary p-3 font-mono text-xs">
          {JSON.stringify(lane, null, 2)}
        </pre>
      </CardContent>
    </Card>
  );
}

export default function AgentsPage() {
  const { snapshot, demo } = useSession();
  const [selected, setSelected] = useState("");
  const lanes = snapshot.lanes;
  const active = lanes.find((lane) => lane.id === selected) ?? lanes[0];
  const a2aEvents = useMemo(
    () =>
      snapshot.events.filter(
        (event) =>
          event.event_type.startsWith("a2a.") ||
          event.event_type.startsWith("negotiation.") ||
          event.event_type.startsWith("bus.message"),
      ),
    [snapshot.events],
  );

  return (
    <SessionPage
      title="A2A Inspector"
      description="Every lane is a standard A2A peer. Inspect the Agent Card projection, the declared and observed skills, the lane record, and the A2A traffic on the bus."
    >
      {demo ? (
        <div className="rounded-lg border border-state-governance/40 bg-state-governance/10 px-3 py-2 text-xs text-state-governance">
          Demo fixture is read-only. Cards are projected from the fixture lanes.
        </div>
      ) : null}

      {lanes.length === 0 ? (
        <EmptyState
          title="No lanes to inspect"
          description="Start a session with at least one lane to see its A2A surface."
        />
      ) : (
        <>
          <div className="flex flex-wrap gap-2">
            {lanes.map((lane) => (
              <Button
                key={lane.id}
                size="sm"
                variant={active?.id === lane.id ? "default" : "outline"}
                onClick={() => setSelected(lane.id)}
              >
                <HarnessBadge harness={lane.harness} showLabel={false} />
                {lane.name}
              </Button>
            ))}
          </div>

          <Tabs defaultValue="card">
            <TabsList>
              <TabsTrigger value="card">
                <Bot className="size-3.5" /> Agent Card
              </TabsTrigger>
              <TabsTrigger value="raw">Lane record</TabsTrigger>
              <TabsTrigger value="traffic">
                <Network className="size-3.5" /> A2A traffic ({a2aEvents.length})
              </TabsTrigger>
            </TabsList>
            <TabsContent value="card">
              {active ? <AgentCardView lane={active} /> : null}
            </TabsContent>
            <TabsContent value="raw">
              {active ? <LaneJson lane={active} /> : null}
            </TabsContent>
            <TabsContent value="traffic">
              <Card>
                <CardHeader>
                  <CardTitle>A2A and message traffic</CardTitle>
                  <CardDescription>Negotiation performatives and A2A messages emitted for this session.</CardDescription>
                </CardHeader>
                <CardContent>
                  {a2aEvents.length === 0 ? (
                    <p className="text-xs text-muted-foreground">No A2A traffic yet.</p>
                  ) : (
                    <ul className="space-y-2">
                      {a2aEvents.slice(-80).map((event) => (
                        <li key={event.seq} className="rounded-lg border border-border p-2">
                          <div className="flex flex-wrap items-center gap-2 text-xs">
                            <span className="font-mono text-[11.5px] text-muted-foreground">#{event.seq}</span>
                            <span className="font-mono">{event.event_type}</span>
                            <span className="min-w-0 flex-1 truncate">{event.summary}</span>
                          </div>
                          {event.payload && Object.keys(event.payload).length > 0 ? (
                            <details className="mt-1">
                              <summary className="cursor-pointer text-xs text-muted-foreground">
                                payload
                              </summary>
                              <pre className="mt-1 max-h-56 overflow-auto rounded bg-secondary p-2 font-mono text-[11.5px]">
                                {JSON.stringify(event.payload, null, 2)}
                              </pre>
                            </details>
                          ) : null}
                        </li>
                      ))}
                    </ul>
                  )}
                </CardContent>
              </Card>
            </TabsContent>
          </Tabs>
        </>
      )}
    </SessionPage>
  );
}
