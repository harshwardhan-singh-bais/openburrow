import { callDaemon, describeEndpoint, resolveRepoRoot } from "@/lib/daemon-bridge";
import { handle } from "@/lib/http";
import { WEB_API_VERSION } from "@/lib/version";

export const dynamic = "force-dynamic";

/** Local hardening and identity status for the Security page. */
export async function GET(): Promise<Response> {
  return handle(async () => {
    let status: Record<string, unknown> = {};
    let health: Record<string, unknown> = {};
    try {
      status = await callDaemon<Record<string, unknown>>("daemon.status");
      health = await callDaemon<Record<string, unknown>>("daemon.health");
    } catch {
      status = {};
    }
    const settings = (health.notifications ?? {}) as Record<string, unknown>;
    return {
      origin_guard: true,
      session_cookie: { name: "openburrow_session", http_only: true, same_site: "strict" },
      static_bearer_required: Boolean(process.env.OPENBURROW_WEB_TOKEN?.trim()),
      daemon: {
        endpoint: describeEndpoint(),
        repo_root: resolveRepoRoot(),
        version: status.version ?? null,
        api_version: status.api_version ?? null,
        web_api_version: WEB_API_VERSION,
      },
      relay: status.relay ?? { enabled: false },
      notifications: settings,
      credential_isolation: {
        mode: "per_adapter_env_passthrough",
        note: "Harness processes receive only their declared env_passthrough credentials; the dashboard never sees key values.",
      },
    };
  });
}
