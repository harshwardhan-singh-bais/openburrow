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
  return handle(() =>
    callDaemon<Record<string, unknown>>("handoff.offer", {
      session: id,
      step: typeof body.value.step === "string" ? body.value.step : "",
      from_lane: typeof body.value.from_lane === "string" ? body.value.from_lane : "",
      to_lane: typeof body.value.to_lane === "string" ? body.value.to_lane : "",
      note: typeof body.value.note === "string" ? body.value.note : "",
    }),
  );
}
