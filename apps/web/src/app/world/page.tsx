"use client";

import { useMemo, useState } from "react";
import { RelativeTime } from "@/components/relative-time";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { MessageSquare, RefreshCw, Send, Sparkles, X } from "lucide-react";

import { HarnessBadge } from "@/components/harness-badge";
import { useSession } from "@/components/session-provider";
import { StatusBadge } from "@/components/status-badge";
import { Button } from "@/components/ui/button";
import { EmptyState, ErrorState, LoadingState } from "@/components/ui/states";
import { LaneDrawer } from "@/components/world/lane-drawer";
import { ProView } from "@/components/world/pro-view";
import { WorldScene } from "@/components/world/world-scene";
import { ApiError, lanes as lanesApi, sessions as sessionsApi } from "@/lib/api";
import { demoSnapshot } from "@/lib/demo-session";
import { SESSION_TONES, shortId } from "@/lib/format";
import { useLocalStorage } from "@/lib/local-storage";
import { usePoll } from "@/lib/use-poll";
import { cn } from "@/lib/utils";
import { claimConflicts } from "@/lib/world/voxel";

export default function WorldPage() {
  const {
    snapshot,
    activeSessionId,
    viewMode,
    refreshSnapshot,
    sessionHref,
    demo,
    enterDemo,
  } = useSession();
  const router = useRouter();
  // `?lane=` comes from the activity pillar; it only seeds the selection.
  const laneParam = useSearchParams().get("lane") ?? "";
  const [selectedLaneId, setSelectedLaneId] = useState(laneParam);
  const [seededLane, setSeededLane] = useState(laneParam);
  if (laneParam !== seededLane) {
    setSeededLane(laneParam);
    if (laneParam) setSelectedLaneId(laneParam);
  }
  const [selectedResource, setSelectedResource] = useState<string | null>(null);
  const [askPair, setAskPair] = useState<{ from: string; to: string } | null>(null);
  const [askText, setAskText] = useState("");
  const [askBusy, setAskBusy] = useState(false);
  const [askStatus, setAskStatus] = useState("");
  const [tunnelLaneId, setTunnelLaneId] = useState("");
  const [worldSeen, setWorldSeen] = useLocalStorage("openburrow.worldSeen");
  const [tourStep, setTourStep] = useState(0);
  const fixture = useMemo(() => (demo ? demoSnapshot() : null), [demo]);
  const planState = usePoll((signal) => sessionsApi.plan(activeSessionId, signal), {
    intervalMs: 4000,
    enabled: !demo && Boolean(activeSessionId),
  });
  const planSteps = demo ? (fixture?.plan.steps ?? []) : (planState.data?.steps ?? []);

  const harnesses = useMemo(
    () => [...new Set(snapshot.lanes.map((lane) => lane.harness))],
    [snapshot.lanes],
  );
  const conflictCount = useMemo(
    () => claimConflicts(snapshot.claims).length,
    [snapshot.claims],
  );
  const latestEvent = snapshot.events[snapshot.events.length - 1] ?? null;
  const blocking = snapshot.tasks.filter(
    (task) => task.state === "input_required" || task.state === "auth_required",
  ).length;
  const askFrom = askPair ? snapshot.lanes.find((lane) => lane.id === askPair.from) : undefined;
  const askTo = askPair ? snapshot.lanes.find((lane) => lane.id === askPair.to) : undefined;
  const tunnelLane = tunnelLaneId
    ? snapshot.lanes.find((lane) => lane.id === tunnelLaneId)
    : undefined;
  const tunnelEvents = useMemo(() => {
    if (!tunnelLaneId) return [];
    return snapshot.events
      .filter((event) => {
        if (event.lane_id === tunnelLaneId) return true;
        const payload = event.payload ?? {};
        return ["from", "to", "recipient", "assignee_lane", "requester_lane"].some(
          (key) => payload[key] === tunnelLaneId,
        );
      })
      .filter((event) =>
        /^(bus\.message|negotiation\.|handoff\.|lane\.prompted|task\.)/.test(event.event_type),
      )
      .slice(-20)
      .reverse();
  }, [snapshot.events, tunnelLaneId]);

  const sendAsk = async () => {
    if (!askPair || !askText.trim() || demo) return;
    const target = snapshot.lanes.find((lane) => lane.id === askPair.to);
    setAskBusy(true);
    setAskStatus("");
    try {
      await lanesApi.prompt(activeSessionId, askPair.to, askText.trim(), {
        requesterLane: askPair.from,
      });
      setAskStatus(`Asked ${target?.name ?? "lane"} on behalf of ${askFrom?.name ?? "lane"}.`);
      setAskPair(null);
      setAskText("");
      refreshSnapshot();
    } catch (cause) {
      setAskStatus(
        cause instanceof ApiError ? cause.label : "The ask could not be delivered.",
      );
    } finally {
      setAskBusy(false);
    }
  };

  const delegateStep = async (stepId: string, laneId: string) => {
    if (demo) {
      setAskStatus("Demo fixture is read-only; drag-to-delegate is disabled.");
      return;
    }
    try {
      await sessionsApi.takeStep(activeSessionId, stepId, laneId);
      const lane = snapshot.lanes.find((item) => item.id === laneId);
      setAskStatus(`Delegated step to ${lane?.name ?? laneId}.`);
      planState.refresh();
      refreshSnapshot();
    } catch (cause) {
      setAskStatus(cause instanceof ApiError ? cause.label : "Could not delegate the step.");
    }
  };

  if (!activeSessionId && !snapshot.session) {
    return (
      <div className="space-y-8">
        <h1 className="page-title">Burrow World</h1>
        <EmptyState
          title="No active session"
          description="A session turns into an open cherry-blossom valley here — one avatar and pavilion per running lane, crates for claims, and A2A messages as speech bubbles."
          action={
            <div className="flex flex-wrap items-center justify-center gap-2">
              <Button asChild size="sm">
                <Link href="/sessions/new">Start a task</Link>
              </Button>
              <Button variant="outline" size="sm" onClick={enterDemo}>
                <Sparkles className="size-3.5" />
                Open demo session
              </Button>
            </div>
          }
        />
      </div>
    );
  }

  if (snapshot.loading && !snapshot.session) {
    return (
      <div className="space-y-8">
        <h1 className="page-title">Burrow World</h1>
        <LoadingState label="Building the burrow from the session snapshot…" />
      </div>
    );
  }

  if (snapshot.error && !snapshot.session) {
    return (
      <div className="space-y-8">
        <h1 className="page-title">Burrow World</h1>
        <ErrorState
          title="Could not load the session"
          error={snapshot.error}
          onRetry={refreshSnapshot}
        />
        <Button variant="outline" size="sm" onClick={enterDemo}>
          Open demo session instead
        </Button>
      </div>
    );
  }

  return (
    <div className="space-y-8">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="page-title">Burrow World</h1>
            {snapshot.session ? (
              <StatusBadge
                tone={SESSION_TONES[snapshot.session.status]}
                label={snapshot.session.status}
                pulse={snapshot.session.status === "active"}
              />
            ) : null}
            {demo ? (
              <span className="rounded-full bg-governance/10 px-2 py-0.5 text-xs font-medium text-governance">
                Demo
              </span>
            ) : null}
          </div>
          <p className="mt-1 truncate text-xs text-muted-foreground">
            {snapshot.session?.name ?? "Session"}
            {snapshot.session?.branch ? (
              <>
                {" · "}
                <span className="font-mono">{snapshot.session.branch}</span>
              </>
            ) : null}
            {snapshot.session ? (
              <>
                {" · "}
                <span className="font-mono">{shortId(snapshot.session.id)}</span>
              </>
            ) : null}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Button variant="outline" size="sm" onClick={refreshSnapshot} disabled={demo}>
            <RefreshCw className={cn("size-3.5", snapshot.refreshing && "animate-spin")} />
            Refresh
          </Button>
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 text-xs text-muted-foreground">
        <span>
          <strong className="font-semibold text-foreground tabular-nums">
            {snapshot.lanes.length}
          </strong>{" "}
          running
        </span>
        <span>
          <strong className="font-semibold text-foreground tabular-nums">
            {snapshot.claims.length}
          </strong>{" "}
          claims
        </span>
        {conflictCount > 0 ? (
          <span className="text-state-failed">
            <strong className="font-semibold tabular-nums">{conflictCount}</strong> claim collision
            {conflictCount === 1 ? "" : "s"}
          </span>
        ) : null}
        <span>
          <strong className="font-semibold text-foreground tabular-nums">{blocking}</strong>{" "}
          blocking
        </span>
        <span>
          <strong className="font-semibold text-foreground tabular-nums">
            {snapshot.events.length}
          </strong>{" "}
          events seen
        </span>
        {latestEvent ? (
          <span className="min-w-0 flex-1 truncate font-mono text-xs">
            #{latestEvent.seq} {latestEvent.event_type} — {latestEvent.summary}
          </span>
        ) : null}
      </div>

      {snapshot.error && snapshot.session ? (
        <div className="rounded-lg border border-state-blocked/40 bg-state-blocked/10 px-3 py-2 text-xs text-state-blocked">
          Last refresh failed ({snapshot.error.code}); the scene may be behind the bus.
        </div>
      ) : null}

      {worldSeen !== "1" ? (
        <div className="block-tile p-6 shadow-xs">
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div>
              <p className="text-xs font-medium text-muted-foreground">
                Quick tour · {tourStep + 1} of 4
              </p>
              <p className="mt-1 text-sm">
                {
                  [
                    "Each pavilion on the pond shore is one lane, and the creature in it is its harness. Several lanes on the same harness each get their own avatar. Use Agent eyes or Follow to ride along with one.",
                    "Crates are file claims. A red ring means two lanes claimed overlapping files; click a crate to inspect it.",
                    "Bridges carry messages to the pavilion in the middle of the lake. Click a path to read that lane's thread. The beacon pulses on every bus event.",
                    "Switch between 3D, Map and Side views at the top right, like a maps app. Drag one character onto another to ask a question.",
                  ][tourStep]
                }
              </p>
            </div>
            <div className="flex gap-1.5">
              {tourStep < 3 ? (
                <Button size="sm" variant="outline" onClick={() => setTourStep((step) => step + 1)}>
                  Next
                </Button>
              ) : (
                <Button
                  size="sm"
                  onClick={() => {
                    setWorldSeen("1");
                  }}
                >
                  Finish tour
                </Button>
              )}
              <Button size="sm" variant="ghost" onClick={() => setWorldSeen("1")}>
                Skip
              </Button>
            </div>
          </div>
        </div>
      ) : null}

      {askStatus ? (
        <div className="rounded-xl bg-muted/45 px-3 py-2 text-xs">
          {askStatus}
        </div>
      ) : null}

      {viewMode === "world" ? (
        <WorldScene
          snapshot={snapshot}
          selectedLaneId={selectedLaneId}
          planSteps={planSteps}
          onSelectLane={(laneId) => {
            setSelectedLaneId(laneId);
            setSelectedResource(null);
          }}
          onSelectClaim={(claim) => {
            if (claim.laneId) {
              setSelectedLaneId(claim.laneId);
              setSelectedResource(claim.resource);
            }
          }}
          onAskLane={(from, to) => {
            setAskPair({ from, to });
            setAskText("");
            setAskStatus("");
          }}
          onSelectTunnel={(laneId) => setTunnelLaneId(laneId)}
          onSelectIntruder={() => router.push(sessionHref("/governance"))}
          onDelegateStep={(stepId, laneId) => void delegateStep(stepId, laneId)}
          sessionHref={sessionHref}
        />
      ) : (
        <ProView selectedLaneId={selectedLaneId} onSelectLane={setSelectedLaneId} />
      )}

      {harnesses.length > 0 ? (
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2 block-tile px-3 py-2">
          <span className="text-xs font-medium text-muted-foreground">
            Harness shapes
          </span>
          {harnesses.map((harness) => (
            <HarnessBadge key={harness} harness={harness} />
          ))}
          <span className="ml-auto hidden font-mono text-[11.5px] text-muted-foreground sm:block">
            colour + shape + glyph · {snapshot.lanes.length} lanes
          </span>
        </div>
      ) : null}

      {snapshot.lanes.length === 0 ? (
        <div className="rounded-lg border border-dashed border-border p-4 text-xs text-muted-foreground">
          This session has no running lanes.{" "}
          <Link href={sessionHref("/sessions/new")} className="text-state-working hover:underline">
            Start a new task
          </Link>{" "}
          or switch to Pro view to start a lane in this session.
        </div>
      ) : null}

      {tunnelLane ? (
        <div className="block-tile p-6">
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div>
              <p className="flex items-center gap-1.5 text-sm font-medium">
                <MessageSquare className="size-4" /> Tunnel thread: {tunnelLane.name}
              </p>
              <p className="mt-0.5 text-xs text-muted-foreground">
                Messages and negotiations touching this lane, newest first.
              </p>
            </div>
            <Button variant="ghost" size="sm" onClick={() => setTunnelLaneId("")}>
              <X className="size-3.5" /> Close
            </Button>
          </div>
          {tunnelEvents.length === 0 ? (
            <p className="mt-2 text-xs text-muted-foreground">No thread events for this lane yet.</p>
          ) : (
            <ul className="mt-2 space-y-1.5">
              {tunnelEvents.map((event) => (
                <li key={event.seq} className="flex flex-wrap items-center gap-2 rounded-xl bg-muted/45 px-3 py-2 text-xs">
                  <span className="font-mono text-[11.5px] text-muted-foreground">#{event.seq}</span>
                  <span className="font-mono text-xs">{event.event_type}</span>
                  <span className="min-w-0 flex-1 truncate">{event.summary}</span>
                  <span className="text-xs text-muted-foreground"><RelativeTime iso={event.created_at} /></span>
                </li>
              ))}
            </ul>
          )}
        </div>
      ) : null}

      {askPair && askFrom && askTo && !demo ? (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
          <button
            type="button"
            aria-label="Cancel ask"
            className="absolute inset-0 bg-black/50"
            onClick={() => setAskPair(null)}
          />
          <div className="relative z-10 w-full max-w-md block-tile p-4 shadow-2xl">
            <p className="text-sm font-medium">
              Ask {askTo.name} on behalf of {askFrom.name}
            </p>
            <p className="mt-1 text-xs text-muted-foreground">
              Delivered as an A2A task from the source lane to the target lane.
            </p>
            <textarea
              value={askText}
              onChange={(event) => setAskText(event.target.value)}
              rows={3}
              placeholder={`Question from ${askFrom.name}…`}
              className="mt-3 w-full rounded-lg border border-input bg-background px-2 py-1.5 text-xs outline-none focus:ring-2 focus:ring-ring"
            />
            <div className="mt-3 flex justify-end gap-2">
              <Button size="sm" variant="outline" onClick={() => setAskPair(null)}>
                Cancel
              </Button>
              <Button size="sm" disabled={askBusy || !askText.trim()} onClick={() => void sendAsk()}>
                <Send className="size-3.5" /> {askBusy ? "Asking…" : "Send ask"}
              </Button>
            </div>
          </div>
        </div>
      ) : null}

      {selectedLaneId ? (
        <LaneDrawer
          laneId={selectedLaneId}
          highlightResource={selectedResource}
          onClose={() => {
            setSelectedLaneId("");
            setSelectedResource(null);
          }}
        />
      ) : null}
    </div>
  );
}
