"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import {
  Box,
  CloudSun,
  ChevronLeft,
  ChevronRight,
  Compass,
  Eye,
  Flower2,
  GripVertical,
  Leaf,
  LocateFixed,
  Map as MapIcon,
  Minus,
  Moon,
  Mountain,
  Footprints,
  Plus,
  RefreshCw,
  Snowflake,
  Sun,
  Sunset,
  TreeDeciduous,
  Video,
} from "lucide-react";

import { HarnessBadge } from "@/components/harness-badge";
import { Button } from "@/components/ui/button";
import type { PlanStepView } from "@/lib/api";
import { LANE_LABELS, LANE_TONES } from "@/lib/format";
import { usePreferences } from "@/lib/preferences";
import { useLocalStorage } from "@/lib/local-storage";
import {
  WorldEngine,
  type CameraMode,
  type SeasonMode,
  type TimeOfDay,
  type WorldSnapshot,
} from "@/lib/world/world-engine";
import type { Season } from "@/lib/world/voxel";
import { cn } from "@/lib/utils";
import { StatusBadge } from "@/components/status-badge";

export interface WorldSceneProps {
  snapshot: WorldSnapshot;
  selectedLaneId: string;
  onSelectLane: (laneId: string) => void;
  onSelectClaim: (claim: { claimId: string; resource: string; laneId: string | null }) => void;
  sessionHref: (pathname: string, sessionId?: string) => string;
  planSteps?: PlanStepView[];
  onDelegateStep?: (stepId: string, laneId: string) => void;
  onAskLane?: (fromLaneId: string, toLaneId: string) => void;
  onSelectTunnel?: (laneId: string) => void;
  onSelectIntruder?: () => void;
}

/**
 * React shell around the imperative Three.js engine.
 *
 * WebGL is optional: when a browser or headless test cannot create a context,
 * or the operator chose the 2D/static performance mode, the component falls
 * back to a labelled chamber list rather than a blank box, so the page still
 * answers "which lanes are running" without a GPU.
 */
