import { callDaemon } from "@/lib/daemon-bridge";
import { fail, handle, readJsonBody } from "@/lib/http";

export const dynamic = "force-dynamic";

/** Human message injected into a session's A2A thread. */
export async function POST(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
): Promise<Response> {
  const { id } = await params;
  const body = await readJsonBody(request);
  if (!body.ok) return body.response;

  const text = typeof body.value.body === "string" ? body.value.body.trim() : "";
  if (!text) {
    return fail(
      {
        code: "openburrow.web.missing_field",
        message: "write a message first",
        context: { field: "body" },
      },
      400,
    );
  }
  const recipients = Array.isArray(body.value.recipients)
    ? body.value.recipients.map(String)
    : [];

  return handle(() =>
    callDaemon<Record<string, unknown>>("bus.message", {
      session: id,
      body: text,
      sender_human:
        typeof body.value.sender_human === "string" && body.value.sender_human.trim()
          ? body.value.sender_human.trim()
          : "operator",
      subject: typeof body.value.subject === "string" ? body.value.subject : "",
      recipients,
      requires_reply: Boolean(body.value.requires_reply),
      priority: typeof body.value.priority === "string" ? body.value.priority : "informative",
      intent: typeof body.value.intent === "string" ? body.value.intent : "inform",
    }),
  );
}
