"use client";

import Link from "next/link";
import { RelativeTime } from "@/components/relative-time";
import { useMemo, useState } from "react";
import { Search } from "lucide-react";

import { SessionPage } from "@/components/session-page";
import { useSession } from "@/components/session-provider";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { EmptyState } from "@/components/ui/states";


interface Hit {
  id: string;
  kind: string;
  title: string;
  detail: string;
  href: string;
  when?: string;
}

export default function SearchPage() {
  const { snapshot, sessions, sessionHref } = useSession();
  const [query, setQuery] = useState("");
  const needle = query.trim().toLowerCase();

  const hits = useMemo<Hit[]>(() => {
    if (!needle) return [];
    const out: Hit[] = [];
    const matches = (value: unknown) => JSON.stringify(value ?? "").toLowerCase().includes(needle);
    for (const session of sessions) {
      if (matches(session)) {
        out.push({
          id: `session:${session.id}`,
          kind: "session",
          title: session.name,
          detail: session.description || session.id,
          href: sessionHref("/", session.id),
        });
      }
    }
    if (snapshot.session && matches(snapshot.session)) {
      out.push({
        id: "current-session",
        kind: "session",
        title: snapshot.session.name,
        detail: snapshot.session.description || snapshot.session.id,
        href: sessionHref("/"),
      });
    }
    for (const lane of snapshot.lanes) {
      if (matches(lane)) {
        out.push({
          id: `lane:${lane.id}`,
          kind: "lane",
          title: lane.name,
          detail: `${lane.harness} · ${lane.status}`,
          href: sessionHref("/world"),
        });
      }
    }
    for (const task of snapshot.tasks) {
      if (matches(task)) {
        out.push({
          id: `task:${task.id}`,
          kind: "task",
          title: task.title || task.description || task.id,
          detail: `${task.state}${task.blocking_reason ? ` · ${task.blocking_reason}` : ""}`,
          href: sessionHref("/approvals"),
        });
      }
    }
    for (const approval of snapshot.approvals) {
      if (matches(approval)) {
        out.push({
          id: `approval:${approval.id}`,
          kind: "approval",
          title: approval.action,
          detail: `${approval.status} · ${approval.risk_tier ?? "unknown"} risk`,
          href: sessionHref("/approvals"),
          when: approval.requested_at,
        });
      }
    }
    for (const claim of snapshot.claims) {
      if (matches(claim)) {
        out.push({
          id: `claim:${claim.resource}`,
          kind: "claim",
          title: claim.resource,
          detail: `held by ${claim.lane_id}${claim.reason ? ` · ${claim.reason}` : ""}`,
          href: sessionHref("/changes"),
        });
      }
    }
    for (const event of snapshot.events) {
      if (matches(event)) {
        out.push({
          id: `event:${event.seq}`,
          kind: "event",
          title: event.event_type,
          detail: `${event.summary} (#${event.seq})`,
          href: sessionHref("/chat"),
          when: event.created_at,
        });
      }
    }
    return out.slice(0, 200);
  }, [needle, sessions, snapshot, sessionHref]);

  const counts = useMemo(() => {
    const map = new Map<string, number>();
    for (const hit of hits) map.set(hit.kind, (map.get(hit.kind) ?? 0) + 1);
    return [...map.entries()];
  }, [hits]);

  return (
    <SessionPage
      title="Search"
      description="Search the active session and session list: lanes, tasks, approvals, claims, and bus events. Local to the data already loaded in this browser."
    >
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <Search className="size-4" /> Query
          </CardTitle>
          <CardDescription>
            Examples: approval, crash, cart.ts, lane name, task state.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-3">
          <Input
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="Search this session…"
            className="max-w-xl"
            aria-label="Search query"
            autoFocus
          />
          {needle ? (
            <div className="flex flex-wrap gap-1.5">
              {counts.map(([kind, count]) => (
                <span key={kind} className="rounded bg-secondary px-1.5 py-0.5 font-mono text-[11.5px]">
                  {kind} {count}
                </span>
              ))}
            </div>
          ) : null}
        </CardContent>
      </Card>

      {!needle ? (
        <EmptyState title="Type to search" description="Nothing is queried until you enter a term." />
      ) : hits.length === 0 ? (
        <EmptyState
          title={`No matches for “${query.trim()}”`}
          description="Try a shorter term, or search on another tab with a different session open."
        />
      ) : (
        <ul className="space-y-2">
          {hits.map((hit) => (
            <li key={hit.id}>
              <Link
                href={hit.href}
                className="flex items-start gap-3 block-tile p-3 text-xs transition-colors hover:bg-accent/10"
              >
                <span className="mt-0.5 rounded bg-secondary px-1.5 py-0.5 text-xs font-medium">
                  {hit.kind}
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate font-medium">{hit.title}</span>
                  <span className="mt-0.5 block truncate text-xs text-muted-foreground">
                    {hit.detail}
                  </span>
                </span>
                {hit.when ? (
                  <span className="shrink-0 text-xs text-muted-foreground">
                    <RelativeTime iso={hit.when} />
                  </span>
                ) : null}
              </Link>
            </li>
          ))}
        </ul>
      )}
    </SessionPage>
  );
}
