"use client";

import { useMemo } from "react";
import { RelativeTime } from "@/components/relative-time";
import Link from "next/link";
import { ArrowLeftRight, AlertTriangle, Handshake } from "lucide-react";

import { HarnessBadge } from "@/components/harness-badge";
import { SessionPage } from "@/components/session-page";
import { useSession } from "@/components/session-provider";

import { cn } from "@/lib/utils";
import type { BusEvent } from "@/types/openburrow";

const PERFORMATIVE_CLASS: Record<string, string> = {
  propose: "border-state-working/50 bg-state-working/10 text-state-working",
  counter: "border-state-blocked/50 bg-state-blocked/10 text-state-blocked",
  accept: "border-state-done/50 bg-state-done/10 text-state-done",
  reject: "border-state-failed/50 bg-state-failed/10 text-state-failed",
  inform: "border-border bg-secondary text-muted-foreground",
  withdraw: "border-state-cancelled/50 bg-state-cancelled/10 text-state-cancelled",
  escalated: "border-state-failed/60 bg-state-failed/15 text-state-failed",
  finished: "border-governance/50 bg-governance/10 text-governance",
};

function stringValue(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function recipientsOf(event: BusEvent): string[] {
  const payload = event.payload ?? {};
  if (Array.isArray(payload.recipients)) return payload.recipients.map(String);
  const one = stringValue(payload.recipient) || stringValue(payload.to);
  return one ? [one] : [];
}

export default function NegotiationsPage() {
  const {
    snapshot,
    sessionHref,
  } = useSession();
  const lanesById = useMemo(
    () => new Map(snapshot.lanes.map((lane) => [lane.id, lane])),
    [snapshot.lanes],
  );

  const events = useMemo(
    () =>
      snapshot.events
        .filter((event) => event.event_type.startsWith("negotiation."))
        .slice()
        .sort((a, b) => a.seq - b.seq),
    [snapshot.events],
  );

  const moves = events.filter((event) => event.event_type === "negotiation.move");
  const escalations = events.filter((event) => event.event_type === "negotiation.escalated");
  const finishes = events.filter((event) => event.event_type === "negotiation.finished");
  const performativeCounts = useMemo(() => {
    const counts = new Map<string, number>();
    for (const event of moves) {
      const performative =
        stringValue(event.payload?.intent) || stringValue(event.payload?.performative) || "inform";
      counts.set(performative, (counts.get(performative) ?? 0) + 1);
    }
    return counts;
  }, [moves]);

  return (
    <SessionPage
      title="Negotiation Theatre"
      description="ACP exchanges replayed in order: proposals, counters, accepts, rejections, escalations and outcomes. Every bubble is a persisted bus event."
    >
      <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_17rem]">
        <section className="space-y-3">
          {events.length === 0 ? (
            <div className="rounded-lg border border-dashed border-border p-8 text-center">
              <ArrowLeftRight className="mx-auto size-5 text-muted-foreground" />
              <p className="mt-2 text-sm font-medium">No negotiations yet</p>
              <p className="mx-auto mt-1 max-w-md text-xs text-muted-foreground">
                Handoff offers and review requests run bounded ACP exchanges. Their moves appear here
                the moment the daemon records them.
              </p>
            </div>
          ) : (
            <ol className="space-y-3">
              {events.map((event) => {
                const payload = event.payload ?? {};
                const senderId =
                  stringValue(payload.sender_lane) || event.lane_id || "";
                const sender = senderId ? lanesById.get(senderId) : undefined;
                const recipients = recipientsOf(event);
                const recipientLanes = recipients
                  .map((id) => lanesById.get(id))
                  .filter((lane): lane is NonNullable<typeof lane> => Boolean(lane));
                const performative =
                  event.event_type === "negotiation.escalated"
                    ? "escalated"
                    : event.event_type === "negotiation.finished"
                      ? "finished"
                      : stringValue(payload.intent) ||
                        stringValue(payload.performative) ||
                        "inform";
                const body =
                  stringValue(payload.body) ||
                  stringValue(payload.summary) ||
                  event.summary;
                const refs = Array.isArray(payload.refs)
                  ? payload.refs.map(String)
                  : Array.isArray(payload.contested_refs)
                    ? payload.contested_refs.map(String)
                    : [];
                const requestedChange = stringValue(payload.requested_change);
                const outcome = stringValue(payload.outcome);
                const result = stringValue(payload.resolution) || stringValue(payload.result);
                const finished = event.event_type === "negotiation.finished";

                if (finished) {
                  return (
                    <li
                      key={event.id}
                      className="rounded-lg border border-governance/40 bg-governance/5 p-3"
                    >
                      <div className="flex flex-wrap items-center gap-2 text-xs">
                        <Handshake className="size-3.5 text-governance" />
                        <span className="font-medium">Exchange outcome</span>
                        <span
                          className={cn(
                            "rounded border px-1.5 py-0.5 font-mono text-[11.5px]",
                            PERFORMATIVE_CLASS.finished,
                          )}
                        >
                          {outcome || "finished"}
                        </span>
                        <span className="ml-auto font-mono text-[11.5px] text-muted-foreground">
                          #{event.seq} · <RelativeTime iso={event.created_at} />
                        </span>
                      </div>
                      <p className="mt-1.5 text-sm">{result || event.summary}</p>
                      {payload.outcome_applied === false ? (
                        <p className="mt-1.5 text-xs text-state-blocked">
                          The exchange finished but its outcome was not applied (for example, no
                          agreement or a refused handoff).
                        </p>
                      ) : null}
                    </li>
                  );
                }

                const escalated = event.event_type === "negotiation.escalated";
                return (
                  <li
                    key={event.id}
                    className={cn(
                      "block-tile p-6",
                      escalated ? "border-state-failed/50 bg-state-failed/5" : "border-border",
                    )}
                  >
                    <div className="flex flex-wrap items-center gap-2 text-xs">
                      {sender ? (
                        <HarnessBadge harness={sender.harness} showLabel={false} />
                      ) : (
                        <span className="flex size-5 items-center justify-center rounded bg-muted font-mono text-[11.5px]">
                          sys
                        </span>
                      )}
                      <span className="font-medium">{sender?.name ?? (senderId || "system")}</span>
                      {recipientLanes.length > 0 ? (
                        <span className="inline-flex items-center gap-1 text-muted-foreground">
                          →
                          {recipientLanes.map((lane) => (
                            <span key={lane.id} className="inline-flex items-center gap-1">
                              <HarnessBadge harness={lane.harness} showLabel={false} />
                              {lane.name}
                            </span>
                          ))}
                        </span>
                      ) : null}
                      <span
                        className={cn(
                          "rounded border px-1.5 py-0.5 text-xs font-medium",
                          PERFORMATIVE_CLASS[performative] ?? PERFORMATIVE_CLASS.inform,
                        )}
                      >
                        {performative}
                      </span>
                      <span className="ml-auto font-mono text-[11.5px] text-muted-foreground">
                        #{event.seq} · <RelativeTime iso={event.created_at} />
                      </span>
                    </div>

                    {escalated ? (
                      <p className="mt-2 flex items-center gap-1.5 text-xs text-state-failed">
                        <AlertTriangle className="size-3.5" />
                        Escalated to a human — the exchange hit its cap or could not agree.
                      </p>
                    ) : null}

                    <p className="mt-2 whitespace-pre-wrap break-words text-sm">
                      {body || event.summary}
                    </p>

                    {requestedChange ? (
                      <div className="mt-2 rounded-lg border border-state-blocked/40 bg-state-blocked/10 px-2.5 py-1.5 text-xs">
                        <span className="text-xs font-medium text-state-blocked">
                          requested change
                        </span>
                        <p className="mt-0.5">{requestedChange}</p>
                      </div>
                    ) : null}

                    {refs.length > 0 ? (
                      <div className="mt-2 flex flex-wrap gap-1">
                        {refs.map((ref) => (
                          <span
                            key={ref}
                            className="rounded border border-border bg-secondary px-1.5 py-0.5 font-mono text-[11.5px] text-muted-foreground"
                          >
                            {ref}
                          </span>
                        ))}
                      </div>
                    ) : null}
                  </li>
                );
              })}
            </ol>
          )}
        </section>

        <aside className="space-y-4">
          <div className="block-tile p-6">
            <p className="text-xs font-medium text-muted-foreground">
              Exchange health
            </p>
            <dl className="mt-2 space-y-1.5 text-xs">
              <div className="flex justify-between">
                <dt className="text-muted-foreground">moves</dt>
                <dd className="font-mono tabular-nums">{moves.length}</dd>
              </div>
              <div className="flex justify-between">
                <dt className="text-muted-foreground">escalations</dt>
                <dd
                  className={cn(
                    "font-mono tabular-nums",
                    escalations.length > 0 && "text-state-failed",
                  )}
                >
                  {escalations.length}
                </dd>
              </div>
              <div className="flex justify-between">
                <dt className="text-muted-foreground">finished</dt>
                <dd className="font-mono tabular-nums">{finishes.length}</dd>
              </div>
            </dl>
            {performativeCounts.size > 0 ? (
              <div className="mt-3 pt-1">
                <p className="text-xs font-medium text-muted-foreground">
                  By performative
                </p>
                <ul className="mt-1.5 space-y-1 text-xs">
                  {[...performativeCounts.entries()].map(([name, count]) => (
                    <li key={name} className="flex justify-between">
                      <span className="font-mono">{name}</span>
                      <span className="font-mono tabular-nums">{count}</span>
                    </li>
                  ))}
                </ul>
              </div>
            ) : null}
          </div>

          {escalations.length > 0 ? (
            <div className="rounded-lg border border-state-failed/40 bg-state-failed/10 p-3 text-xs">
              <p className="font-medium text-state-failed">
                {escalations.length} escalation{escalations.length === 1 ? "" : "s"}
              </p>
              <p className="mt-1 text-xs text-muted-foreground">
                An escalation is a broadcast the whole session sees; it is never silently swallowed.
              </p>
              <Link
                href={sessionHref("/approvals")}
                className="mt-2 inline-block text-xs text-state-working hover:underline"
              >
                Check human gates
              </Link>
            </div>
          ) : null}

          <div className="rounded-lg border border-dashed border-border p-3 text-xs text-muted-foreground">
            Exchanges are bounded by the configured maximum. Hitting the cap is an escalation, not a
            failure: two agents looping forever is worse than a human being asked a question.
          </div>
        </aside>
      </div>
    </SessionPage>
  );
}
