import { callDaemon } from "@/lib/daemon-bridge";
import { handle, readJsonBody } from "@/lib/http";

export const dynamic = "force-dynamic";

export async function POST(
  request: Request,
  { params }: { params: Promise<{ id: string; laneId: string }> },
): Promise<Response> {
  const { id, laneId } = await params;
  const body = await readJsonBody(request);
  if (!body.ok) return body.response;
  return handle(() =>
    callDaemon<Record<string, unknown>>("lane.rollback", {
      session: id,
      lane: laneId,
      path: typeof body.value.path === "string" ? body.value.path : "",
    }),
  );
}
