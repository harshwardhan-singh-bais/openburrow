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
    callDaemon<Record<string, unknown>>("handoff.assign", {
      session: id,
      step: typeof body.value.step === "string" ? body.value.step : "",
      teammate: typeof body.value.teammate === "string" ? body.value.teammate : "",
      reason: typeof body.value.reason === "string" ? body.value.reason : "",
    }),
  );
}
