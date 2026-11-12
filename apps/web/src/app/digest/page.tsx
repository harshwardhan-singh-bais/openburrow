"use client";

import { useMemo, useState } from "react";
import { RelativeTime } from "@/components/relative-time";
import { Download, FileJson, Newspaper, RefreshCw } from "lucide-react";

import { SessionPage } from "@/components/session-page";
import { useSession } from "@/components/session-provider";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { LoadingState } from "@/components/ui/states";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { ApiError, sessions as sessionsApi, system as systemApi } from "@/lib/api";

import { usePoll } from "@/lib/use-poll";

function downloadText(filename: string, text: string, type = "text/plain") {
  const blob = new Blob([text], { type });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  anchor.click();
  URL.revokeObjectURL(url);
}

export default function DigestPage() {
  const { activeSessionId, activeSession, demo, snapshot, refreshSnapshot } = useSession();
  const live = !demo && Boolean(activeSessionId);
  const reportState = usePoll((signal) => sessionsApi.report(activeSessionId, signal), {
    intervalMs: 5000,
    enabled: live,
  });
  const standupState = usePoll((signal) => sessionsApi.standup(activeSessionId, signal), {
    intervalMs: 5000,
    enabled: live,
  });
  const report = reportState.data;
  const standup = standupState.data;
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState<ApiError | null>(null);

  const markdown = useMemo(() => {
    if (demo) {
      return `# ${activeSession?.name ?? "Demo session"} — digest\n\n- events: ${snapshot.events.length}\n- lanes: ${snapshot.lanes.length}\n- open approvals: ${snapshot.approvals.filter((item) => item.status === "pending").length}\n\n*Demo fixture digest.*`;
    }
    const lines: string[] = [];
    lines.push(`# ${report?.session_name ?? activeSession?.name ?? "Session"} — digest`);
    lines.push("");
    lines.push(`Generated: ${report?.generated_at ?? new Date().toISOString()}`);
    lines.push("");
    lines.push("## Metrics");
    for (const [key, value] of Object.entries(report?.metrics ?? {})) {
      lines.push(`- ${key}: ${value === null ? "unknown" : String(value)}`);
    }
    lines.push("");
    lines.push("## Standup");
    lines.push(JSON.stringify(standup ?? {}, null, 2));
    return lines.join("\n");
  }, [demo, activeSession, report, standup, snapshot]);

  const exportBundle = async () => {
    setBusy(true);
    setError(null);
    setMessage("");
    try {
      const bundle = await sessionsApi.exportBundle(activeSessionId);
      downloadText(`openburrow-${activeSessionId}.json`, JSON.stringify(bundle, null, 2), "application/json");
      setMessage("Session bundle exported as JSON.");
    } catch (cause) {
      setError(
        cause instanceof ApiError
          ? cause
          : new ApiError({ code: "openburrow.web.action_failed", message: String(cause) }, 0),
      );
    } finally {
      setBusy(false);
    }
  };

  const writeLocalReport = async () => {
    setBusy(true);
    setError(null);
    setMessage("");
    try {
      const stored = await systemApi.feedback({
        summary: `Report export for ${activeSessionId}`,
        snapshot: { report, standup, events: snapshot.events.length },
      });
      setMessage(`Digest snapshot saved at ${stored.path}`);
    } catch (cause) {
      setError(
        cause instanceof ApiError
          ? cause
          : new ApiError({ code: "openburrow.web.action_failed", message: String(cause) }, 0),
      );
    } finally {
      setBusy(false);
    }
  };

  return (
    <SessionPage
      title="Digest"
      description="Standup summary, report rollup, and a one-click export of the session, bus window, Brain, and audit ledger."
      actions={
        <div className="flex flex-wrap gap-2">
          <Button
            variant="outline"
            size="sm"
            onClick={() => {
              reportState.refresh();
              standupState.refresh();
              refreshSnapshot();
            }}
          >
            <RefreshCw className="size-3.5" /> Refresh
          </Button>
          <Button variant="outline" size="sm" disabled={demo || busy} onClick={() => void exportBundle()}>
            <FileJson className="size-3.5" /> Export JSON
          </Button>
          <Button
            variant="outline"
            size="sm"
            onClick={() => downloadText(`openburrow-${activeSessionId || "demo"}-digest.md`, markdown, "text/markdown")}
          >
            <Download className="size-3.5" /> Download markdown
          </Button>
          <Button size="sm" disabled={demo || busy} onClick={() => void writeLocalReport()}>
            Save snapshot
          </Button>
        </div>
      }
    >
      {demo ? (
        <div className="rounded-lg border border-state-governance/40 bg-state-governance/10 px-3 py-2 text-xs text-state-governance">
          Demo fixture is read-only; the digest below is a labelled fixture summary.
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

      {live && reportState.loading && !report ? (
        <LoadingState label="Building digest…" />
      ) : (
        <Tabs defaultValue="standup">
          <TabsList>
            <TabsTrigger value="standup">
              <Newspaper className="size-3.5" /> Standup
            </TabsTrigger>
            <TabsTrigger value="report">Report</TabsTrigger>
            <TabsTrigger value="markdown">Markdown</TabsTrigger>
          </TabsList>
          <TabsContent value="standup">
            <Card>
              <CardHeader>
                <CardTitle>Standup summary</CardTitle>
                <CardDescription>Built from the bus log for the session.</CardDescription>
              </CardHeader>
              <CardContent className="space-y-3 text-xs">
                {demo ? (
                  <p className="text-muted-foreground">
                    Demo fixture: {snapshot.events.length} events across {snapshot.lanes.length} lanes, with{" "}
                    {snapshot.approvals.filter((item) => item.status === "pending").length} pending approval.
                  </p>
                ) : (
                  <>
                    <div className="grid gap-2 sm:grid-cols-3">
                      <div className="rounded-lg border border-border p-2">
                        <p className="text-xs font-medium text-muted-foreground">Negotiations</p>
                        <p className="text-lg font-semibold">{standup?.negotiations ?? 0}</p>
                      </div>
                      <div className="rounded-lg border border-border p-2">
                        <p className="text-xs font-medium text-muted-foreground">Collisions avoided</p>
                        <p className="text-lg font-semibold">{standup?.collisions_avoided ?? 0}</p>
                      </div>
                      <div className="rounded-lg border border-border p-2">
                        <p className="text-xs font-medium text-muted-foreground">Lanes</p>
                        <p className="text-lg font-semibold">{standup?.lanes?.length ?? 0}</p>
                      </div>
                    </div>
                    <div className="space-y-1">
                      {(standup?.lanes ?? []).map((lane) => (
                        <div key={lane.lane_id} className="rounded-lg border border-border p-2">
                          <p className="font-mono text-xs">{lane.lane_id}</p>
                          <ul className="mt-1 list-disc pl-4 text-muted-foreground">
                            {(lane.highlights ?? []).map((line, index) => (
                              <li key={index}>{line}</li>
                            ))}
                          </ul>
                        </div>
                      ))}
                    </div>
                    {standup?.conversation && standup.conversation.length > 0 ? (
                      <div>
                        <p className="mb-1 text-xs font-medium text-muted-foreground">Conversation</p>
                        <ul className="space-y-1">
                          {standup.conversation.slice(-12).map((line, index) => (
                            <li key={index} className="flex gap-2">
                              <span className="font-mono text-[11.5px] text-muted-foreground">
                                <RelativeTime iso={line.at} />
                              </span>
                              <span className="font-medium">{line.who}</span>
                              <span className="min-w-0 flex-1 truncate">{line.what}</span>
                            </li>
                          ))}
                        </ul>
                      </div>
                    ) : null}
                  </>
                )}
              </CardContent>
            </Card>
          </TabsContent>
          <TabsContent value="report">
            <Card>
              <CardHeader>
                <CardTitle>Report rollup</CardTitle>
                <CardDescription>Honest metrics: missing values stay null.</CardDescription>
              </CardHeader>
              <CardContent>
                <pre className="max-h-[32rem] overflow-auto rounded bg-secondary p-3 font-mono text-xs">
                  {JSON.stringify(report ?? { note: demo ? "demo fixture" : "no report yet" }, null, 2)}
                </pre>
              </CardContent>
            </Card>
          </TabsContent>
          <TabsContent value="markdown">
            <Card>
              <CardHeader>
                <CardTitle>Markdown digest</CardTitle>
                <CardDescription>Copy or download for a standup note or issue comment.</CardDescription>
              </CardHeader>
              <CardContent>
                <pre className="max-h-[32rem] overflow-auto whitespace-pre-wrap rounded bg-secondary p-3 font-mono text-xs">
                  {markdown}
                </pre>
              </CardContent>
            </Card>
          </TabsContent>
        </Tabs>
      )}
    </SessionPage>
  );
}
