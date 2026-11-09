import { callDaemon } from "@/lib/daemon-bridge";
import { handle, readJsonBody } from "@/lib/http";

export const dynamic = "force-dynamic";

export async function POST(request: Request): Promise<Response> {
  const body = await readJsonBody(request);
  if (!body.ok) return body.response;
  return handle(() =>
    callDaemon<Record<string, unknown>>("governance.policy_check", {
      command: typeof body.value.command === "string" ? body.value.command : "",
      path: typeof body.value.path === "string" ? body.value.path : "",
      role: typeof body.value.role === "string" ? body.value.role : "",
    }),
  );
}
