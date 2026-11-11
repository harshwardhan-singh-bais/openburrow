"use client";

import { useMemo, useState } from "react";
import Link from "next/link";
import { GitBranch, RefreshCw, Sparkles } from "lucide-react";

import { HarnessBadge } from "@/components/harness-badge";
import { SessionPage } from "@/components/session-page";
import { useSession } from "@/components/session-provider";
import { StatusBadge } from "@/components/status-badge";
import { Button } from "@/components/ui/button";
import { Input, Label } from "@/components/ui/input";
import { ApiError, sessions as sessionsApi, type PlanStepView } from "@/lib/api";
import { demoSnapshot } from "@/lib/demo-session";
import { STEP_TONES } from "@/lib/format";
import { usePoll } from "@/lib/use-poll";
import { cn } from "@/lib/utils";
import type { StepStatus } from "@/types/openburrow";

function stepTone(status: string) {
  return STEP_TONES[status as StepStatus] ?? "idle";
}

function StepRow({
  step,
  index,
  steps,
  lanesById,
  highlighted,
}: {
  step: PlanStepView;
  index: number;
  steps: PlanStepView[];
  lanesById: Map<string, { id: string; name: string; harness: string }>;
  highlighted: boolean;
}) {
  const owner = step.owner_lane ? lanesById.get(step.owner_lane) : undefined;
  const deps = (step.depends_on ?? []).map((id) => {
    const found = steps.find((item) => item.id === id);
    return found?.title ?? id.slice(-6);
  });
  return (
    <li
      id={`step-${step.id}`}
      className={cn(
        "relative block-tile p-3",
        highlighted ? "border-ring" : "border-border",
      )}
    >
      <div className="flex items-start gap-3">
        <span className="mt-0.5 flex size-6 shrink-0 items-center justify-center rounded bg-secondary font-mono text-xs text-muted-foreground">
          {step.order ?? index + 1}
        </span>
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div className="min-w-0">
              <h3 className="text-sm font-medium">{step.title}</h3>
              {step.description ? (
                <p className="mt-0.5 text-xs text-muted-foreground">{step.description}</p>
              ) : null}
            </div>
            <StatusBadge tone={stepTone(step.status)} label={step.status} />
          </div>

          <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1.5 text-xs text-muted-foreground">
            {owner ? (
              <span className="inline-flex items-center gap-1.5">
                <HarnessBadge harness={owner.harness} showLabel={false} />
                {owner.name}
              </span>
            ) : (
              <span>unowned</span>
            )}
            {step.estimated_effort ? <span>effort {step.estimated_effort}</span> : null}
            {step.target_paths && step.target_paths.length > 0 ? (
              <span className="flex flex-wrap gap-1">
                {step.target_paths.map((path) => (
                  <span
                    key={path}
                    className="rounded border border-border bg-secondary px-1.5 py-0.5 font-mono text-[11.5px]"
                  >
                    {path}
                  </span>
                ))}
              </span>
            ) : null}
          </div>

          {deps.length > 0 || (step.blocks && step.blocks.length > 0) ? (
            <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1 pt-1 text-xs text-muted-foreground">
              {deps.length > 0 ? (
                <span className="inline-flex items-center gap-1">
                  <GitBranch className="size-3" />
                  depends on:{" "}
                  {step.depends_on?.map((id, depIndex) => {
                    const title = deps[depIndex] ?? id;
                    return (
                      <a
                        key={id}
                        href={`#step-${id}`}
                        className="font-mono hover:text-foreground hover:underline"
                      >
                        {title}
                      </a>
                    );
                  })}
                </span>
              ) : null}
              {step.task_ids && step.task_ids.length > 0 ? (
                <span className="font-mono">tasks {step.task_ids.length}</span>
              ) : null}
              {step.commit_shas && step.commit_shas.length > 0 ? (
                <span className="font-mono">commits {step.commit_shas.join(", ")}</span>
              ) : null}
            </div>
          ) : null}
        </div>
      </div>
    </li>
  );
}

