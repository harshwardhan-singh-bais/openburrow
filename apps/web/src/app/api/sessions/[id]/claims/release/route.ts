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
  const resource = typeof body.value.resource === "string" ? body.value.resource.trim() : "";
  if (!resource) {
    return fail(
      {
        code: "openburrow.web.missing_field",
        message: "which resource should be released?",
        context: { field: "resource" },
      },
      400,
    );
  }
  return handle(() =>
    callDaemon<Record<string, unknown>>("claim.release", {
      session: id,
      resource,
      reason: typeof body.value.reason === "string" ? body.value.reason : "released",
    }),
  );
}
