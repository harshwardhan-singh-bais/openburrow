import { callDaemon } from "@/lib/daemon-bridge";
import { handle, readJsonBody } from "@/lib/http";

export const dynamic = "force-dynamic";

export async function POST(
  request: Request,
  { params }: { params: Promise<{ lessonId: string }> },
): Promise<Response> {
  const { lessonId } = await params;
  const body = await readJsonBody(request);
  if (!body.ok) return body.response;
  return handle(() =>
    callDaemon<Record<string, unknown>>("lessons.retire", {
      lesson: lessonId,
      reason: typeof body.value.reason === "string" ? body.value.reason : "retired from dashboard",
    }),
  );
}
