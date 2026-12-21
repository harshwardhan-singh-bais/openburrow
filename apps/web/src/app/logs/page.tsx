"use client";

import { useState } from "react";
import { Copy, Download, FileText, RefreshCw } from "lucide-react";

import { SessionPage } from "@/components/session-page";
import { useSession } from "@/components/session-provider";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input, Label } from "@/components/ui/input";
import { ErrorState, LoadingState } from "@/components/ui/states";
import { system as systemApi } from "@/lib/api";
import { usePoll } from "@/lib/use-poll";

export default function LogsPage() {
  const { demo, daemonStatus } = useSession();
  const live = !demo && daemonStatus !== null;
  const [lane, setLane] = useState("");
  const [lines, setLines] = useState("200");
  const [copied, setCopied] = useState(false);
  const lineCount = Math.min(1000, Math.max(10, Number(lines) || 200));
  const state = usePoll(
    (signal) => systemApi.logs({ lines: lineCount, lane }, signal),
    { intervalMs: 4000, enabled: live },
  );
  const payload = state.data;
  const laneOptions = payload?.lanes ?? [];

  const download = () => {
    if (!payload) return;
    const blob = new Blob([payload.content], { type: "text/plain" });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = lane ? `${lane}.jsonl` : "daemon.log";
    anchor.click();
    URL.revokeObjectURL(url);
  };

  return (
    <SessionPage
      title="Logs"
      description="Tail the daemon log or a per-lane JSONL transcript from the runtime directory. Read-only, bounded to the last 1000 lines."
      actions={
        <Button variant="outline" size="sm" onClick={state.refresh}>
          <RefreshCw className="size-3.5" /> Refresh
        </Button>
      }
    >
      {demo ? (
        <div className="rounded-lg border border-state-governance/40 bg-state-governance/10 px-3 py-2 text-xs text-state-governance">
          Demo fixture is read-only. Logs are read from the runtime directory of a live daemon.
        </div>
      ) : null}

      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <FileText className="size-4" /> Log file
          </CardTitle>
          <CardDescription>
            {payload?.path ?? "Resolving runtime log path…"}
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-3">
          <div className="flex flex-wrap items-end gap-3">
            <div className="space-y-1">
              <Label htmlFor="logs-lane">Source</Label>
              <select
                id="logs-lane"
                value={lane}
                onChange={(event) => setLane(event.target.value)}
                className="h-8 min-w-48 rounded-lg border bg-transparent px-2 text-sm"
                disabled={!live}
              >
                <option value="">daemon.log</option>
                {laneOptions.map((name) => (
                  <option key={name} value={name.replace(/\.jsonl$/, "")}>
                    {name}
                  </option>
                ))}
              </select>
            </div>
            <div className="space-y-1">
              <Label htmlFor="logs-lines">Lines</Label>
              <Input
                id="logs-lines"
                value={lines}
                onChange={(event) => setLines(event.target.value)}
                className="w-24 font-mono"
                inputMode="numeric"
              />
            </div>
            <Button
              size="sm"
              variant="outline"
              disabled={!payload?.content}
              onClick={() => {
                void navigator.clipboard?.writeText(payload?.content ?? "");
                setCopied(true);
                setTimeout(() => setCopied(false), 1500);
              }}
            >
              <Copy className="size-3.5" /> {copied ? "Copied" : "Copy"}
            </Button>
            <Button size="sm" variant="outline" disabled={!payload?.content} onClick={download}>
              <Download className="size-3.5" /> Download
            </Button>
          </div>

          {!live ? (
            <p className="text-xs text-muted-foreground">Connect a daemon to read logs.</p>
          ) : state.loading && !payload ? (
            <LoadingState label="Reading log file…" />
          ) : state.error && !payload ? (
            <ErrorState error={state.error} onRetry={state.refresh} title="Could not read logs" />
          ) : !payload?.exists ? (
            <p className="rounded-lg border border-dashed border-border px-3 py-6 text-center text-xs text-muted-foreground">
              No log file at {payload?.path ?? "the runtime log path"} yet.
            </p>
          ) : (
            <pre className="max-h-[32rem] overflow-auto rounded bg-secondary p-3 font-mono text-xs leading-relaxed">
              {payload.lines.join("\n")}
            </pre>
          )}
          {payload ? (
            <p className="text-xs text-muted-foreground">
              {payload.lines.length} lines shown · {payload.bytes.toLocaleString()} bytes on disk
            </p>
          ) : null}
        </CardContent>
      </Card>
    </SessionPage>
  );
}
