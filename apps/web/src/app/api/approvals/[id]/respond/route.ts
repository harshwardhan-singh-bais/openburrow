import { callDaemon } from "@/lib/daemon-bridge";
import { handle, readJsonBody } from "@/lib/http";

export const dynamic = "force-dynamic";

/** Approve, edit-then-approve, or deny one approval. */
export async function POST(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
): Promise<Response> {
  const { id } = await params;
  const body = await readJsonBody(request);
  if (!body.ok) return body.response;

  return handle(() =>
    callDaemon<Record<string, unknown>>("approvals.respond", {
      approval: id,
      deny: Boolean(body.value.deny),
      edited_action:
        typeof body.value.edited_action === "string" ? body.value.edited_action : "",
      note: typeof body.value.note === "string" ? body.value.note : "",
      by: typeof body.value.by === "string" ? body.value.by : "",
    }),
  );
}
