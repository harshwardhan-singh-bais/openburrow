"use client";

import Link from "next/link";

import { useSession } from "@/components/session-provider";
import { StatusBadge } from "@/components/status-badge";
import { Button } from "@/components/ui/button";
import { EmptyState, ErrorState, LoadingState } from "@/components/ui/states";
import { SESSION_TONES } from "@/lib/format";

export function SessionPage({
  title,
  description,
  actions,
  children,
}: {
  title: string;
  description?: string;
  actions?: React.ReactNode;
  children: React.ReactNode;
}) {
  const {
    snapshot,
    activeSessionId,
    activeSession,
    demo,
    enterDemo,
    refreshSnapshot,
  } = useSession();

  const header = (
    <div className="flex flex-wrap items-start justify-between gap-3">
      <div className="min-w-0">
        <div className="flex flex-wrap items-end gap-3">
          <h1 className="page-title">{title}</h1>
          {activeSession ? (
            <StatusBadge
              tone={SESSION_TONES[activeSession.status]}
              label={activeSession.status}
              pulse={activeSession.status === "active"}
            />
          ) : null}
          {demo ? (
            <span className="rounded-full bg-governance/10 px-2 py-0.5 text-xs font-medium text-governance">
              Demo
            </span>
          ) : null}
        </div>
        <p className="mt-3 max-w-3xl text-base leading-relaxed text-muted-foreground">
          {description}
          {activeSession ? (
            <>
              {" "}
              · <span className="text-foreground/80">{activeSession.name}</span>
            </>
          ) : null}
        </p>
      </div>
      {actions ? <div className="flex flex-wrap items-center gap-2">{actions}</div> : null}
    </div>
  );

  if (!activeSessionId && !snapshot.session) {
    return (
      <div className="space-y-8">
        {header}
        <EmptyState
          title="No active session"
          description="Create a session or open the deterministic demo fixture to explore this view."
          action={
            <div className="flex flex-wrap items-center justify-center gap-2">
              <Button asChild size="sm">
                <Link href="/sessions/new">Start a task</Link>
              </Button>
              <Button variant="outline" size="sm" onClick={enterDemo}>
                Open demo session
              </Button>
            </div>
          }
        />
      </div>
    );
  }

  if (snapshot.loading && !snapshot.session) {
    return (
      <div className="space-y-8">
        {header}
        <LoadingState label="Loading session…" />
      </div>
    );
  }

  if (snapshot.error && !snapshot.session) {
    return (
      <div className="space-y-8">
        {header}
        <ErrorState title="Could not load this session" error={snapshot.error} onRetry={refreshSnapshot} />
        <Button variant="outline" size="sm" onClick={enterDemo}>
          Open demo session instead
        </Button>
      </div>
    );
  }

  return (
    <div className="space-y-8">
      {header}
      {snapshot.error && snapshot.session ? (
        <div className="rounded-lg border border-state-blocked/40 bg-state-blocked/10 px-3 py-2 text-xs text-state-blocked">
          Last refresh failed ({snapshot.error.code}); this view may be behind the bus.
        </div>
      ) : null}
      {children}
    </div>
  );
}
