import { callDaemon } from "@/lib/daemon-bridge";
import { fail, handle, readJsonBody } from "@/lib/http";

export const dynamic = "force-dynamic";

export async function POST(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
): Promise<Response> {
  const { id } = await params;
  const body = await readJsonBody(request);
  if (!body.ok) return body.response;
  const reviewer = typeof body.value.reviewer === "string" ? body.value.reviewer.trim() : "";
  if (!reviewer) {
    return fail(
      {
        code: "openburrow.web.missing_field",
        message: "choose a reviewer lane",
        context: { field: "reviewer" },
      },
      400,
    );
  }
  return handle(() =>
    callDaemon<Record<string, unknown>>("review.request", {
      session: id,
      reviewer,
      from_lane: typeof body.value.from_lane === "string" ? body.value.from_lane : "",
      step: typeof body.value.step === "string" ? body.value.step : "",
      diff: typeof body.value.diff === "string" ? body.value.diff : "",
      decision: typeof body.value.decision === "string" ? body.value.decision : "accept",
      requested_change:
        typeof body.value.requested_change === "string" ? body.value.requested_change : "",
    }),
  );
}
