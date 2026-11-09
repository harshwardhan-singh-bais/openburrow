import { callDaemon } from "@/lib/daemon-bridge";
import { handle, readJsonBody } from "@/lib/http";

export const dynamic = "force-dynamic";

export async function POST(request: Request): Promise<Response> {
  const body = await readJsonBody(request);
  if (!body.ok) return body.response;
  return handle(() =>
    callDaemon<Record<string, unknown>>("webhook.verify", {
      body: typeof body.value.body === "string" ? body.value.body : "",
      signature: typeof body.value.signature === "string" ? body.value.signature : "",
      secret: typeof body.value.secret === "string" ? body.value.secret : "",
      session: typeof body.value.session === "string" ? body.value.session : "",
    }),
  );
}
