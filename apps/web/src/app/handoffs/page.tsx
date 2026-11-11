"use client";

import { useMemo, useState } from "react";
import { RelativeTime } from "@/components/relative-time";
import { ArrowRightLeft, RefreshCw, UserRound } from "lucide-react";

import { HarnessBadge } from "@/components/harness-badge";
import { SessionPage } from "@/components/session-page";
import { useSession } from "@/components/session-provider";
import { StatusBadge } from "@/components/status-badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input, Label } from "@/components/ui/input";
import { EmptyState, LoadingState } from "@/components/ui/states";
import { ApiError, sessions as sessionsApi } from "@/lib/api";
import { demoSnapshot } from "@/lib/demo-session";
import { STEP_TONES } from "@/lib/format";
import { usePoll } from "@/lib/use-poll";
import type { StepStatus } from "@/types/openburrow";

export default function HandoffsPage() {
  const { activeSessionId, demo, snapshot, refreshSnapshot } = useSession();
  const fixture = useMemo(() => demoSnapshot(), []);
  const [stepId, setStepId] = useState("");
  const [toLane, setToLane] = useState("");
  const [fromLane, setFromLane] = useState("");
  const [note, setNote] = useState("");
  const [teammate, setTeammate] = useState("");
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [message, setMessage] = useState("");
  const [error, setError] = useState<ApiError | null>(null);

  const live = !demo && Boolean(activeSessionId);
  const planState = usePoll((signal) => sessionsApi.plan(activeSessionId, signal), {
    intervalMs: 2500,
    enabled: live,
  });
  const plan = demo ? fixture.plan : planState.data;
  const steps = plan?.steps ?? [];
  const handoffEvents = (demo ? fixture.events : snapshot.events).filter((event) =>
    event.event_type.startsWith("handoff."),
  );
  const selectedStep = steps.find((step) => step.id === stepId) ?? steps[0];
  const targetLanes = snapshot.lanes.filter((lane) => lane.id !== selectedStep?.owner_lane);

  const run = async (key: string, action: () => Promise<unknown>, okMessage: string) => {
    setBusy(key);
    setError(null);
    setMessage("");
    try {
      await action();
      setMessage(okMessage);
      planState.refresh();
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

  const selected = selectedStep?.id ?? stepId;
  const chosenTarget = toLane || targetLanes[0]?.id || "";
  const chosenSource = fromLane || selectedStep?.owner_lane || "";

  const offer = () => {
    if (!selected || !chosenTarget) return;
    void run(
      "offer",
      () =>
        sessionsApi.offerHandoff(activeSessionId, {
          step: selected,
          from_lane: chosenSource,
          to_lane: chosenTarget,
          note: note.trim(),
        }),
      "Handoff offered for negotiation.",
    );
  };

  const execute = () => {
    if (!selected || !chosenTarget) return;
    void run(
      "execute",
      () =>
        sessionsApi.executeHandoff(activeSessionId, {
          step: selected,
          to_lane: chosenTarget,
          reason: reason.trim() || "handed off from dashboard",
        }),
      "Handoff executed; the step owner changed.",
    );
  };

  const assignHuman = () => {
    if (!selected || !teammate.trim()) return;
    void run(
      "assign",
      () =>
        sessionsApi.assignHuman(activeSessionId, {
          step: selected,
          teammate: teammate.trim(),
          reason: reason.trim() || "assigned to human from dashboard",
        }),
      "Step assigned to a human teammate.",
    );
  };

  return (
    <SessionPage
      title="Handoff Center"
      description="A handoff is a real transfer of ownership: offer it to a lane, execute after negotiation, or assign a step to a human. Every action writes a handoff event to the bus."
      actions={
        <Button
          variant="outline"
          size="sm"
          onClick={() => {
            planState.refresh();
            refreshSnapshot();
          }}
        >
          <RefreshCw className="size-3.5" /> Refresh
        </Button>
      }
    >
      {demo ? (
        <div className="rounded-lg border border-state-governance/40 bg-state-governance/10 px-3 py-2 text-xs text-state-governance">
          Demo fixture is read-only. Mutating handoff controls are disabled.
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
        <LoadingState label="Loading plan and handoff candidates…" />
      ) : steps.length === 0 ? (
        <EmptyState
          title="No plan steps to hand off"
          description="Generate or add plan steps first; handoffs move a step between lanes or to a human."
        />
      ) : (
        <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_22rem]">
          <Card>
            <CardHeader>
              <CardTitle>Ownership</CardTitle>
              <CardDescription>Every step and its current owner. Select one to prepare a handoff.</CardDescription>
            </CardHeader>
            <CardContent>
              <ul className="space-y-2">
                {steps.map((step) => {
                  const owner = snapshot.lanes.find((lane) => lane.id === step.owner_lane);
                  const active = selected === step.id;
                  return (
                    <li key={step.id}>
                      <button
                        type="button"
                        onClick={() => setStepId(step.id)}
                        className={`flex w-full items-start gap-3 rounded-lg border p-3 text-left transition-colors ${
                          active ? "border-ring bg-accent/20" : "border-border bg-card hover:bg-accent/10"
                        }`}
                      >
                        <span className="mt-0.5 flex size-6 shrink-0 items-center justify-center rounded bg-secondary font-mono text-xs">
                          {step.order ?? 1}
                        </span>
                        <span className="min-w-0 flex-1">
                          <span className="block text-sm font-medium">{step.title}</span>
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
                              <span>human owner</span>
                            )}
                            {step.original_owner_lane && step.original_owner_lane !== step.owner_lane ? (
                              <span className="font-mono">was {step.original_owner_lane.slice(-6)}</span>
                            ) : null}
                          </span>
                        </span>
                      </button>
                    </li>
                  );
                })}
              </ul>
            </CardContent>
          </Card>

          <div className="space-y-8">
            <Card>
              <CardHeader>
                <CardTitle className="flex items-center gap-2">
                  <ArrowRightLeft className="size-4" /> Transfer
                </CardTitle>
                <CardDescription>
                  {selectedStep
                    ? `Selected: ${selectedStep.title}`
                    : "Pick a plan step to transfer."}
                </CardDescription>
              </CardHeader>
              <CardContent className="space-y-3">
                <div className="space-y-1">
                  <Label htmlFor="from-lane">From lane</Label>
                  <Input
                    id="from-lane"
                    value={chosenSource}
                    onChange={(event) => setFromLane(event.target.value)}
                    className="font-mono"
                  />
                </div>
                <div className="space-y-1">
                  <Label htmlFor="to-lane">To lane</Label>
                  <select
                    id="to-lane"
                    value={chosenTarget}
                    onChange={(event) => setToLane(event.target.value)}
                    className="h-8 w-full rounded-lg border bg-transparent px-2 text-sm"
                    disabled={demo || targetLanes.length === 0}
                  >
                    {targetLanes.map((lane) => (
                      <option key={lane.id} value={lane.id}>
                        {lane.name} ({lane.harness})
                      </option>
                    ))}
                  </select>
                </div>
                <div className="space-y-1">
                  <Label htmlFor="handoff-note">Note</Label>
                  <Input
                    id="handoff-note"
                    value={note}
                    onChange={(event) => setNote(event.target.value)}
                    placeholder="Why this step moves"
                  />
                </div>
                <div className="flex flex-wrap gap-2">
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={demo || busy !== null || !chosenTarget}
                    onClick={offer}
                  >
                    Offer
                  </Button>
                  <Button
                    size="sm"
                    disabled={demo || busy !== null || !chosenTarget}
                    onClick={execute}
                  >
                    Execute handoff
                  </Button>
                </div>
                <p className="text-xs text-muted-foreground">
                  Offering negotiates with the target lane; executing moves ownership even if the offer was declined.
                </p>
              </CardContent>
            </Card>

            <Card>
              <CardHeader>
                <CardTitle className="flex items-center gap-2">
                  <UserRound className="size-4" /> Assign to a human
                </CardTitle>
              </CardHeader>
              <CardContent className="space-y-3">
                <div className="space-y-1">
                  <Label htmlFor="teammate">Teammate</Label>
                  <Input
                    id="teammate"
                    value={teammate}
                    onChange={(event) => setTeammate(event.target.value)}
                    placeholder="your name or @handle"
                  />
                </div>
                <div className="space-y-1">
                  <Label htmlFor="handoff-reason">Reason</Label>
                  <Input
                    id="handoff-reason"
                    value={reason}
                    onChange={(event) => setReason(event.target.value)}
                    placeholder="Needs a human decision"
                  />
                </div>
                <Button
                  size="sm"
                  variant="outline"
                  disabled={demo || busy !== null || !teammate.trim()}
                  onClick={assignHuman}
                >
                  Assign human
                </Button>
              </CardContent>
            </Card>
          </div>
        </div>
      )}

      <Card>
        <CardHeader>
          <CardTitle>Handoff events ({handoffEvents.length})</CardTitle>
          <CardDescription>Offers, executions, and human assignments from the bus log.</CardDescription>
        </CardHeader>
        <CardContent>
          {handoffEvents.length === 0 ? (
            <p className="text-xs text-muted-foreground">No handoff events in this session yet.</p>
          ) : (
            <ul className="space-y-2">
              {handoffEvents.map((event) => (
                <li
                  key={event.seq}
                  className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-lg border border-border px-3 py-2 text-xs"
                >
                  <span className="font-mono text-[11.5px] text-muted-foreground">#{event.seq}</span>
                  <span className="font-mono">{event.event_type}</span>
                  <span className="min-w-0 flex-1 truncate">{event.summary}</span>
                  <span className="text-muted-foreground"><RelativeTime iso={event.created_at} /></span>
                </li>
              ))}
            </ul>
          )}
        </CardContent>
      </Card>
    </SessionPage>
  );
}
