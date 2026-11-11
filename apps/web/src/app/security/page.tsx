"use client";

import { useMemo, useState } from "react";
import { Bug, LockKeyhole, ShieldAlert } from "lucide-react";

import { SessionPage } from "@/components/session-page";
import { useSession } from "@/components/session-provider";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Label, Textarea } from "@/components/ui/input";
import { LoadingState } from "@/components/ui/states";
import { ApiError, system as systemApi } from "@/lib/api";
import { usePoll } from "@/lib/use-poll";

const SECRET_PATTERN = /(sk-[A-Za-z0-9_-]{12,}|ghp_[A-Za-z0-9]{20,}|AKIA[0-9A-Z]{16}|-----BEGIN [A-Z ]+PRIVATE KEY-----)/g;

function scrubValue(value: unknown, depth = 0): unknown {
  if (depth > 4) return "[depth limit]";
  if (typeof value === "string") {
    return value.replace(SECRET_PATTERN, "[REDACTED]").slice(0, 2000);
  }
  if (typeof value === "number" || typeof value === "boolean" || value === null) return value;
  if (Array.isArray(value)) return value.slice(0, 50).map((item) => scrubValue(item, depth + 1));
  if (typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
      if (/token|secret|password|api[_-]?key|authorization/i.test(key)) {
        out[key] = "[REDACTED]";
      } else {
        out[key] = scrubValue(item, depth + 1);
      }
    }
    return out;
  }
  return String(value);
}

export default function SecurityPage() {
  const { demo, daemonStatus, snapshot } = useSession();
  const live = !demo && daemonStatus !== null;
  const securityState = usePoll((signal) => systemApi.security(signal), {
    intervalMs: 10_000,
    enabled: live,
  });
  const security = securityState.data;
  const [summary, setSummary] = useState("");
  const [busy, setBusy] = useState(false);
  const [feedbackResult, setFeedbackResult] = useState("");
  const [error, setError] = useState<ApiError | null>(null);

  const snapshotPreview = useMemo(
    () =>
      scrubValue({
        daemon: daemonStatus
          ? {
              version: daemonStatus.version,
              api_version: daemonStatus.api_version,
              endpoint: daemonStatus.endpoint,
              open_sessions: daemonStatus.open_sessions,
            }
          : null,
        session_id: snapshot.session?.id ?? "",
        lanes: snapshot.lanes.map((lane) => ({ name: lane.name, harness: lane.harness, status: lane.status })),
        events: snapshot.events.length,
      }),
    [daemonStatus, snapshot],
  );

  const submitFeedback = async () => {
    if (!summary.trim()) return;
    setBusy(true);
    setError(null);
    setFeedbackResult("");
    try {
      const result = await systemApi.feedback({
        summary: summary.trim(),
        snapshot: snapshotPreview as Record<string, unknown>,
      });
      setFeedbackResult(`Stored locally at ${result.path}`);
      setSummary("");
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
      title="Security"
      description="Local hardening status for the control plane: origin and session-token checks, static bearer mode, daemon endpoint, relay state, and a scrubbed bug-report export."
    >
      {demo ? (
        <div className="rounded-lg border border-state-governance/40 bg-state-governance/10 px-3 py-2 text-xs text-state-governance">
          Demo fixture is read-only. Security status is only meaningful with a live daemon.
        </div>
      ) : null}

      {live && securityState.loading && !security ? (
        <LoadingState label="Loading security status…" />
      ) : null}

      <div className="grid gap-6 md:grid-cols-2">
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <LockKeyhole className="size-4" /> Browser and bridge
            </CardTitle>
            <CardDescription>Applied by proxy.ts before any API route runs.</CardDescription>
          </CardHeader>
          <CardContent className="space-y-2 text-xs">
            <div className="flex items-center justify-between rounded-lg border border-border px-3 py-2">
              <span>Same-origin check on mutating requests</span>
              <span className="font-mono text-state-done">
                {security?.origin_guard ? "enabled" : "unknown"}
              </span>
            </div>
            <div className="flex items-center justify-between rounded-lg border border-border px-3 py-2">
              <span>Session token cookie</span>
              <span className="font-mono">openburrow_session · HttpOnly · SameSite=Strict</span>
            </div>
            <div className="flex items-center justify-between rounded-lg border border-border px-3 py-2">
              <span>Static bearer token</span>
              <span className="font-mono">
                {security?.static_bearer_required ? "required" : "not configured"}
              </span>
            </div>
            <div className="rounded-lg border border-border px-3 py-2">
              <p className="text-xs font-medium text-muted-foreground">Daemon endpoint</p>
              <p className="mt-1 break-all font-mono text-xs">
                {String(
                  (security?.daemon as Record<string, unknown> | undefined)?.endpoint ??
                    daemonStatus?.endpoint ??
                    "not connected",
                )}
              </p>
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <ShieldAlert className="size-4" /> Credentials and relay
            </CardTitle>
            <CardDescription>Values are never exposed to the browser.</CardDescription>
          </CardHeader>
          <CardContent className="space-y-2 text-xs">
            <div className="rounded-lg border border-border px-3 py-2">
              <p className="font-medium">Credential isolation</p>
              <p className="mt-1 text-muted-foreground">
                Harness processes receive only env variables named in their env_passthrough list. The dashboard sees names, not values.
              </p>
            </div>
            <div className="rounded-lg border border-border px-3 py-2">
              <p className="font-medium">Relay</p>
              <pre className="mt-1 overflow-auto rounded bg-secondary p-2 font-mono text-[11.5px]">
                {JSON.stringify(security?.relay ?? daemonStatus?.relay ?? { enabled: false }, null, 2)}
              </pre>
            </div>
            <div className="rounded-lg border border-border px-3 py-2">
              <p className="font-medium">Notifications</p>
              <pre className="mt-1 overflow-auto rounded bg-secondary p-2 font-mono text-[11.5px]">
                {JSON.stringify(security?.notifications ?? {}, null, 2)}
              </pre>
            </div>
          </CardContent>
        </Card>
      </div>

      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <Bug className="size-4" /> Scrubbed bug report
          </CardTitle>
          <CardDescription>
            Writes a local JSON snapshot under .openburrow/feedback/. Secrets are redacted before the request leaves the page.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-3">
          <div className="space-y-1">
            <Label htmlFor="feedback-summary">What went wrong?</Label>
            <Textarea
              id="feedback-summary"
              value={summary}
              onChange={(event) => setSummary(event.target.value)}
              placeholder="Describe the problem and what you expected instead."
            />
          </div>
          <details>
            <summary className="cursor-pointer text-xs text-muted-foreground">
              Preview scrubbed snapshot
            </summary>
            <pre className="mt-2 max-h-56 overflow-auto rounded bg-secondary p-3 font-mono text-[11.5px]">
              {JSON.stringify(snapshotPreview, null, 2)}
            </pre>
          </details>
          <Button disabled={busy || !summary.trim()} onClick={() => void submitFeedback()}>
            {busy ? "Saving…" : "Save bug report"}
          </Button>
          {feedbackResult ? (
            <p className="text-xs text-state-done">{feedbackResult}</p>
          ) : null}
          {error ? (
            <p className="text-xs text-state-failed">
              {error.code}: {error.message}
            </p>
          ) : null}
        </CardContent>
      </Card>
    </SessionPage>
  );
}