export function WorldScene({
  snapshot,
  selectedLaneId,
  onSelectLane,
  onSelectClaim,
  sessionHref,
  planSteps = [],
  onDelegateStep,
  onAskLane,
  onSelectTunnel,
  onSelectIntruder,
}: WorldSceneProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const engineRef = useRef<WorldEngine | null>(null);
  const callbacksRef = useRef({
    onSelectLane,
    onSelectClaim,
    onAskLane,
    onSelectTunnel,
    onSelectIntruder,
  });
  const [hover, setHover] = useState<string | null>(null);
  const [nearLaneId, setNearLaneId] = useState<string | null>(null);
  const [followId, setFollowId] = useState("");
  const [engineError, setEngineError] = useState<string | null>(null);
  // Drives the pressed button; the engine owns the camera itself.
  const [cameraMode, setCameraMode] = useState<CameraMode>("3d");
  // Season and time of day persist per browser; "auto" cycles them.
  const [storedSeason, setStoredSeason] = useLocalStorage("openburrow.world.season");
  const [storedTime, setStoredTime] = useLocalStorage("openburrow.world.time");
  const seasonMode = (SEASON_OPTIONS.some((o) => o.id === storedSeason) ? storedSeason : "auto") as SeasonMode;
  const timeMode = (TIME_OPTIONS.some((o) => o.id === storedTime) ? storedTime : "auto") as TimeOfDay;
  const [liveSeason, setLiveSeason] = useState<Season>("spring");
  const { preferences } = usePreferences();
  const use3d = preferences.performance === "3d" && !preferences.reducedMotion;

  useEffect(() => {
    callbacksRef.current = {
      onSelectLane,
      onSelectClaim,
      onAskLane,
      onSelectTunnel,
      onSelectIntruder,
    };
  }, [onSelectLane, onSelectClaim, onAskLane, onSelectTunnel, onSelectIntruder]);

  useEffect(() => {
    if (!use3d) return;
    const container = containerRef.current;
    if (!container) return;
    let cancelled = false;
    let engine: WorldEngine | null = null;
    try {
      engine = new WorldEngine(container, {
        onSelectLane: (laneId) => callbacksRef.current.onSelectLane(laneId),
        onSelectClaim: (claim) => callbacksRef.current.onSelectClaim(claim),
        onHover: (info) => setHover(info),
        onNearLane: (laneId) => setNearLaneId(laneId),
        onFollowLane: (laneId) => setFollowId(laneId),
        onAskLane: (from, to) => callbacksRef.current.onAskLane?.(from, to),
        onSelectTunnel: (laneId) => callbacksRef.current.onSelectTunnel?.(laneId),
        onSelectIntruder: () => callbacksRef.current.onSelectIntruder?.(),
        onEnvironmentChange: (environment) => setLiveSeason(environment.season),
      });
      engineRef.current = engine;
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : "WebGL is unavailable";
      // Deferred out of the effect body: the renderer throws synchronously, and
      // reporting it on the next microtask avoids a cascading render while still
      // surfacing the failure instead of an empty box.
      queueMicrotask(() => {
        if (!cancelled) setEngineError(message);
      });
    }
    return () => {
      cancelled = true;
      engineRef.current = null;
      engine?.dispose();
    };
  }, [use3d]);

  useEffect(() => {
    engineRef.current?.sync(snapshot);
  }, [snapshot, use3d]);

  useEffect(() => {
    engineRef.current?.setSelectedLane(selectedLaneId);
  }, [selectedLaneId]);

  useEffect(() => {
    engineRef.current?.setSeason(seasonMode);
    engineRef.current?.setTimeOfDay(timeMode);
  }, [seasonMode, timeMode, use3d]);

  // Arrow keys switch agent while riding along (first or third person).
  const ridingAlong = cameraMode === "eyes" || cameraMode === "follow";
  const lanes = snapshot.lanes;
  useEffect(() => {
    if (!ridingAlong) return;
    const onKey = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      if (target && /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName)) return;
      if (lanes.length === 0 || (event.key !== "ArrowLeft" && event.key !== "ArrowRight")) return;
      event.preventDefault();
      const index = Math.max(0, lanes.findIndex((lane) => lane.id === followId));
      const step = event.key === "ArrowRight" ? 1 : -1;
      const next = lanes[(index + step + lanes.length) % lanes.length];
      if (next) engineRef.current?.followLane(next.id);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [ridingAlong, lanes, followId]);

  const roster = (
    <div className="block-tile p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <p className="text-sm font-medium">{engineError ? "3D view unavailable" : "2D roster mode"}</p>
          <p className="mt-0.5 text-xs text-muted-foreground">
            {engineError
              ? `${engineError}. The lane roster is shown instead; every control still talks to the same daemon.`
              : preferences.reducedMotion
                ? "Reduced motion is on, so the animated voxel scene is paused. Every lane control still works."
                : "World rendering is set to roster mode in Preferences. Switch to 3D to see the voxel island."}
          </p>
        </div>
        {snapshot.lanes.length > 0 ? (
          <Button
            variant="outline"
            size="sm"
            onClick={() => {
              const first = snapshot.lanes[0];
              if (first) onSelectLane(first.id);
            }}
          >
            Select first lane
          </Button>
        ) : null}
      </div>
      <div className="mt-4 grid gap-2 sm:grid-cols-2 xl:grid-cols-3">
        {snapshot.lanes.map((lane) => (
          <button
            key={lane.id}
            type="button"
            onClick={() => onSelectLane(lane.id)}
            className="rounded-xl bg-muted/45 p-3 text-left hover:border-ring"
            aria-label={`${lane.name} ${lane.harness} ${lane.status}`}
          >
            <div className="flex items-center justify-between gap-2">
              <span className="truncate text-sm font-medium">{lane.name}</span>
              <StatusBadge tone={LANE_TONES[lane.status]} label={LANE_LABELS[lane.status]} />
            </div>
            <div className="mt-1.5 flex items-center justify-between gap-2 text-xs text-muted-foreground">
              <HarnessBadge harness={lane.harness} />
            </div>
            {lane.claims.length > 0 ? (
              <p className="mt-2 truncate font-mono text-xs text-muted-foreground">
                claims: {lane.claims.join(", ")}
              </p>
            ) : null}
          </button>
        ))}
      </div>
      {snapshot.lanes.length === 0 ? (
        <p className="mt-3 text-xs text-muted-foreground">
          No running lanes. Start one from the{" "}
          <Link href={sessionHref("/sessions")} className="text-state-working hover:underline">
            session page
          </Link>
          .
        </p>
      ) : null}
    </div>
  );

  if (engineError || !use3d) {
    return roster;
  }

  const handleDrop = (event: React.DragEvent<HTMLDivElement>) => {
    event.preventDefault();
    const stepId = event.dataTransfer.getData("application/x-openburrow-step");
    if (!stepId) return;
    const laneId = engineRef.current?.laneAtClientPoint(event.clientX, event.clientY);
    if (laneId) onDelegateStep?.(stepId, laneId);
  };

  const nearLane = nearLaneId ? snapshot.lanes.find((lane) => lane.id === nearLaneId) : undefined;
  const riding = cameraMode === "eyes" || cameraMode === "follow";
  const ridingIndex = Math.max(0, snapshot.lanes.findIndex((lane) => lane.id === followId));
  const ridingLane = riding && followId ? snapshot.lanes[ridingIndex] : undefined;
  const ridingEvents = ridingLane
    ? snapshot.events
        .filter((event) => event.lane_id === ridingLane.id || event.payload?.recipient === ridingLane.id)
        .sort((a, b) => b.seq - a.seq)
        .slice(0, 4)
    : [];
  const cycleLane = (step: number) => {
    const count = snapshot.lanes.length;
    if (count === 0) return;
    const next = snapshot.lanes[(ridingIndex + step + count) % count];
    if (next) engineRef.current?.followLane(next.id);
  };
  const hint =
    cameraMode === "walk"
      ? "WASD to walk · Shift to run · Space to jump · drag to look"
      : riding
        ? "Drag to look around · arrows switch agent"
      : cameraMode === "top"
      ? "Drag to pan · scroll to zoom · right-drag to rotate"
      : cameraMode === "side"
        ? "Drag to turn · scroll to zoom · right-drag to pan"
        : "Drag to orbit · scroll to zoom · right-drag to pan";

  return (
    <div
      className="relative h-[calc(100vh-15rem)] min-h-[520px] w-full overflow-hidden block-tile bg-[#f7c6b0]"
      onDragOver={(event) => {
        if (event.dataTransfer.types.includes("application/x-openburrow-step")) {
          event.preventDefault();
          event.dataTransfer.dropEffect = "move";
        }
      }}
      onDrop={handleDrop}
    >
      <div ref={containerRef} className="absolute inset-0" />

      {ridingLane ? (
        <div className="absolute bottom-3 left-1/2 z-20 w-[min(30rem,calc(100%-1.5rem))] -translate-x-1/2">
          <div className="map-panel p-3">
            <div className="flex items-center gap-2">
              <button
                type="button"
                aria-label="Previous agent"
                onClick={() => cycleLane(-1)}
                className="grid size-8 place-items-center rounded-full hover:bg-muted"
              >
                <ChevronLeft className="size-4" />
              </button>
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-2">
                  <HarnessBadge harness={ridingLane.harness} />
                  <span className="truncate font-display text-base font-bold">{ridingLane.name}</span>
                  <span className="ml-auto rounded-full bg-accent px-2 py-0.5 text-xs font-semibold text-accent-foreground">
                    {ridingLane.status.replace(/_/g, " ")}
                  </span>
                </div>
                <p className="mt-0.5 text-xs text-muted-foreground">
                  {cameraMode === "eyes" ? "Seeing through its eyes" : "Following"} · agent {ridingIndex + 1} of{" "}
                  {snapshot.lanes.length}
                  {ridingLane.claims?.length ? ` · editing ${ridingLane.claims.join(", ")}` : ""}
                </p>
              </div>
              <button
                type="button"
                aria-label="Next agent"
                onClick={() => cycleLane(1)}
                className="grid size-8 place-items-center rounded-full hover:bg-muted"
              >
                <ChevronRight className="size-4" />
              </button>
            </div>
            {ridingEvents.length > 0 ? (
              <ul className="mt-2 space-y-1 border-t-2 border-block-edge pt-2">
                {ridingEvents.map((event) => (
                  <li key={event.id} className="flex gap-2 text-xs">
                    <span className="shrink-0 font-mono text-muted-foreground">{event.event_type}</span>
                    <span className="truncate">{event.summary}</span>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="mt-2 border-t-2 border-block-edge pt-2 text-xs text-muted-foreground">
                No bus events from this agent yet.
              </p>
            )}
          </div>
        </div>
      ) : null}

      {cameraMode === "walk" && nearLane ? (
        <div className="pointer-events-none absolute bottom-24 left-1/2 z-10 -translate-x-1/2">
          <div className="map-chip gap-2 px-4 py-2 text-sm">
            <kbd className="rounded-md border-2 border-block-edge bg-card px-1.5 font-display text-xs font-bold">E</kbd>
            Talk to <b>{nearLane.name}</b>
          </div>
        </div>
      ) : null}

      <div className="pointer-events-none absolute left-3 top-3 z-10 flex max-w-[70%] flex-wrap items-center gap-2">
        <span className="map-chip pointer-events-auto">
          <Compass className="size-3.5 text-primary" />
          {snapshot.lanes.length} agent{snapshot.lanes.length === 1 ? "" : "s"} live
        </span>
        {snapshot.demo ? <span className="map-chip pointer-events-auto text-governance">Demo session</span> : null}
        {snapshot.lanes.length > 1 ? (
          <span className="map-chip pointer-events-auto hidden text-muted-foreground md:inline-flex">
            Drag one character onto another to ask
          </span>
        ) : null}
      </div>

      {/* Map controls, Google-Maps style: view switch top-right, zoom stack below. */}
      <div className="absolute right-3 top-3 z-10 flex flex-col items-end gap-2">
        <div role="group" aria-label="Camera view" className="map-panel flex p-1">
          {CAMERA_MODES.map((mode) => (
            <button
              key={mode.id}
              type="button"
              aria-pressed={cameraMode === mode.id}
              title={mode.title}
              onClick={() => {
                setCameraMode(mode.id);
                engineRef.current?.setCameraMode(mode.id);
              }}
              className={cn(
                "flex items-center gap-1.5 rounded-full px-2.5 py-1.5 text-xs font-semibold transition-colors",
                cameraMode === mode.id
                  ? "bg-primary text-primary-foreground"
                  : "text-muted-foreground hover:bg-muted hover:text-foreground",
              )}
            >
              <mode.icon className="size-3.5" />
              {mode.label}
            </button>
          ))}
        </div>
        <div className="map-panel flex flex-col overflow-hidden">
          <button
            type="button"
            aria-label="Zoom in"
            title="Zoom in"
            onClick={() => engineRef.current?.zoomBy(0.75)}
            className="flex size-9 items-center justify-center text-foreground hover:bg-muted"
          >
            <Plus className="size-4" />
          </button>
          <span className="mx-2 h-px bg-border" />
          <button
            type="button"
            aria-label="Zoom out"
            title="Zoom out"
            onClick={() => engineRef.current?.zoomBy(1.33)}
            className="flex size-9 items-center justify-center text-foreground hover:bg-muted"
          >
            <Minus className="size-4" />
          </button>
        </div>
        <button
          type="button"
          aria-label="Reset view"
          title="Reset view"
          onClick={() => engineRef.current?.resetCamera()}
          className="map-panel flex size-9 items-center justify-center text-foreground hover:bg-muted"
        >
          <LocateFixed className="size-4" />
        </button>
      </div>

      {/* Season and time of day, bottom-right above the hint. */}
      <div className={cn("absolute bottom-12 right-3 z-10 flex flex-col items-end gap-2", riding && "hidden")}>
        <div role="group" aria-label="Season" className="map-panel flex p-1">
          {SEASON_OPTIONS.map((option) => {
            const active = seasonMode === option.id;
            return (
              <button
                key={option.id}
                type="button"
                aria-pressed={active}
                title={option.id === "auto" ? `Cycle seasons (now ${liveSeason})` : option.label}
                onClick={() => setStoredSeason(option.id)}
                className={cn(
                  "flex items-center gap-1.5 rounded-full px-2.5 py-1.5 text-xs font-semibold transition-colors",
                  active ? "bg-primary text-primary-foreground" : "text-muted-foreground hover:bg-muted hover:text-foreground",
                )}
              >
                <option.icon className="size-3.5" />
                <span className="hidden xl:inline">{option.label}</span>
              </button>
            );
          })}
        </div>
        <div role="group" aria-label="Time of day" className="map-panel flex p-1">
          {TIME_OPTIONS.map((option) => {
            const active = timeMode === option.id;
            return (
              <button
                key={option.id}
                type="button"
                aria-pressed={active}
                title={option.label}
                onClick={() => setStoredTime(option.id)}
                className={cn(
                  "flex items-center gap-1.5 rounded-full px-2.5 py-1.5 text-xs font-semibold transition-colors",
                  active ? "bg-primary text-primary-foreground" : "text-muted-foreground hover:bg-muted hover:text-foreground",
                )}
              >
                <option.icon className="size-3.5" />
                <span className="hidden xl:inline">{option.label}</span>
              </button>
            );
          })}
        </div>
      </div>

      {planSteps.length > 0 && !riding ? (
        <div className="map-panel absolute bottom-12 left-3 z-10 max-w-[min(22rem,70%)] p-2.5">
          <p className="mb-1.5 text-xs font-medium text-muted-foreground">
            Drag a plan step onto a lane to delegate
          </p>
          <div className="scrollbar-slim flex max-h-16 flex-wrap gap-1.5 overflow-y-auto">
            {planSteps.slice(0, 8).map((step) => (
              <div
                key={step.id}
                draggable={!snapshot.demo}
                onDragStart={(event) => {
                  event.dataTransfer.setData("application/x-openburrow-step", step.id);
                  event.dataTransfer.effectAllowed = "move";
                }}
                title={snapshot.demo ? "Demo session is read-only" : `Drag ${step.title} onto a lane`}
                className={cn(
                  "flex max-w-56 items-center gap-1 rounded-xl bg-muted/45 px-1.5 py-1 text-xs",
                  snapshot.demo ? "opacity-60" : "cursor-grab active:cursor-grabbing",
                )}
              >
                <GripVertical className="size-3 shrink-0 text-muted-foreground" />
                <span className="truncate">{step.title}</span>
                <span className="ml-1 shrink-0 text-[11.5px] text-muted-foreground">{step.status}</span>
              </div>
            ))}
          </div>
        </div>
      ) : null}

      {hover ? (
        <div className="map-chip pointer-events-none absolute bottom-3 left-3 z-10 font-mono text-xs">
          {hover}
        </div>
      ) : null}

      <div className="map-chip pointer-events-none absolute bottom-3 right-3 z-10 hidden text-muted-foreground sm:inline-flex">
        {hint}
      </div>
    </div>
  );
}

const SEASON_OPTIONS: Array<{ id: SeasonMode; label: string; icon: React.ComponentType<{ className?: string }> }> = [
  { id: "auto", label: "Cycle", icon: RefreshCw },
  { id: "spring", label: "Spring", icon: Flower2 },
  { id: "summer", label: "Summer", icon: TreeDeciduous },
  { id: "autumn", label: "Autumn", icon: Leaf },
  { id: "winter", label: "Winter", icon: Snowflake },
];

const TIME_OPTIONS: Array<{ id: TimeOfDay; label: string; icon: React.ComponentType<{ className?: string }> }> = [
  { id: "auto", label: "Day cycle", icon: CloudSun },
  { id: "day", label: "Day", icon: Sun },
  { id: "sunset", label: "Sunset", icon: Sunset },
  { id: "night", label: "Night", icon: Moon },
];

const CAMERA_MODES: Array<{
  id: CameraMode;
  label: string;
  title: string;
  icon: React.ComponentType<{ className?: string }>;
}> = [
  { id: "3d", label: "3D", title: "Free 3D view", icon: Box },
  { id: "top", label: "Map", title: "Top-down map", icon: MapIcon },
  { id: "side", label: "Side", title: "Side view", icon: Mountain },
  { id: "walk", label: "Explore", title: "Walk the grove yourself (WASD)", icon: Footprints },
  { id: "eyes", label: "Agent eyes", title: "First person: see the world as the selected agent", icon: Eye },
  { id: "follow", label: "Follow", title: "Third person: ride behind the selected agent", icon: Video },
];
