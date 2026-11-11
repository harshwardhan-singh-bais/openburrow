"use client";

import { useMemo, useState } from "react";
import { RelativeTime } from "@/components/relative-time";
import Link from "next/link";
import { Check, Clock, Lock, Pencil, ShieldAlert, X } from "lucide-react";

import { HarnessBadge } from "@/components/harness-badge";
import { SessionPage } from "@/components/session-page";
import { useSession } from "@/components/session-provider";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { ApiError, sessions as sessionsApi } from "@/lib/api";
import { formatDuration } from "@/lib/format";
import { useNow } from "@/lib/use-now";
import { cn } from "@/lib/utils";
import type { Approval } from "@/types/openburrow";

const RISK_CLASS: Record<string, string> = {
  low: "border-state-done/40 bg-state-done/10 text-state-done",
  medium: "border-state-blocked/40 bg-state-blocked/10 text-state-blocked",
  high: "border-state-failed/45 bg-state-failed/10 text-state-failed",
  critical: "border-state-failed/70 bg-state-failed/20 text-state-failed",
};

function ApprovalCard({
  approval,
  laneName,
  laneHarness,
  demo,
  now,
  onResponded,
}: {
  approval: Approval;
  laneName: string | null;
  laneHarness: string | null;
  demo: boolean;
  now: number;
  onResponded: () => void;
}) {
  const [note, setNote] = useState("");
  const [editing, setEditing] = useState(false);
  const [editedAction, setEditedAction] = useState(approval.action);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const respond = async (deny: boolean) => {
    if (demo) return;
    setBusy(true);
    setError(null);
    try {
      await sessionsApi.respondApproval(approval.id, {
        deny,
        edited_action: !deny && editing ? editedAction.trim() : "",
        note: note.trim(),
        by: "operator",
      });
      onResponded();
    } catch (cause) {
      setError(cause instanceof ApiError ? cause.label : "The decision could not be recorded.");
    } finally {
      setBusy(false);
    }
  };

  const expiresAt = approval.expires_at ? new Date(approval.expires_at).getTime() : null;
  const remaining = expiresAt !== null ? Math.floor((expiresAt - now) / 1000) : null;
  const risk = approval.risk_tier ?? "medium";

  return (
    <article
      className={cn(
        "block-tile p-6",
        risk === "high" || risk === "critical"
          ? "border-state-failed/40"
          : "border-border",
      )}
    >
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <span
              className={cn(
                "rounded border px-1.5 py-0.5 text-xs font-medium",
                RISK_CLASS[risk] ?? RISK_CLASS.medium,
              )}
            >
              {risk} risk
            </span>
            <span className="font-mono text-[11.5px] text-muted-foreground">
              {approval.action_kind ?? "exec"}
            </span>
            <span className="font-mono text-xs text-muted-foreground">{approval.id}</span>
          </div>
          <p className="mt-2 break-all font-mono text-sm">{approval.action}</p>
        </div>
        <div className="shrink-0 text-right text-xs text-muted-foreground">
          <p>requested <RelativeTime iso={approval.requested_at} /></p>
          {remaining !== null ? (
            <p className={cn("mt-0.5 inline-flex items-center gap-1", remaining < 60 && "text-state-blocked")}>
              <Clock className="size-3" />
              {remaining > 0 ? `expires in ${formatDuration(remaining)}` : "expired"}
            </p>
          ) : null}
        </div>
      </div>

      {approval.reason ? (
        <p className="mt-2 rounded-xl bg-muted/45 px-2.5 py-1.5 text-xs">
          {approval.reason}
        </p>
      ) : null}

      {approval.affected_paths && approval.affected_paths.length > 0 ? (
        <div className="mt-2 flex flex-wrap gap-1">
          {approval.affected_paths.map((path) => (
            <span
              key={path}
              className="rounded border border-border bg-secondary px-1.5 py-0.5 font-mono text-[11.5px] text-muted-foreground"
            >
              {path}
            </span>
          ))}
        </div>
      ) : null}

      {approval.preview ? (
        <pre className="transcript mt-2 max-h-36 overflow-auto rounded-xl bg-muted/45 p-2 text-xs">
          {approval.preview}
        </pre>
      ) : null}

      <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted-foreground">
        <span className="inline-flex items-center gap-1.5">
          {laneHarness ? <HarnessBadge harness={laneHarness} showLabel={false} /> : null}
          lane {laneName ?? approval.lane_id ?? "unknown"}
        </span>
        {approval.task_owner ? <span>owner {approval.task_owner}</span> : null}
        {approval.on_timeout ? <span>on timeout: {approval.on_timeout}</span> : null}
        {approval.task_id ? (
          <span className="font-mono" title={approval.task_id}>
            task {approval.task_id.slice(-6)}
          </span>
        ) : null}
      </div>

      {editing ? (
        <div className="mt-3 space-y-1.5">
          <label className="block text-xs text-muted-foreground">
            Edited action (what will actually run, recorded separately from the request)
          </label>
          <textarea
            value={editedAction}
            onChange={(event) => setEditedAction(event.target.value)}
            rows={2}
            className="w-full rounded-lg border border-input bg-background px-2 py-1.5 font-mono text-xs outline-none focus:ring-2 focus:ring-ring"
          />
        </div>
      ) : null}

      <label className="mt-3 block text-xs">
        <span className="text-muted-foreground">Decision note (optional, recorded in the audit trail)</span>
        <input
          value={note}
          onChange={(event) => setNote(event.target.value)}
          className="mt-1 h-8 w-full rounded-lg border border-input bg-background px-2 text-xs outline-none focus:ring-2 focus:ring-ring"
        />
      </label>

      {error ? (
        <p role="alert" className="mt-2 rounded-lg border border-state-failed/40 bg-state-failed/10 p-2 text-xs text-state-failed">
          {error}
        </p>
      ) : null}

      <div className="mt-3 flex flex-wrap items-center gap-2">
        <Button size="sm" disabled={busy || demo} onClick={() => void respond(false)}>
          <Check className="size-3.5" />
          {editing ? "Approve edited" : "Approve"}
        </Button>
        <Button
          variant="outline"
          size="sm"
          disabled={busy}
          onClick={() => setEditing((value) => !value)}
        >
          <Pencil className="size-3.5" />
          {editing ? "Cancel edit" : "Edit & approve"}
        </Button>
        <Button
          variant="destructive"
          size="sm"
          disabled={busy || demo}
          onClick={() => void respond(true)}
        >
          <X className="size-3.5" />
          Deny
        </Button>
        {demo ? (
          <span className="inline-flex items-center gap-1 text-xs text-muted-foreground">
            <Lock className="size-3.5" />
            demo is read-only
          </span>
        ) : null}
      </div>
    </article>
  );
}

