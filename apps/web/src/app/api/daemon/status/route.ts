import { callDaemon, describeEndpoint } from "@/lib/daemon-bridge";
import { handle } from "@/lib/http";
import { WEB_API_VERSION } from "@/lib/version";

export const dynamic = "force-dynamic";

/**
 * Daemon liveness and identity, plus the bridge API version handshake.
 */
export async function GET(): Promise<Response> {
  return handle(async () => {
    const status = await callDaemon<Record<string, unknown>>("daemon.status");
    return {
      ...status,
      bridge: describeEndpoint(),
      web_api_version: WEB_API_VERSION,
    };
  });
}
