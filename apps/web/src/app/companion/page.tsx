"use client";

import { useMemo, useState } from "react";
import { RelativeTime } from "@/components/relative-time";
import { Copy, Eye } from "lucide-react";

import { HarnessBadge } from "@/components/harness-badge";
import { SessionPage } from "@/components/session-page";
import { useSession } from "@/components/session-provider";
import { StatusBadge } from "@/components/status-badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { EmptyState } from "@/components/ui/states";
import { LANE_TONES } from "@/lib/format";

/**
 * Read-only spectator companion view. Deliberately no controls that mutate a
 * session, so it can be left on a second monitor or shared with someone who is
 * watching the work.
 */
export default function CompanionPage() {
  const { snapshot, activeSession, demo, sessionHref } = useSession();
  const [copied, setCopied] = useState(false);
  const recent = useMemo(() => snapshot.events.slice(-30).reverse(), [snapshot.events]);

  const copyLink = () => {
    const params = new URLSearchParams();
    if (demo) params.set("demo", "1");
    if (snapshot.session?.id) params.set("session", snapshot.session.id);
    const query = params.toString();
    const url = `${window.location.origin}/companion${query ? `?${query}` : ""}`;
    void navigator.clipboard?.writeText(url);
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  };

  return (
    <SessionPage
      title="Companion View"
      description="A calm, read-only spectator screen for the active session. Safe to leave open on a second display."
      actions={
        <Button variant="outline" size="sm" onClick={copyLink}>
          <Copy className="size-3.5" /> {copied ? "Copied link" : "Copy spectator link"}
        </Button>
      }
    >
      <div className="block-tile p-5">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <p className="text-xs font-medium text-muted-foreground">
              {demo ? "Demo fixture" : "Live session"}
            </p>
            <h2 className="mt-1 text-xl font-semibold">
              {activeSession?.name ?? "No session open"}
            </h2>
            <p className="mt-1 max-w-2xl text-xs text-muted-foreground">
              {activeSession?.description || "Read-only view of lane state and recent events."}
            </p>
          </div>
          <div className="flex gap-2 text-xs">
            <span className="rounded-lg border border-border px-2 py-1">
              {snapshot.lanes.length} lanes
            </span>
            <span className="rounded-lg border border-border px-2 py-1">
              {snapshot.events.length} events
            </span>
          </div>
        </div>

        {snapshot.lanes.length === 0 ? (
          <div className="mt-4">
            <EmptyState
              title="No lanes in view"
              description="Create a session or open the demo fixture to watch a session."
              action={
                <Button asChild size="sm" variant="outline">
                  <a href={sessionHref("/world")}>Open World</a>
                </Button>
              }
            />
          </div>
        ) : (
          <div className="mt-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            {snapshot.lanes.map((lane) => (
              <div key={lane.id} className="rounded-lg border border-border p-3">
                <div className="flex items-center gap-2">
                  <HarnessBadge harness={lane.harness} />
                  <span className="text-sm font-medium">{lane.name}</span>
                </div>
                <div className="mt-2">
                  <StatusBadge
                    tone={LANE_TONES[lane.status as keyof typeof LANE_TONES] ?? "idle"}
                    label={lane.status}
                  />
                </div>
                <p className="mt-2 font-mono text-[11.5px] text-muted-foreground">
                  {(lane.claims ?? []).join(", ") || "no claims"}
                </p>
              </div>
            ))}
          </div>
        )}
      </div>

      <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_20rem]">
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <Eye className="size-4" /> Recent activity
            </CardTitle>
            <CardDescription>Newest first; the same events the live feed carries.</CardDescription>
          </CardHeader>
          <CardContent>
            {recent.length === 0 ? (
              <p className="text-xs text-muted-foreground">No events yet.</p>
            ) : (
              <ul className="space-y-1.5">
                {recent.map((event) => (
                  <li key={event.seq} className="flex flex-wrap items-center gap-2 rounded-xl bg-muted/45 px-3 py-2 text-xs">
                    <span className="font-mono text-[11.5px] text-muted-foreground">#{event.seq}</span>
                    <span className="font-mono text-xs">{event.event_type}</span>
                    <span className="min-w-0 flex-1 truncate">{event.summary}</span>
                    <span className="text-xs text-muted-foreground"><RelativeTime iso={event.created_at} /></span>
                  </li>
                ))}
              </ul>
            )}
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>Needs a human</CardTitle>
            <CardDescription>Read-only summary; act from the main dashboard.</CardDescription>
          </CardHeader>
          <CardContent className="space-y-2 text-xs">
            <p>
              Pending approvals:{" "}
              <span className="font-mono">
                {snapshot.approvals.filter((approval) => approval.status === "pending").length}
              </span>
            </p>
            <p>
              Blocking tasks:{" "}
              <span className="font-mono">
                {
                  snapshot.tasks.filter(
                    (task) => task.state === "input_required" || task.state === "auth_required",
                  ).length
                }
              </span>
            </p>
            <p className="text-xs text-muted-foreground">
              Mutating controls are intentionally omitted from this page.
            </p>
          </CardContent>
        </Card>
      </div>
    </SessionPage>
  );
}
