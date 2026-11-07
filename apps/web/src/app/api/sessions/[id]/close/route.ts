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
    callDaemon<Record<string, unknown>>("session.close", {
      session: id,
      summary: typeof body.value.summary === "string" ? body.value.summary : "",
      reason: typeof body.value.reason === "string" ? body.value.reason : "",
    }),
  );
}
