import { callDaemon } from "@/lib/daemon-bridge";
import { handle, readJsonBody } from "@/lib/http";

export const dynamic = "force-dynamic";

export async function POST(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
): Promise<Response> {
  const { id } = await params;
  const body = await readJsonBody(request);
  if (!body.ok) return body.response;
  if (typeof body.value.harness === "string" && body.value.harness.trim()) {
    return handle(() =>
      callDaemon<Record<string, unknown>>("recovery.reset_breaker", {
        session: id,
        harness: body.value.harness,
      }),
    );
  }
  return handle(() =>
    callDaemon<Record<string, unknown>>("recovery.clear_dead_letter", {
      session: id,
      lane: typeof body.value.lane === "string" ? body.value.lane : "",
    }),
  );
}
