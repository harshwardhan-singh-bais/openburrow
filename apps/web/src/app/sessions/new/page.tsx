"use client";

import { useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { Plus, Sparkles, Trash2 } from "lucide-react";

import { HarnessBadge } from "@/components/harness-badge";
import { useSession } from "@/components/session-provider";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { ApiError, adapters, sessions as sessionsApi } from "@/lib/api";
import { usePoll } from "@/lib/use-poll";

// No role field: every agent starts blank and does what the humans ask in chat.
interface LaneDraft {
  id: number;
  name: string;
  harness: string;
  claims: string;
}

const TEMPLATES: Array<{
  id: string;
  name: string;
  description: string;
  lanes: Omit<LaneDraft, "id">[];
}> = [
  {
    id: "solo",
    name: "One agent",
    description: "Your agent in the room. Others join with theirs.",
    lanes: [{ name: "agent-1", harness: "claude-code", claims: "" }],
  },
  {
    id: "pair",
    name: "Two agents",
    description: "Two agents chatting in one room. Tell them what to do.",
    lanes: [
      { name: "agent-1", harness: "claude-code", claims: "" },
      { name: "agent-2", harness: "codex", claims: "" },
    ],
  },
  {
    id: "trio",
    name: "Three agents",
    description: "Three agents in one room. They organise only if you ask them to.",
    lanes: [
      { name: "agent-1", harness: "claude-code", claims: "" },
      { name: "agent-2", harness: "codex", claims: "" },
      { name: "agent-3", harness: "gemini", claims: "" },
    ],
  },
];

export default function NewTaskPage() {
  const router = useRouter();
  const {
    demo,
    exitDemo,
    enterDemo,
    daemonStatus,
    daemonError,
    selectSession,
    refreshDaemon,
  } = useSession();
  const adapterState = usePoll((signal) => adapters.list(signal), {
    intervalMs: 30_000,
    enabled: daemonStatus !== null || true,
  });
  const adapterNames = useMemo(
    () => (adapterState.data ?? []).map((adapter) => adapter.name),
    [adapterState.data],
  );
  const availableNames = useMemo(
    () =>
      (adapterState.data ?? [])
        .filter((adapter) => adapter.available)
        .map((adapter) => adapter.name),
    [adapterState.data],
  );

  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [owner, setOwner] = useState("");
  const [lanes, setLanes] = useState<LaneDraft[]>([
    { id: 1, name: "agent-1", harness: "mock", claims: "" },
  ]);
  const [nextId, setNextId] = useState(2);
  const [template, setTemplate] = useState("solo");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const harnessChoices = useMemo(() => {
    const list = adapterNames.length > 0 ? adapterNames : ["mock"];
    return list.includes("mock") ? list : ["mock", ...list];
  }, [adapterNames]);

  const applyTemplate = (templateId: string) => {
    const chosen = TEMPLATES.find((item) => item.id === templateId);
    if (!chosen) return;
    setTemplate(templateId);
    setLanes(
      chosen.lanes.map((lane, index) => ({
        ...lane,
        id: index + 1,
        harness: harnessChoices.includes(lane.harness)
          ? lane.harness
          : (availableNames[0] ?? harnessChoices[0] ?? "mock"),
      })),
    );
    setNextId(chosen.lanes.length + 1);
  };

  const updateLane = (id: number, patch: Partial<LaneDraft>) => {
    setLanes((current) => current.map((lane) => (lane.id === id ? { ...lane, ...patch } : lane)));
  };

  const submit = async () => {
    if (!name.trim() || !description.trim()) {
      setError("Give the task a name and a description before starting.");
      return;
    }
    if (lanes.length === 0) {
      setError("Add at least one lane, or the session will have nobody to do the work.");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const session = await sessionsApi.create({
        name: name.trim(),
        description: description.trim(),
        owner: owner.trim(),
        lanes: lanes.map((lane) => ({
          name: lane.name.trim() || "lane",
          harness: lane.harness,
          claims: lane.claims
            .split(",")
            .map((item) => item.trim())
            .filter(Boolean),
        })),
      });
      selectSession(session.id);
      router.push(`/world?session=${encodeURIComponent(session.id)}`);
    } catch (cause) {
      setError(cause instanceof ApiError ? cause.label : "Could not create the session.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-5">
      <div>
        <h1 className="page-title">New task</h1>
        <p className="mt-3 max-w-3xl text-base leading-relaxed text-muted-foreground">
          One goal, a set of harness lanes, one bus log. The daemon creates the branch, the lane
          worktrees, and starts each adapter.
        </p>
      </div>

      {demo ? (
        <div className="flex flex-wrap items-center gap-3 rounded-lg border border-state-governance/40 bg-state-governance/10 p-3 text-xs text-state-governance">
          <span>Demo mode is read-only. Exit demo to create a real session.</span>
          <Button variant="outline" size="sm" onClick={exitDemo}>
            Exit demo mode
          </Button>
        </div>
      ) : null}

      {!demo && daemonError && !daemonStatus ? (
        <div className="flex flex-wrap items-center gap-3 rounded-lg border border-state-failed/40 bg-state-failed/10 p-3 text-xs text-state-failed">
          <span>
            Daemon offline ({daemonError.code}). Start it with <code className="font-mono">burrow daemon start</code>.
          </span>
          <Button variant="outline" size="sm" onClick={refreshDaemon}>
            Retry
          </Button>
          <Button variant="outline" size="sm" onClick={enterDemo}>
            Open demo
          </Button>
        </div>
      ) : null}

      <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_20rem]">
        <Card>
          <CardHeader className="pb-2">
            <CardTitle>Goal</CardTitle>
          </CardHeader>
          <CardContent className="space-y-3 pt-0">
            <label className="block text-xs">
              <span className="text-muted-foreground">Task name</span>
              <input
                value={name}
                onChange={(event) => setName(event.target.value)}
                placeholder="Harden checkout pricing"
                className="mt-1 h-9 w-full rounded-lg border border-input bg-background px-2.5 text-sm outline-none focus:ring-2 focus:ring-ring"
              />
            </label>
            <label className="block text-xs">
              <span className="text-muted-foreground">Description / acceptance criteria</span>
              <textarea
                value={description}
                onChange={(event) => setDescription(event.target.value)}
                rows={4}
                placeholder="Extract the pricing boundary, add retry-safe tests, and document the checkout contract."
                className="mt-1 w-full resize-y rounded-lg border border-input bg-background px-2.5 py-2 text-sm outline-none focus:ring-2 focus:ring-ring"
              />
            </label>
            <label className="block text-xs">
              <span className="text-muted-foreground">Owner (optional)</span>
              <input
                value={owner}
                onChange={(event) => setOwner(event.target.value)}
                placeholder="operator@local"
                className="mt-1 h-9 w-full rounded-lg border border-input bg-background px-2.5 text-sm outline-none focus:ring-2 focus:ring-ring"
              />
            </label>
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="pb-2">
            <CardTitle>Templates</CardTitle>
          </CardHeader>
          <CardContent className="space-y-2 pt-0">
            {TEMPLATES.map((item) => (
              <button
                key={item.id}
                type="button"
                onClick={() => applyTemplate(item.id)}
                className={`w-full rounded-lg border p-2.5 text-left transition-colors ${
                  template === item.id
                    ? "border-ring bg-secondary/60"
                    : "border-border hover:bg-accent/60"
                }`}
              >
                <span className="block text-sm font-medium">{item.name}</span>
                <span className="mt-0.5 block text-xs text-muted-foreground">
                  {item.description}
                </span>
              </button>
            ))}
            <div className="rounded-lg border border-dashed border-border p-2.5 text-xs text-muted-foreground">
              <Sparkles className="mb-1 size-3.5 text-state-working" />
              A lane can be added or stopped later from the session. Claims are advisory: the
              collision glow warns, it does not lock.
            </div>
          </CardContent>
        </Card>
      </div>

      <Card>
        <CardHeader className="flex flex-row items-center justify-between gap-2 pb-2">
          <CardTitle>
            Lanes ({lanes.length})
          </CardTitle>
          <Button
            variant="outline"
            size="sm"
            onClick={() => {
              setLanes((current) => [
                ...current,
                {
                  id: nextId,
                  name: `lane-${nextId}`,
                  harness: availableNames[0] ?? harnessChoices[0] ?? "mock",
                  claims: "",
                },
              ]);
              setNextId((value) => value + 1);
            }}
          >
            <Plus className="size-3.5" />
            Add lane
          </Button>
        </CardHeader>
        <CardContent className="space-y-3 pt-0">
          {adapterState.data ? (
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
              <span>Available harnesses on this machine:</span>
              {(adapterState.data ?? [])
                .filter((adapter) => adapter.available)
                .map((adapter) => (
                  <HarnessBadge key={adapter.name} harness={adapter.name} />
                ))}
              {(adapterState.data ?? []).filter((adapter) => adapter.available).length === 0 ? (
                <span className="text-state-blocked">none detected — mock is still selectable</span>
              ) : null}
            </div>
          ) : null}

          <div className="space-y-2">
            {lanes.map((lane, index) => (
              <div
                key={lane.id}
                className="grid gap-2 rounded-xl bg-muted/45 p-2.5 sm:grid-cols-[1fr_1fr_1.2fr_auto]"
              >
                <label className="text-xs">
                  <span className="text-muted-foreground">Name</span>
                  <input
                    value={lane.name}
                    onChange={(event) => updateLane(lane.id, { name: event.target.value })}
                    className="mt-1 h-8 w-full rounded-lg border border-input bg-card px-2 text-xs outline-none focus:ring-2 focus:ring-ring"
                  />
                </label>
                <label className="text-xs">
                  <span className="text-muted-foreground">Harness</span>
                  <select
                    value={lane.harness}
                    onChange={(event) => updateLane(lane.id, { harness: event.target.value })}
                    className="mt-1 h-8 w-full rounded-lg border border-input bg-card px-2 text-xs outline-none focus:ring-2 focus:ring-ring"
                  >
                    {harnessChoices.map((name) => (
                      <option key={name} value={name}>
                        {name}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="text-xs">
                  <span className="text-muted-foreground">Claims (comma separated)</span>
                  <input
                    value={lane.claims}
                    onChange={(event) => updateLane(lane.id, { claims: event.target.value })}
                    placeholder="src/checkout/*"
                    className="mt-1 h-8 w-full rounded-lg border border-input bg-card px-2 font-mono text-xs outline-none focus:ring-2 focus:ring-ring"
                  />
                </label>
                <div className="flex items-end justify-end">
                  <Button
                    variant="ghost"
                    size="icon-sm"
                    aria-label={`Remove lane ${index + 1}`}
                    disabled={lanes.length <= 1}
                    onClick={() => setLanes((current) => current.filter((item) => item.id !== lane.id))}
                  >
                    <Trash2 className="size-3.5" />
                  </Button>
                </div>
              </div>
            ))}
          </div>

          {error ? (
            <p role="alert" className="rounded-lg border border-state-failed/40 bg-state-failed/10 p-2 text-xs text-state-failed">
              {error}
            </p>
          ) : null}

          <div className="flex flex-wrap items-center gap-3">
            <Button disabled={busy || demo || (!daemonStatus && Boolean(daemonError))} onClick={() => void submit()}>
              {busy ? "Creating session…" : "Create session and start lanes"}
            </Button>
            <Button asChild variant="ghost" size="sm">
              <Link href="/">Cancel</Link>
            </Button>
            <span className="text-xs text-muted-foreground">
              Creates a git branch + worktree per lane, then starts each harness through the policy
              gate.
            </span>
          </div>
        </CardContent>
      </Card>
    </div>
  );
}
