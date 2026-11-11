"use client";

import { useState } from "react";
import { Play, ShieldCheck } from "lucide-react";

import { SessionPage } from "@/components/session-page";
import { useSession } from "@/components/session-provider";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input, Label } from "@/components/ui/input";
import { LoadingState } from "@/components/ui/states";
import { ApiError, policy as policyApi, type PolicyCheckResult } from "@/lib/api";
import { usePoll } from "@/lib/use-poll";

export default function PolicyPage() {
  const { demo, daemonStatus } = useSession();
  const live = !demo && daemonStatus !== null;
  const policyState = usePoll((signal) => policyApi.show(signal), {
    intervalMs: 10_000,
    enabled: live,
  });
  const policy = policyState.data;
  const [command, setCommand] = useState("");
  const [path, setPath] = useState("");
  const [role, setRole] = useState("");
  const [result, setResult] = useState<PolicyCheckResult | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<ApiError | null>(null);

  const check = async () => {
    setBusy(true);
    setError(null);
    try {
      setResult(
        await policyApi.check({
          command: command.trim(),
          path: path.trim(),
          role: role.trim(),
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

  const diagnostics = Array.isArray(policy?.diagnostics) ? (policy.diagnostics as unknown[]) : [];

  return (
    <SessionPage
      title="Policy Gate"
      description="The same PolicyGate object the daemon consults before starting a lane. Dry-run a command, path, and role to see what enforcement would do — without running anything."
    >
      {demo ? (
        <div className="rounded-lg border border-state-governance/40 bg-state-governance/10 px-3 py-2 text-xs text-state-governance">
          Demo fixture is read-only. Connect a daemon to inspect the effective policy.
        </div>
      ) : null}

      <div className="grid gap-6 lg:grid-cols-2">
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <ShieldCheck className="size-4" /> Dry-run the gate
            </CardTitle>
            <CardDescription>Nothing executes. The result is the verdict the gate would return.</CardDescription>
          </CardHeader>
          <CardContent className="space-y-3">
            <div className="space-y-1">
              <Label htmlFor="policy-command">Command</Label>
              <Input
                id="policy-command"
                value={command}
                onChange={(event) => setCommand(event.target.value)}
                placeholder="rm -rf build/"
                className="font-mono"
              />
            </div>
            <div className="grid gap-5 sm:grid-cols-2">
              <div className="space-y-1">
                <Label htmlFor="policy-path">Path</Label>
                <Input
                  id="policy-path"
                  value={path}
                  onChange={(event) => setPath(event.target.value)}
                  placeholder="src/checkout/cart.ts"
                  className="font-mono"
                />
              </div>
              <div className="space-y-1">
                <Label htmlFor="policy-role">Role</Label>
                <Input
                  id="policy-role"
                  value={role}
                  onChange={(event) => setRole(event.target.value)}
                  placeholder="peer"
                />
              </div>
            </div>
            <Button disabled={demo || busy} onClick={() => void check()}>
              <Play className="size-3.5" /> {busy ? "Checking…" : "Check verdict"}
            </Button>
            {error ? (
              <div className="rounded-lg border border-state-failed/40 bg-state-failed/10 px-3 py-2 text-xs text-state-failed">
                {error.code}: {error.message}
              </div>
            ) : null}
            {result ? (
              <div
                className={`rounded-lg border p-3 text-xs ${
                  result.allowed
                    ? "border-state-done/50 bg-state-done/10"
                    : "border-state-failed/50 bg-state-failed/10"
                }`}
              >
                <p className="font-mono text-sm font-semibold">
                  {result.allowed ? "ALLOWED" : "DENIED"}
                </p>
                {result.reason ? <p className="mt-1">{result.reason}</p> : null}
                <div className="mt-2 flex flex-wrap gap-2 font-mono text-[11.5px] text-muted-foreground">
                  {result.rule ? <span>rule {result.rule}</span> : null}
                  {typeof result.enforce === "boolean" ? (
                    <span>enforce={String(result.enforce)}</span>
                  ) : null}
                  {result.verdict ? <span>verdict {result.verdict}</span> : null}
                </div>
              </div>
            ) : null}
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>Effective policy</CardTitle>
            <CardDescription>Read from the daemon policy file and settings; diagnostics list options that would do nothing.</CardDescription>
          </CardHeader>
          <CardContent>
            {!live ? (
              <p className="text-xs text-muted-foreground">No live daemon connected.</p>
            ) : policyState.loading && !policy ? (
              <LoadingState label="Loading policy…" />
            ) : (
              <div className="space-y-3">
                {diagnostics.length > 0 ? (
                  <ul className="space-y-1">
                    {diagnostics.map((item, index) => (
                      <li
                        key={index}
                        className="rounded-lg border border-state-blocked/40 bg-state-blocked/10 px-2 py-1 text-xs"
                      >
                        {typeof item === "string" ? item : JSON.stringify(item)}
                      </li>
                    ))}
                  </ul>
                ) : null}
                <pre className="max-h-[30rem] overflow-auto rounded bg-secondary p-3 font-mono text-xs">
                  {JSON.stringify(policy ?? {}, null, 2)}
                </pre>
              </div>
            )}
          </CardContent>
        </Card>
      </div>
    </SessionPage>
  );
}