function TaskAnswer({
  taskId,
  sessionId,
  onAnswered,
  demo,
}: {
  taskId: string;
  sessionId: string;
  onAnswered: () => void;
  demo: boolean;
}) {
  const [answer, setAnswer] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const submit = async () => {
    if (!answer.trim() || !sessionId || demo) return;
    setBusy(true);
    setError(null);
    try {
      await sessionsApi.roomAction(sessionId, {
        action: "answer",
        task: taskId,
        answer: answer.trim(),
        by: "human",
      });
      setAnswer("");
      onAnswered();
    } catch (cause) {
      setError(cause instanceof ApiError ? cause.label : "Could not deliver the answer.");
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="mt-2 space-y-1.5">
      <textarea
        value={answer}
        onChange={(event) => setAnswer(event.target.value)}
        rows={2}
        disabled={demo}
        placeholder="Your answer to the agent…"
        className="w-full rounded-lg border border-input bg-background px-2 py-1.5 text-xs outline-none focus:ring-2 focus:ring-ring"
      />
      <Button size="sm" disabled={demo || busy || !answer.trim()} onClick={() => void submit()}>
        {busy ? "Answering…" : "Send answer"}
      </Button>
      {error ? <p className="text-[11px] text-state-failed">{error}</p> : null}
    </div>
  );
}

export default function ApprovalsPage() {
  const {
    activeSessionId,
    snapshot,
    demo,
    refreshSnapshot,
    sessionHref,
  } = useSession();
  const now = useNow();

  const lanesById = useMemo(
    () => new Map(snapshot.lanes.map((lane) => [lane.id, lane])),
    [snapshot.lanes],
  );
  const pending = snapshot.approvals.filter((approval) => approval.status === "pending");
  const blockingTasks = snapshot.tasks.filter(
    (task) => task.state === "input_required" || task.state === "auth_required",
  );
  const history = useMemo(
    () =>
      snapshot.events
        .filter((event) => event.event_type === "approval.resolved")
        .slice()
        .reverse(),
    [snapshot.events],
  );

  return (
    <SessionPage
      title="Approvals"
      description="Every risky action pauses here as an A2A task in auth_required. Decide, edit the action, or deny — all three are recorded."
      actions={
        <Button variant="outline" size="sm" onClick={refreshSnapshot} disabled={demo}>
          Refresh
        </Button>
      }
    >
      <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_18rem]">
        <section className="space-y-3">
          <div className="flex items-center justify-between">
            <h2 className="font-display text-xl font-bold tracking-tight">Pending ({pending.length})</h2>
            <span className="font-mono text-[11.5px] text-muted-foreground">
              sorted by request time
            </span>
          </div>

          {pending.length === 0 ? (
            <div className="rounded-lg border border-dashed border-border p-6 text-center text-xs text-muted-foreground">
              Nothing is waiting on a human. Approval requests appear here the moment the policy gate
              holds a risky action.
            </div>
          ) : (
            pending
              .slice()
              .sort((a, b) => a.requested_at.localeCompare(b.requested_at))
              .map((approval) => {
                const lane = approval.lane_id ? lanesById.get(approval.lane_id) : undefined;
                return (
                  <ApprovalCard
                    key={approval.id}
                    approval={approval}
                    laneName={lane?.name ?? null}
                    laneHarness={lane?.harness ?? null}
                    demo={demo}
                    now={now}
                    onResponded={refreshSnapshot}
                  />
                );
              })
          )}
        </section>

        <aside className="space-y-4">
          <Card>
            <CardHeader className="pb-2">
              <CardTitle className="flex items-center gap-1.5">
                <ShieldAlert className="size-3.5" />
                Blocked tasks ({blockingTasks.length})
              </CardTitle>
            </CardHeader>
            <CardContent className="space-y-2 pt-0">
              {blockingTasks.length === 0 ? (
                <p className="text-xs text-muted-foreground">No task is blocked on input or auth.</p>
              ) : (
                blockingTasks.map((task) => (
                  <div key={task.id} className="rounded-xl bg-muted/45 p-2 text-xs">
                    <p className="font-medium">{task.title || task.description || task.id}</p>
                    <p className="mt-0.5 font-mono text-[11.5px] text-muted-foreground">
                      {task.state} · {task.assignee_lane ?? task.lane_id ?? "unassigned"}
                    </p>
                    {task.blocking_reason ? (
                      <p className="mt-1 text-xs text-state-blocked">{task.blocking_reason}</p>
                    ) : null}
                    {task.state === "input_required" ? (
                      <TaskAnswer
                        taskId={task.id}
                        sessionId={activeSessionId}
                        onAnswered={refreshSnapshot}
                        demo={demo}
                      />
                    ) : null}
                  </div>
                ))
              )}
            </CardContent>
          </Card>

          <Card>
            <CardHeader className="pb-2">
              <CardTitle>
                Resolved history ({history.length})
              </CardTitle>
            </CardHeader>
            <CardContent className="space-y-2 pt-0">
              {history.length === 0 ? (
                <p className="text-xs text-muted-foreground">No resolutions recorded on the bus yet.</p>
              ) : (
                history.slice(0, 12).map((event) => (
                  <div key={event.id} className="text-xs">
                    <p className="font-mono text-muted-foreground">#{event.seq}</p>
                    <p className="text-foreground/90">{event.summary}</p>
                    <p className="text-[11.5px] text-muted-foreground">
                      <RelativeTime iso={event.created_at} />
                    </p>
                  </div>
                ))
              )}
            </CardContent>
          </Card>

          <div className="rounded-lg border border-dashed border-border p-3 text-xs text-muted-foreground">
            An edited approval is stored as{" "}
            <code className="font-mono">approved_edited</code>, not{" "}
            <code className="font-mono">approved</code> — the audit trail keeps the edit visible.
            <Link href={sessionHref("/governance")} className="ml-1 text-state-working hover:underline">
              Governance wall
            </Link>
          </div>
        </aside>
      </div>
    </SessionPage>
  );
}
