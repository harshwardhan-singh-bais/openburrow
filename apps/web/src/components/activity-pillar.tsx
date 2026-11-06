"use client";

import Link from "next/link";
import { Bell, CheckCircle2 } from "lucide-react";

import { ALERT_ICONS } from "@/components/nav-config";
import { useSession } from "@/components/session-provider";
import { LANE_LABELS, LANE_TONES, TONE_DOT } from "@/lib/format";
import { harnessIdentity } from "@/lib/harness-identity";
import { cn } from "@/lib/utils";

const ALERT_TINT = {
  approval: "text-state-blocked",
  negotiation: "text-state-working",
  governance: "text-governance",
  task: "text-state-blocked",
  recovery: "text-state-failed",
} as const;

/** `sessionHref` may already carry a query string; append rather than clobber. */
function withLane(href: string, laneId: string): string {
  return `${href}${href.includes("?") ? "&" : "?"}lane=${encodeURIComponent(laneId)}`;
}

/**
 * Right floating pillar: who is in the session and what needs a human.
 *
 * Collapsed, it is a column of harness avatars with a status dot each, plus an
 * alert bell with a count. Hovered, it widens (same `.side-pillar` mechanics
 * as the left nav) to show lane names, states and the alert list. Everything
 * links somewhere real: a lane opens the World with it selected, an alert
 * jumps to the page that resolves it.
 */
export function ActivityPillar() {
  const { snapshot, alerts, sessionHref } = useSession();
  const lanes = snapshot.lanes;

  return (
    <aside
      aria-label="Session activity"
      className="pillar side-pillar side-pillar--right fixed bottom-4 right-4 top-[88px] z-40 hidden flex-col overflow-hidden lg:flex"
    >
      <p className="pillar-label px-4 pb-1 pt-4 text-xs font-medium text-muted-foreground">
        Lanes · {lanes.length}
      </p>
      <ul className="scrollbar-none min-h-0 flex-1 space-y-0.5 overflow-y-auto overflow-x-hidden px-2 pt-2">
        {lanes.length === 0 ? (
          <li className="pillar-label px-3 py-2 text-xs text-muted-foreground">No lanes running.</li>
        ) : null}
        {lanes.map((lane) => {
          const identity = harnessIdentity(lane.harness);
          const tone = LANE_TONES[lane.status];
          return (
            <li key={lane.id}>
              <Link
                href={withLane(sessionHref("/world"), lane.id)}
                title={`${lane.name} · ${identity.label} · ${LANE_LABELS[lane.status]}`}
                className="flex h-11 items-center gap-3 overflow-hidden rounded-full px-[9px] hover:bg-muted"
              >
                <span className="relative shrink-0">
                  <span
                    aria-hidden
                    className="flex size-[30px] items-center justify-center rounded-full text-xs font-bold text-white"
                    style={{ backgroundColor: identity.color }}
                  >
                    {identity.glyph}
                  </span>
                  <span
                    aria-hidden
                    className={cn(
                      "absolute -bottom-0.5 -right-0.5 size-2.5 rounded-full ring-2 ring-card",
                      TONE_DOT[tone],
                      tone === "working" && "animate-lane-pulse",
                    )}
                  />
                </span>
                <span className="pillar-label min-w-0">
                  <span className="block truncate text-sm font-medium">{lane.name}</span>
                  <span className="block truncate text-xs text-muted-foreground">
                    {identity.label} · {LANE_LABELS[lane.status]}
                  </span>
                </span>
              </Link>
            </li>
          );
        })}
      </ul>

      <div className="shrink-0 border-t border-border px-2 py-2">
        <Link
          href={sessionHref("/notifications")}
          title={alerts.length ? `${alerts.length} need attention` : "Nothing needs attention"}
          className="flex h-11 items-center gap-3 overflow-hidden rounded-full px-[14px] hover:bg-muted"
        >
          <span className="relative shrink-0">
            <Bell className="size-5" />
            {alerts.length > 0 ? (
              <span className="absolute -right-2 -top-1.5 min-w-4 rounded-full bg-destructive px-1 text-center text-[11.5px] font-semibold leading-4 text-white">
                {alerts.length > 9 ? "9+" : alerts.length}
              </span>
            ) : null}
          </span>
          <span className="pillar-label text-sm font-medium">
            {alerts.length ? `${alerts.length} need attention` : "All clear"}
          </span>
        </Link>
        <ul className="pillar-label max-h-56 space-y-1 overflow-y-auto px-1">
          {alerts.length === 0 ? (
            <li className="flex items-center gap-2 px-2 py-1 text-xs text-muted-foreground">
              <CheckCircle2 className="size-3.5 text-state-done" /> Nothing is waiting on you.
            </li>
          ) : null}
          {alerts.slice(0, 6).map((alert) => {
            const Icon = ALERT_ICONS[alert.kind];
            return (
              <li key={alert.id}>
                <Link
                  href={sessionHref(alert.href)}
                  className="flex items-start gap-2 rounded-lg px-2 py-1.5 text-xs hover:bg-muted"
                >
                  <Icon className={cn("mt-0.5 size-3.5 shrink-0", ALERT_TINT[alert.kind])} />
                  <span className="min-w-0">
                    <span className="block font-medium capitalize">{alert.kind}</span>
                    <span className="line-clamp-2 text-muted-foreground">{alert.detail}</span>
                  </span>
                </Link>
              </li>
            );
          })}
        </ul>
      </div>
    </aside>
  );
}
