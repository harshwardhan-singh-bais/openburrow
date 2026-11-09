import { callDaemon } from "@/lib/daemon-bridge";
import { handle, readJsonBody } from "@/lib/http";

export const dynamic = "force-dynamic";

export async function POST(request: Request): Promise<Response> {
  const body = await readJsonBody(request);
  if (!body.ok) return body.response;
  return handle(() =>
    callDaemon<Record<string, unknown>>("notify.test", {
      session: typeof body.value.session === "string" ? body.value.session : "",
      summary: typeof body.value.summary === "string" ? body.value.summary : "OpenBurrow notification test",
    }),
  );
}
