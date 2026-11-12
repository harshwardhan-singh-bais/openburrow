"use client";

import { RefreshCw, Package } from "lucide-react";

import { SessionPage } from "@/components/session-page";
import { useSession } from "@/components/session-provider";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { EmptyState, ErrorState, LoadingState } from "@/components/ui/states";
import { system as systemApi } from "@/lib/api";
import { usePoll } from "@/lib/use-poll";

export default function RegistryPage() {
  const { demo } = useSession();
  const state = usePoll((signal) => systemApi.registry(signal), {
    intervalMs: 15_000,
    enabled: !demo,
  });
  const payload = state.data;

  return (
    <SessionPage
      title="Adapter Registry"
      description="Community adapter directory configured by OPENBURROW_ADAPTER_REGISTRY_URL. Entries are untrusted metadata until an operator installs and verifies them."
      actions={
        <Button variant="outline" size="sm" onClick={state.refresh}>
          <RefreshCw className="size-3.5" /> Refresh
        </Button>
      }
    >
      {demo ? (
        <div className="rounded-lg border border-state-governance/40 bg-state-governance/10 px-3 py-2 text-xs text-state-governance">
          Demo fixture is read-only.
        </div>
      ) : null}

      {!demo && state.loading && !payload ? (
        <LoadingState label="Fetching registry…" />
      ) : !demo && state.error && !payload ? (
        <ErrorState error={state.error} onRetry={state.refresh} title="Could not read registry" />
      ) : !payload?.configured ? (
        <EmptyState
          title="No registry configured"
          description="Set OPENBURROW_ADAPTER_REGISTRY_URL to a JSON index of adapter packages, then restart the dashboard server."
          action={
            <code className="rounded bg-secondary px-2 py-1 font-mono text-xs">
              OPENBURROW_ADAPTER_REGISTRY_URL=https://example.invalid/adapters.json
            </code>
          }
        />
      ) : payload.adapters.length === 0 ? (
        <EmptyState
          title="Registry returned no adapters"
          description={payload.reason || "The configured URL answered with an empty list."}
        />
      ) : (
        <div className="grid gap-5 md:grid-cols-2">
          {payload.adapters.map((adapter) => (
            <Card key={`${adapter.name}-${adapter.version ?? "0"}`}>
              <CardHeader>
                <CardTitle className="flex flex-wrap items-center gap-2">
                  <Package className="size-4" />
                  {adapter.name}
                  {adapter.version ? (
                    <span className="font-mono text-[11.5px] font-normal text-muted-foreground">
                      v{adapter.version}
                    </span>
                  ) : null}
                  <span className="rounded bg-secondary px-1.5 py-0.5 font-mono text-[11.5px]">
                    {adapter.trust ?? "unverified"}
                  </span>
                </CardTitle>
                <CardDescription>{adapter.description ?? "No description provided."}</CardDescription>
              </CardHeader>
              <CardContent className="space-y-2 text-xs">
                <div className="flex flex-wrap gap-1">
                  {(adapter.harnesses ?? []).map((harness) => (
                    <span key={harness} className="rounded border border-border px-1.5 py-0.5 font-mono text-[11.5px]">
                      {harness}
                    </span>
                  ))}
                </div>
                {adapter.docs ? (
                  <p className="break-all font-mono text-xs text-muted-foreground">{adapter.docs}</p>
                ) : null}
              </CardContent>
            </Card>
          ))}
        </div>
      )}
    </SessionPage>
  );
}