export default function PlanPage() {
  const {
    activeSessionId,
    snapshot,
    demo,
    refreshSnapshot,
    sessionHref,
  } = useSession();
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [highlight, setHighlight] = useState<string | null>(null);
  const [newTitle, setNewTitle] = useState("");
  const [newAfter, setNewAfter] = useState("");
  const [editStepId, setEditStepId] = useState("");
  const [assignLane, setAssignLane] = useState("");
  const [rollbackVersion, setRollbackVersion] = useState("1");
  const [diff, setDiff] = useState<Record<string, unknown> | null>(null);
  const [opBusy, setOpBusy] = useState<string | null>(null);

  const planState = usePoll((signal) => sessionsApi.plan(activeSessionId, signal), {
    intervalMs: 2000,
    enabled: !demo && Boolean(activeSessionId),
  });

  const fixture = useMemo(() => (demo ? demoSnapshot().plan : null), [demo]);
  const plan = demo ? fixture : planState.data;

  const lanesById = useMemo(
    () => new Map(snapshot.lanes.map((lane) => [lane.id, lane])),
    [snapshot.lanes],
  );
  const steps = useMemo(
    () => (plan ? [...plan.steps].sort((a, b) => (a.order ?? 0) - (b.order ?? 0)) : []),
    [plan],
  );
  const done = steps.filter((step) => step.status === "done" || step.status === "skipped").length;
  const ready = steps.filter((step) => {
    if (step.status !== "pending") return false;
    const deps = step.depends_on ?? [];
    return deps.every((id) => {
      const target = steps.find((item) => item.id === id);
      return !target || target.status === "done" || target.status === "skipped";
    });
  });

  const editStep = editStepId || steps[0]?.id || "";
  const chosenLane = assignLane || snapshot.lanes[0]?.id || "";

  const planOp = async (key: string, action: () => Promise<unknown>, okMessage: string) => {
    if (!activeSessionId || demo) return;
    setOpBusy(key);
    setError(null);
    setStatus(null);
    try {
      await action();
      setStatus(okMessage);
      planState.refresh();
      refreshSnapshot();
    } catch (cause) {
      setError(cause instanceof ApiError ? cause.label : "Plan action failed.");
    } finally {
      setOpBusy(null);
    }
  };

  const addStep = () => {
    if (!newTitle.trim()) return;
    void planOp(
      "add",
      () =>
        sessionsApi.addPlanStep(activeSessionId, {
          title: newTitle.trim(),
          after: newAfter,
        }),
      "Step added to the plan.",
    ).then(() => setNewTitle(""));
  };

  const showDiff = async () => {
    if (!activeSessionId || demo) return;
    setOpBusy("diff");
    setError(null);
    try {
      setDiff(await sessionsApi.planDiff(activeSessionId, Number(rollbackVersion) || 1));
    } catch (cause) {
      setError(cause instanceof ApiError ? cause.label : "Could not load plan diff.");
    } finally {
      setOpBusy(null);
    }
  };

  const generate = async () => {
    if (!activeSessionId || demo) return;
    setBusy(true);
    setError(null);
    setStatus(null);
    try {
      const result = await sessionsApi.generatePlan(
        activeSessionId,
        snapshot.session?.description ?? snapshot.session?.name ?? "",
      );
      setStatus(
        typeof result.reason === "string"
          ? result.reason
          : result.generated
            ? "Plan generated."
            : "No plan was generated.",
      );
      planState.refresh();
      refreshSnapshot();
    } catch (cause) {
      setError(cause instanceof ApiError ? cause.label : "Plan generation failed.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <SessionPage
      title="Plan"
      description="The dependency graph the lanes work against. Steps, owners, target paths and live state come from the daemon's Plan record."
      actions={
        <>
          {!demo ? (
            <Button variant="outline" size="sm" onClick={planState.refresh}>
              <RefreshCw className="size-3.5" />
              Refresh
            </Button>
          ) : null}
          {!demo ? (
            <Button variant="outline" size="sm" disabled={busy} onClick={() => void generate()}>
              <Sparkles className="size-3.5" />
              {busy ? "Generating…" : "Generate plan"}
            </Button>
          ) : null}
        </>
      }
    >
      {status ? (
        <p role="status" className="rounded-xl bg-muted/45 px-3 py-2 text-xs">
          {status}
        </p>
      ) : null}
      {error ? (
        <p role="alert" className="rounded-lg border border-state-failed/40 bg-state-failed/10 px-3 py-2 text-xs text-state-failed">
          {error}
        </p>
      ) : null}

      {!plan ? (
        <div className="rounded-lg border border-dashed border-border p-6 text-center">
          <p className="text-sm font-medium">No plan yet</p>
          <p className="mx-auto mt-1 max-w-xl text-xs text-muted-foreground">
            Harnesses can publish a plan through the plan translator, or you can ask the daemon to
            derive a fallback plan from the session description. Steps are what claims and handoffs
            attach to.
          </p>
          {!demo ? (
            <Button className="mt-3" size="sm" disabled={busy} onClick={() => void generate()}>
              <Sparkles className="size-3.5" />
              {busy ? "Generating…" : "Generate fallback plan"}
            </Button>
          ) : null}
        </div>
      ) : (
        <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_18rem]">
          <section className="space-y-3">
            <div className="block-tile p-6">
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div>
                  <h2 className="font-display text-xl font-bold tracking-tight">{plan.title || "Untitled plan"}</h2>
                  {plan.description ? (
                    <p className="mt-0.5 text-xs text-muted-foreground">{plan.description}</p>
                  ) : null}
                </div>
                <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                  <span className="rounded border border-border bg-secondary px-1.5 py-0.5 font-mono">
                    v{plan.version}
                  </span>
                  <span>{plan.source ?? "harness"}</span>
                  {plan.source_lane ? (
                    <span className="inline-flex items-center gap-1.5">
                      <HarnessBadge
                        harness={lanesById.get(plan.source_lane)?.harness ?? "mock"}
                        showLabel={false}
                      />
                      {lanesById.get(plan.source_lane)?.name ?? plan.source_lane.slice(-6)}
                    </span>
                  ) : null}
                </div>
              </div>
              <div className="mt-3">
                <div className="flex items-center justify-between text-xs text-muted-foreground">
                  <span>
                    {done} / {steps.length} steps done
                  </span>
                  <span>{ready.length} ready to claim</span>
                </div>
                <div className="mt-1.5 h-1.5 overflow-hidden rounded-lg bg-muted">
                  <div
                    className="h-full rounded-lg bg-state-done transition-[width]"
                    style={{ width: `${steps.length ? (done / steps.length) * 100 : 0}%` }}
                  />
                </div>
              </div>
            </div>

            <ol className="space-y-2.5">
              {steps.map((step, index) => (
                <StepRow
                  key={step.id}
                  step={step}
                  index={index}
                  steps={steps}
                  lanesById={lanesById}
                  highlighted={highlight === step.id}
                />
              ))}
            </ol>
          </section>

          <aside className="space-y-4">
            <div className="block-tile p-6">
              <p className="text-xs font-medium text-muted-foreground">
                Ready to claim ({ready.length})
              </p>
              {ready.length === 0 ? (
                <p className="mt-2 text-xs text-muted-foreground">
                  No unowned step has all dependencies satisfied.
                </p>
              ) : (
                <ul className="mt-2 space-y-2">
                  {ready.map((step) => (
                    <li key={step.id}>
                      <button
                        type="button"
                        onClick={() => {
                          setHighlight(step.id);
                          document
                            .getElementById(`step-${step.id}`)
                            ?.scrollIntoView({ behavior: "smooth", block: "center" });
                        }}
                        className="w-full rounded-xl bg-muted/45 px-3 py-2 text-left text-xs hover:bg-accent/60"
                      >
                        {step.title}
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </div>

            <div className="rounded-lg border border-dashed border-border p-3 text-xs text-muted-foreground">
              <Link href={sessionHref("/changes")} className="text-state-working hover:underline">
                Changes and claims
              </Link>{" "}
              attach to these steps. A blocked step usually means a lane is waiting on a decision or
              a claim collision.
            </div>

            {!demo ? (
              <div className="block-tile p-6 space-y-3">
                <p className="text-xs font-medium text-muted-foreground">
                  Edit plan
                </p>
                <div className="space-y-1.5">
                  <Label htmlFor="plan-new-title">New step</Label>
                  <Input
                    id="plan-new-title"
                    value={newTitle}
                    onChange={(event) => setNewTitle(event.target.value)}
                    placeholder="Add retry-safe payment tests"
                  />
                  <select
                    value={newAfter}
                    onChange={(event) => setNewAfter(event.target.value)}
                    className="h-8 w-full rounded-lg border bg-transparent px-2 text-xs"
                    aria-label="Insert after step"
                  >
                    <option value="">Append at end</option>
                    {steps.map((step) => (
                      <option key={step.id} value={step.id}>
                        after {step.title}
                      </option>
                    ))}
                  </select>
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={opBusy !== null || !newTitle.trim()}
                    onClick={addStep}
                  >
                    Add step
                  </Button>
                </div>
                <div className="space-y-1.5 pt-1">
                  <Label htmlFor="plan-edit-step">Selected step</Label>
                  <select
                    id="plan-edit-step"
                    value={editStep}
                    onChange={(event) => setEditStepId(event.target.value)}
                    className="h-8 w-full rounded-lg border bg-transparent px-2 text-xs"
                  >
                    {steps.map((step) => (
                      <option key={step.id} value={step.id}>
                        {step.title}
                      </option>
                    ))}
                  </select>
                  <select
                    value={chosenLane}
                    onChange={(event) => setAssignLane(event.target.value)}
                    className="h-8 w-full rounded-lg border bg-transparent px-2 text-xs"
                    aria-label="Assign lane"
                  >
                    {snapshot.lanes.map((lane) => (
                      <option key={lane.id} value={lane.id}>
                        {lane.name}
                      </option>
                    ))}
                  </select>
                  <div className="flex flex-wrap gap-1.5">
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={opBusy !== null || !editStep || !chosenLane}
                      onClick={() =>
                        void planOp(
                          "take",
                          () => sessionsApi.takeStep(activeSessionId, editStep, chosenLane),
                          "Step assigned to the selected lane.",
                        )
                      }
                    >
                      Assign step
                    </Button>
                    <Button
                      size="sm"
                      variant="ghost"
                      disabled={opBusy !== null || !editStep}
                      onClick={() =>
                        void planOp(
                          "remove",
                          () => sessionsApi.removePlanStep(activeSessionId, editStep),
                          "Step removed from the plan.",
                        )
                      }
                    >
                      Remove
                    </Button>
                  </div>
                </div>
                <div className="space-y-1.5 pt-1">
                  <Label htmlFor="plan-rollback">Roll back to version</Label>
                  <div className="flex gap-1.5">
                    <Input
                      id="plan-rollback"
                      value={rollbackVersion}
                      onChange={(event) => setRollbackVersion(event.target.value)}
                      className="w-16 font-mono"
                      inputMode="numeric"
                    />
                    <Button size="sm" variant="outline" disabled={opBusy !== null} onClick={() => void showDiff()}>
                      Diff
                    </Button>
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={opBusy !== null}
                      onClick={() =>
                        void planOp(
                          "rollback",
                          () =>
                            sessionsApi.rollbackPlan(activeSessionId, Number(rollbackVersion) || 1),
                          `Plan rolled back to v${rollbackVersion}.`,
                        )
                      }
                    >
                      Roll back
                    </Button>
                  </div>
                  {diff ? (
                    <pre className="max-h-40 overflow-auto rounded bg-secondary p-2 font-mono text-[11.5px]">
                      {JSON.stringify(diff, null, 2)}
                    </pre>
                  ) : null}
                </div>
              </div>
            ) : null}
          </aside>
        </div>
      )}
    </SessionPage>
  );
}
