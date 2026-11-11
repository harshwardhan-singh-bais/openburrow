"use client";

import { useMemo } from "react";
import { RelativeTime } from "@/components/relative-time";
import { GitBranch, RefreshCw } from "lucide-react";

import { HarnessBadge } from "@/components/harness-badge";
import { SessionPage } from "@/components/session-page";
import { useSession } from "@/components/session-provider";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { EmptyState, ErrorState, LoadingState } from "@/components/ui/states";
import { sessions as sessionsApi } from "@/lib/api";
import { demoSnapshot } from "@/lib/demo-session";

import { usePoll } from "@/lib/use-poll";

export default function GitPage() {
  const { activeSessionId, activeSession, demo, refreshSnapshot } = useSession();
  const live = !demo && Boolean(activeSessionId);
  const state = usePoll((signal) => sessionsApi.git(activeSessionId, signal), {
    intervalMs: 5000,
    enabled: live,
  });
  const fixture = useMemo(() => demoSnapshot(), []);
  const git = state.data;

  const commits = demo
    ? []
    : (git?.commits ?? []);
  const lanes = demo
    ? fixture.lanes.map((lane) => ({
        lane_id: lane.id,
        name: lane.name,
        harness: lane.harness,
        branch: lane.branch ?? "",
        base_commit: "",
        head_commit: "",
        worktree: lane.worktree ?? "",
        exists: true,
        status: [],
        diffstat: "",
        current_branch: lane.branch ?? "",
        current_head: "",
      }))
    : (git?.lanes ?? []);

  return (
    <SessionPage
      title="Git View"
      description="The commit graph, branch state, and per-lane worktree status read straight from git. Read-only: nothing here commits, checks out, or merges."
      actions={
        <Button
          variant="outline"
          size="sm"
          onClick={() => {
            state.refresh();
            refreshSnapshot();
          }}
        >
          <RefreshCw className="size-3.5" /> Refresh
        </Button>
      }
    >
      {demo ? (
        <div className="rounded-lg border border-state-governance/40 bg-state-governance/10 px-3 py-2 text-xs text-state-governance">
          Demo fixture is read-only. Branch and worktree fields come from the fixture lanes.
        </div>
      ) : null}

      <div className="grid gap-5 sm:grid-cols-3">
        <Card>
          <CardContent className="p-3">
            <p className="text-xs font-medium text-muted-foreground">Session branch</p>
            <p className="mt-1 truncate font-mono text-sm">
              {demo ? activeSession?.branch ?? "burrow/demo-checkout" : git?.branch || activeSession?.branch || "unknown"}
            </p>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="p-3">
            <p className="text-xs font-medium text-muted-foreground">HEAD</p>
            <p className="mt-1 font-mono text-sm">{demo ? "fixture" : git?.head || "unknown"}</p>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="p-3">
            <p className="text-xs font-medium text-muted-foreground">Lane worktrees</p>
            <p className="mt-1 font-mono text-sm">
              {lanes.filter((lane) => lane.exists).length} / {lanes.length}
            </p>
          </CardContent>
        </Card>
      </div>

      {live && state.loading && !git ? (
        <LoadingState label="Reading git state…" />
      ) : live && state.error && !git ? (
        <ErrorState error={state.error} onRetry={state.refresh} title="Could not inspect git" />
      ) : (
        <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_minmax(0,26rem)]">
          <Card>
            <CardHeader>
              <CardTitle className="flex items-center gap-2">
                <GitBranch className="size-4" /> Commit graph ({commits.length})
              </CardTitle>
              <CardDescription>
                {demo
                  ? "Fixture mode does not read the repository git history."
                  : `All refs up to 40 recent commits in ${git?.repo_root ?? "the repo"}.`}
              </CardDescription>
            </CardHeader>
            <CardContent>
              {commits.length === 0 ? (
                <EmptyState
                  title={demo ? "No git history in fixture" : "No commits found"}
                  description={
                    demo
                      ? "Open a live repo to see the real commit graph."
                      : "The git binary returned no commits for this repository."
                  }
                />
              ) : (
                <ol className="space-y-1.5">
                  {commits.map((commit) => (
                    <li key={commit.sha} className="rounded-lg border border-border px-2.5 py-2 text-xs">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="rounded bg-secondary px-1.5 py-0.5 font-mono text-[11.5px]">
                          {commit.short}
                        </span>
                        <span className="min-w-0 flex-1 truncate font-medium">{commit.subject}</span>
                        <span className="text-xs text-muted-foreground">
                          <RelativeTime iso={commit.date} />
                        </span>
                      </div>
                      <div className="mt-1 flex flex-wrap gap-2 text-xs text-muted-foreground">
                        <span>{commit.author}</span>
                        {commit.refs ? <span className="font-mono">{commit.refs}</span> : null}
                      </div>
                    </li>
                  ))}
                </ol>
              )}
            </CardContent>
          </Card>

          <div className="space-y-3">
            {lanes.length === 0 ? (
              <EmptyState title="No lane worktrees" description="Start lanes to give each agent its own worktree." />
            ) : (
              lanes.map((lane) => (
                <Card key={lane.lane_id}>
                  <CardHeader>
                    <CardTitle className="flex flex-wrap items-center gap-2">
                      <HarnessBadge harness={lane.harness} />
                      {lane.name}
                      <span className="rounded bg-secondary px-1.5 py-0.5 font-mono text-[11.5px] font-normal">
                        {lane.current_branch || lane.branch || "detached"}
                      </span>
                    </CardTitle>
                    <CardDescription className="break-all font-mono text-[11.5px]">
                      {lane.worktree || "no worktree path"}
                    </CardDescription>
                  </CardHeader>
                  <CardContent className="space-y-2 text-xs">
                    {lane.current_head ? (
                      <p className="font-mono text-xs">
                        head {lane.current_head}
                        {lane.base_commit ? ` · base ${lane.base_commit.slice(0, 7)}` : ""}
                      </p>
                    ) : null}
                    {!lane.exists ? (
                      <p className="text-state-blocked">Worktree directory is missing.</p>
                    ) : lane.status.length > 0 ? (
                      <div>
                        <p className="text-xs font-medium text-muted-foreground">
                          Uncommitted ({lane.status.length})
                        </p>
                        <ul className="mt-1 space-y-0.5 font-mono text-[11.5px]">
                          {lane.status.slice(0, 12).map((line, index) => (
                            <li key={index} className="truncate">
                              {line}
                            </li>
                          ))}
                        </ul>
                      </div>
                    ) : (
                      <p className="text-muted-foreground">Working tree clean.</p>
                    )}
                    {lane.diffstat ? (
                      <pre className="max-h-40 overflow-auto rounded bg-secondary p-2 font-mono text-[11.5px]">
                        {lane.diffstat}
                      </pre>
                    ) : null}
                  </CardContent>
                </Card>
              ))
            )}
          </div>
        </div>
      )}
    </SessionPage>
  );
}
