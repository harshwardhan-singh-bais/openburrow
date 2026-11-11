"use client";

import { useMemo, useState } from "react";
import { CheckCircle2, CircleAlert, Send, Ship } from "lucide-react";

import { HarnessBadge } from "@/components/harness-badge";
import { SessionPage } from "@/components/session-page";
import { useSession } from "@/components/session-provider";
import { StatusBadge } from "@/components/status-badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Label, Textarea } from "@/components/ui/input";
import { EmptyState, LoadingState } from "@/components/ui/states";
import { ApiError, sessions as sessionsApi } from "@/lib/api";
import { demoSnapshot } from "@/lib/demo-session";
import { STEP_TONES } from "@/lib/format";
import { usePoll } from "@/lib/use-poll";
import { claimConflicts } from "@/lib/world/voxel";
import type { StepStatus } from "@/types/openburrow";

export default function ShipPage() {
  const { activeSessionId, activeSession, demo, snapshot, refreshSnapshot } = useSession();
  const fixture = useMemo(() => demoSnapshot(), []);
  const live = !demo && Boolean(activeSessionId);
  const planState = usePoll((signal) => sessionsApi.plan(activeSessionId, signal), {
    intervalMs: 3000,
    enabled: live,
  });
  const gitState = usePoll((signal) => sessionsApi.git(activeSessionId, signal), {
    intervalMs: 8000,
    enabled: live,
  });
  const plan = demo ? fixture.plan : planState.data;
  const steps = plan?.steps ?? [];
  const conflicts = useMemo(() => claimConflicts(snapshot.claims), [snapshot.claims]);
  const pendingApprovals = snapshot.approvals.filter((approval) => approval.status === "pending");
  const blockingTasks = snapshot.tasks.filter(
    (task) => task.state === "input_required" || task.state === "auth_required",
  );
  const activeLanes = snapshot.lanes.filter(
    (lane) => !["stopped", "crashed", "done", "failed"].includes(String(lane.status)),
  );
  const incompleteSteps = steps.filter((step) => step.status !== "done" && step.status !== "skipped");
  const dirtyWorktrees = demo
    ? []
    : (gitState.data?.lanes ?? []).filter((lane) => lane.status.length > 0);

  const gates = [
    {
      ok: pendingApprovals.length === 0,
      title: "No pending approvals",
      detail:
        pendingApprovals.length === 0
          ? "Every human gate is resolved."
          : `${pendingApprovals.length} approval(s) still waiting.`,
    },
    {
      ok: blockingTasks.length === 0,
      title: "No blocking tasks",
      detail:
        blockingTasks.length === 0
          ? "No task is waiting for input or authorization."
          : `${blockingTasks.length} task(s) need input or auth.`,
    },
    {
      ok: conflicts.length === 0,
      title: "No claim collisions",
      detail:
        conflicts.length === 0
          ? "Active claims do not overlap."
          : `${conflicts.length} claim pair(s) overlap.`,
    },
    {
      ok: incompleteSteps.length === 0,
      title: "Plan steps complete",
      detail:
        incompleteSteps.length === 0
          ? `${steps.length} step(s) done or skipped.`
          : `${incompleteSteps.length} of ${steps.length} steps open.`,
    },
    {
      ok: activeLanes.length === 0 || demo,
      title: "Lanes settled",
      detail:
        activeLanes.length === 0
          ? "No lane is still working."
          : `${activeLanes.length} lane(s) still active: ${activeLanes.map((lane) => lane.name).join(", ")}.`,
    },
    {
      ok: dirtyWorktrees.length === 0,
      title: "Worktrees clean",
      detail:
        dirtyWorktrees.length === 0
          ? "No uncommitted changes reported in lane worktrees."
          : `${dirtyWorktrees.length} worktree(s) have uncommitted changes.`,
    },
  ];
  const ready = gates.every((gate) => gate.ok);

  const [reviewer, setReviewer] = useState("");
  const [stepId, setStepId] = useState("");
  const [decision, setDecision] = useState<"accept" | "reject" | "counter">("accept");
  const [requestedChange, setRequestedChange] = useState("");
  const [summary, setSummary] = useState("");
  const [confirmClose, setConfirmClose] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [message, setMessage] = useState("");
  const [error, setError] = useState<ApiError | null>(null);

  const run = async (key: string, action: () => Promise<unknown>, okMessage: string) => {
    setBusy(key);
    setError(null);
    setMessage("");
    try {
      await action();
      setMessage(okMessage);
      planState.refresh();
      gitState.refresh();
      refreshSnapshot();
    } catch (cause) {
      setError(
        cause instanceof ApiError
          ? cause
          : new ApiError({ code: "openburrow.web.action_failed", message: String(cause) }, 0),
      );
    } finally {
      setBusy(null);
    }
  };

  const stepChoices = steps.length > 0 ? steps : [];
  const selectedStep = stepId || stepChoices[0]?.id || "";
  const reviewerLane = snapshot.lanes.find((lane) => lane.id === reviewer) ?? snapshot.lanes[0];
  const chosenReviewer = reviewer || snapshot.lanes[0]?.id || "";

  const requestReview = () => {
    if (!selectedStep || !chosenReviewer) return;
    void run(
      "review",
      () =>
        sessionsApi.requestReview(activeSessionId, {
          reviewer: chosenReviewer,
          step: selectedStep,
          decision,
          requested_change: requestedChange.trim(),
        }),
      "Review exchange recorded on the bus.",
    );
  };

  const closeSession = () => {
    void run(
      "close",
      () => sessionsApi.close(activeSessionId, { summary: summary.trim(), reason: "shipped from dashboard" }),
      "Session closed and the replay bundle was flushed.",
    );
    setConfirmClose(false);
  };

  return (
    <SessionPage
      title="Review and Ship"
      description="The last mile: check every ship gate from live state, record the review exchange, and close the session to flush its replay bundle."
      actions={
        <Button
          variant="outline"
          size="sm"
          onClick={() => {
            planState.refresh();
            gitState.refresh();
            refreshSnapshot();
          }}
        >
          Refresh
        </Button>
      }
    >
      {demo ? (
        <div className="rounded-lg border border-state-governance/40 bg-state-governance/10 px-3 py-2 text-xs text-state-governance">
          Demo fixture is read-only. Review and close actions are disabled.
        </div>
      ) : null}
      {message ? (
        <div className="rounded-lg border border-state-done/40 bg-state-done/10 px-3 py-2 text-xs text-state-done">
          {message}
        </div>
      ) : null}
      {error ? (
        <div className="rounded-lg border border-state-failed/40 bg-state-failed/10 px-3 py-2 text-xs text-state-failed">
          {error.code}: {error.message}
        </div>
      ) : null}

      {live && planState.loading && !plan ? (
        <LoadingState label="Checking ship gates…" />
      ) : (
        <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_minmax(0,24rem)]">
          <div className="space-y-8">
            <Card className={ready ? "border-state-done/50" : "border-state-blocked/50"}>
              <CardHeader>
                <CardTitle className="flex items-center gap-2">
                  <Ship className="size-4" />
                  {ready ? "Ready to ship" : "Not ready yet"}
                </CardTitle>
                <CardDescription>
                  Gates are recomputed from the live snapshot; a stale view can lag the bus by a poll interval.
                </CardDescription>
              </CardHeader>
              <CardContent>
                <ul className="space-y-2">
                  {gates.map((gate) => (
                    <li key={gate.title} className="flex items-start gap-2 rounded-lg border border-border p-2 text-xs">
                      {gate.ok ? (
                        <CheckCircle2 className="mt-0.5 size-4 shrink-0 text-state-done" />
                      ) : (
                        <CircleAlert className="mt-0.5 size-4 shrink-0 text-state-blocked" />
                      )}
                      <span>
                        <span className="block font-medium">{gate.title}</span>
                        <span className="text-xs text-muted-foreground">{gate.detail}</span>
                      </span>
                    </li>
                  ))}
                </ul>
              </CardContent>
            </Card>

            <Card>
              <CardHeader>
                <CardTitle>Plan steps for review</CardTitle>
                <CardDescription>Every step, its status, owner, and target paths.</CardDescription>
              </CardHeader>
              <CardContent>
                {steps.length === 0 ? (
                  <EmptyState title="No plan" description="Generate a plan before shipping." />
                ) : (
                  <ul className="space-y-2">
                    {steps.map((step) => {
                      const owner = snapshot.lanes.find((lane) => lane.id === step.owner_lane);
                      return (
                        <li
                          key={step.id}
                          className={`rounded-lg border p-2 text-xs ${
                            selectedStep === step.id ? "border-ring bg-accent/10" : "border-border"
                          }`}
                        >
                          <button
                            type="button"
                            className="flex w-full items-start gap-2 text-left"
                            onClick={() => setStepId(step.id)}
                          >
                            <span className="mt-0.5 font-mono text-[11.5px] text-muted-foreground">
                              {step.order ?? 1}
                            </span>
                            <span className="min-w-0 flex-1">
                              <span className="block font-medium">{step.title}</span>
                              <span className="mt-1 flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                                <StatusBadge
                                  tone={STEP_TONES[step.status as StepStatus] ?? "idle"}
                                  label={step.status}
                                />
                                {owner ? (
                                  <span className="inline-flex items-center gap-1">
                                    <HarnessBadge harness={owner.harness} showLabel={false} />
                                    {owner.name}
                                  </span>
                                ) : (
                                  <span>unowned</span>
                                )}
                                {(step.target_paths ?? []).map((path) => (
                                  <span key={path} className="font-mono">
                                    {path}
                                  </span>
                                ))}
                              </span>
                            </span>
                          </button>
                          {!demo && step.status !== "done" ? (
                            <div className="mt-1.5 flex gap-1.5">
                              <Button
                                size="sm"
                                variant="outline"
                                disabled={busy !== null}
                                onClick={() =>
                                  void run(
                                    `take:${step.id}`,
                                    () =>
                                      sessionsApi.takeStep(
                                        activeSessionId,
                                        step.id,
                                        snapshot.lanes[0]?.id ?? "",
                                      ),
                                    "Step claimed by the first lane.",
                                  )
                                }
                              >
                                Claim step
                              </Button>
                              <Button
                                size="sm"
                                variant="ghost"
                                disabled={busy !== null}
                                onClick={() =>
                                  void run(
                                    `remove:${step.id}`,
                                    () => sessionsApi.removePlanStep(activeSessionId, step.id),
                                    "Step removed from the plan.",
                                  )
                                }
                              >
                                Remove
                              </Button>
                            </div>
                          ) : null}
                        </li>
                      );
                    })}
                  </ul>
                )}
              </CardContent>
            </Card>
          </div>

          <div className="space-y-8">
            <Card>
              <CardHeader>
                <CardTitle className="flex items-center gap-2">
                  <Send className="size-4" /> Record review
                </CardTitle>
                <CardDescription>
                  {reviewerLane
                    ? `Reviewer lane: ${reviewerLane.name}`
                    : "No lane available to review."}
                </CardDescription>
              </CardHeader>
              <CardContent className="space-y-3">
                <div className="space-y-1">
                  <Label htmlFor="ship-reviewer">Reviewer lane</Label>
                  <select
                    id="ship-reviewer"
                    value={chosenReviewer}
                    onChange={(event) => setReviewer(event.target.value)}
                    className="h-8 w-full rounded-lg border bg-transparent px-2 text-sm"
                    disabled={demo || snapshot.lanes.length === 0}
                  >
                    {snapshot.lanes.map((lane) => (
                      <option key={lane.id} value={lane.id}>
                        {lane.name} ({lane.harness})
                      </option>
                    ))}
                  </select>
                </div>
                <div className="space-y-1">
                  <Label htmlFor="ship-decision">Decision</Label>
                  <select
                    id="ship-decision"
                    value={decision}
                    onChange={(event) =>
                      setDecision(event.target.value as "accept" | "reject" | "counter")
                    }
                    className="h-8 w-full rounded-lg border bg-transparent px-2 text-sm"
                    disabled={demo}
                  >
                    <option value="accept">Accept</option>
                    <option value="reject">Reject</option>
                    <option value="counter">Counter / request change</option>
                  </select>
                </div>
                <div className="space-y-1">
                  <Label htmlFor="ship-change">Requested change</Label>
                  <Textarea
                    id="ship-change"
                    value={requestedChange}
                    onChange={(event) => setRequestedChange(event.target.value)}
                    placeholder="Only needed for reject or counter."
                    disabled={demo}
                  />
                </div>
                <Button
                  size="sm"
                  disabled={demo || busy !== null || !selectedStep || !chosenReviewer}
                  onClick={requestReview}
                >
                  {busy === "review" ? "Recording…" : "Request review"}
                </Button>
              </CardContent>
            </Card>

            <Card>
              <CardHeader>
                <CardTitle>Close session</CardTitle>
                <CardDescription>
                  Closing flushes the replay bundle and makes the session read-only. This cannot be undone from the dashboard.
                </CardDescription>
              </CardHeader>
              <CardContent className="space-y-3">
                <div className="space-y-1">
                  <Label htmlFor="ship-summary">Closing summary</Label>
                  <Textarea
                    id="ship-summary"
                    value={summary}
                    onChange={(event) => setSummary(event.target.value)}
                    placeholder={`What shipped in ${activeSession?.name ?? "this session"}`}
                    disabled={demo}
                  />
                </div>
                {confirmClose ? (
                  <div className="space-y-2 rounded-lg border border-state-blocked/50 bg-state-blocked/10 p-2 text-xs">
                    <p>Confirm closing {activeSession?.name ?? activeSessionId}?</p>
                    <div className="flex gap-2">
                      <Button size="sm" variant="outline" onClick={() => setConfirmClose(false)}>
                        Cancel
                      </Button>
                      <Button size="sm" disabled={busy !== null} onClick={closeSession}>
                        {busy === "close" ? "Closing…" : "Yes, close session"}
                      </Button>
                    </div>
                  </div>
                ) : (
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={demo || busy !== null || activeSession?.status === "completed"}
                    onClick={() => setConfirmClose(true)}
                  >
                    {activeSession?.status === "completed" ? "Already closed" : "Close session…"}
                  </Button>
                )}
              </CardContent>
            </Card>
          </div>
        </div>
      )}
    </SessionPage>
  );
}
