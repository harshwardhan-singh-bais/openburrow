"use client";

import { useState } from "react";
import { Plug, Send, ShieldCheck } from "lucide-react";

import { SessionPage } from "@/components/session-page";
import { useSession } from "@/components/session-provider";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input, Label, Textarea } from "@/components/ui/input";
import { LoadingState } from "@/components/ui/states";
import { ApiError, hooks as hooksApi } from "@/lib/api";
import { usePoll } from "@/lib/use-poll";

export default function IntegrationsPage() {
  const { demo, daemonStatus, activeSessionId } = useSession();
  const live = !demo && daemonStatus !== null;
  const hooksState = usePoll((signal) => hooksApi.list(signal), {
    intervalMs: 10_000,
    enabled: live,
  });
  const hooks = hooksState.data ?? [];
  const [body, setBody] = useState('{"event":"deploy","summary":"deploy finished"}');
  const [signature, setSignature] = useState("");
  const [secret, setSecret] = useState("");
  const [result, setResult] = useState<Record<string, unknown> | null>(null);
  const [error, setError] = useState<ApiError | null>(null);
  const [busy, setBusy] = useState(false);

  const verify = async () => {
    setBusy(true);
    setError(null);
    setResult(null);
    try {
      setResult(
        await hooksApi.verifyWebhook({
          body,
          signature: signature.trim(),
          secret: secret.trim(),
          session: activeSessionId,
        }),
      );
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
      title="Integrations"
      description="Daemon hooks and inbound webhooks. Verify an HMAC-signed payload before a webhook is allowed to dispatch onto the bus."
    >
      {demo ? (
        <div className="rounded-lg border border-state-governance/40 bg-state-governance/10 px-3 py-2 text-xs text-state-governance">
          Demo fixture is read-only. Hook and webhook actions need a live daemon.
        </div>
      ) : null}

      <div className="grid gap-6 lg:grid-cols-2">
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <Plug className="size-4" /> Loaded hooks ({hooks.length})
            </CardTitle>
            <CardDescription>Hooks from the daemon hooks file, loaded by the notifier.</CardDescription>
          </CardHeader>
          <CardContent>
            {live && hooksState.loading && hooks.length === 0 ? (
              <LoadingState label="Loading hooks…" />
            ) : hooks.length === 0 ? (
              <p className="text-xs text-muted-foreground">
                No hooks loaded. Add one in the hooks file and restart the daemon.
              </p>
            ) : (
              <ul className="space-y-2">
                {hooks.map((hook) => (
                  <li key={hook.name} className="rounded-lg border border-border p-2">
                    <p className="text-sm font-medium">{hook.name}</p>
                    <p className="mt-0.5 break-all font-mono text-xs text-muted-foreground">
                      {hook.command}
                    </p>
                    <div className="mt-1 flex flex-wrap gap-1">
                      {(hook.on ?? []).map((event) => (
                        <span key={event} className="rounded bg-secondary px-1.5 py-0.5 font-mono text-[11.5px]">
                          {event}
                        </span>
                      ))}
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <Send className="size-4" /> Test a webhook
            </CardTitle>
            <CardDescription>
              Compute the signature with the daemon webhook secret (or type a secret to test locally). A valid webhook emits webhook.received.
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-3">
            <div className="space-y-1">
              <Label htmlFor="webhook-body">Payload JSON</Label>
              <Textarea
                id="webhook-body"
                value={body}
                onChange={(event) => setBody(event.target.value)}
                className="font-mono text-xs"
              />
            </div>
            <div className="grid gap-5 sm:grid-cols-2">
              <div className="space-y-1">
                <Label htmlFor="webhook-signature">Signature (hex)</Label>
                <Input
                  id="webhook-signature"
                  value={signature}
                  onChange={(event) => setSignature(event.target.value)}
                  className="font-mono"
                  placeholder="sha256=…"
                />
              </div>
              <div className="space-y-1">
                <Label htmlFor="webhook-secret">Secret override</Label>
                <Input
                  id="webhook-secret"
                  value={secret}
                  onChange={(event) => setSecret(event.target.value)}
                  type="password"
                  className="font-mono"
                  placeholder="leave blank to use daemon setting"
                />
              </div>
            </div>
            <Button disabled={demo || busy} onClick={() => void verify()}>
              <ShieldCheck className="size-3.5" /> {busy ? "Verifying…" : "Verify and dispatch"}
            </Button>
            {error ? (
              <p className="text-xs text-state-failed">
                {error.code}: {error.message}
              </p>
            ) : null}
            {result ? (
              <div
                className={`rounded-lg border p-2 text-xs ${
                  result.valid
                    ? "border-state-done/50 bg-state-done/10"
                    : "border-state-failed/50 bg-state-failed/10"
                }`}
              >
                <p className="font-mono">
                  valid={String(result.valid)} dispatched={String(result.dispatched)}
                </p>
                {result.reason ? <p className="mt-1">{String(result.reason)}</p> : null}
              </div>
            ) : null}
          </CardContent>
        </Card>
      </div>

      <Card>
        <CardHeader>
          <CardTitle>Event hook families</CardTitle>
          <CardDescription>Hooks match event types and wildcard families configured in OPENBURROW_HOOKS_FILE.</CardDescription>
        </CardHeader>
        <CardContent className="grid gap-2 text-xs sm:grid-cols-2 lg:grid-cols-3">
          {[
            "approval.awaiting → human gate",
            "governance.flag → authority issue",
            "lane.crashed → supervisor recovery",
            "handoff.assigned_human → human inbox",
            "negotiation.escalated → negotiation theatre",
            "webhook.received → inbound integration",
          ].map((line) => (
            <div key={line} className="rounded-xl bg-muted/45 px-3 py-2 font-mono text-xs">
              {line}
            </div>
          ))}
        </CardContent>
      </Card>
    </SessionPage>
  );
}
