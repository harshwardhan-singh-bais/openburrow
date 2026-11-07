import { callDaemon, DaemonBridgeError } from "@/lib/daemon-bridge";
import { handle, readJsonBody } from "@/lib/http";

export const dynamic = "force-dynamic";

/** Panic control: stop every running lane in the session. */
export async function POST(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
): Promise<Response> {
  const { id } = await params;
  const body = await readJsonBody(request);
  if (!body.ok) return body.response;
  const reason =
    typeof body.value.reason === "string" && body.value.reason.trim()
      ? body.value.reason.trim()
      : "panic stop requested from dashboard";

  return handle(async () => {
    const lanes = await callDaemon<Array<{ id: string; name?: string }>>("lane.status", {
      session: id,
    });
    const stopped: string[] = [];
    const failed: Array<{ lane_id: string; message: string }> = [];
    for (const lane of lanes) {
      try {
        await callDaemon("lane.stop", { session: id, lane: lane.id, reason });
        stopped.push(lane.id);
      } catch (cause) {
        failed.push({
          lane_id: lane.id,
          message: cause instanceof DaemonBridgeError ? cause.message : String(cause),
        });
      }
    }
    return { stopped, failed, total: lanes.length };
  });
}
