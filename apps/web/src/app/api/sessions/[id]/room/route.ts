import { callDaemon } from "@/lib/daemon-bridge";
import { handle, readJsonBody } from "@/lib/http";

export const dynamic = "force-dynamic";

/**
 * The group-chat room: peers, shared task list and spend, plus the mutating
 * room controls. Server-side only, like every bridge route; the browser never
 * dials the daemon socket.
 */
export async function GET(
  _request: Request,
  { params }: { params: Promise<{ id: string }> },
): Promise<Response> {
  const { id } = await params;
  return handle(async () => {
    const [peers, tasks, usage] = await Promise.all([
      callDaemon<Record<string, unknown>>("chat.peers", { session: id }),
      callDaemon<Array<Record<string, unknown>>>("chat.task_list", { session: id }),
      callDaemon<Record<string, unknown>>("chat.usage", { session: id }),
    ]);
    return { peers, tasks, usage };
  });
}

export async function POST(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
): Promise<Response> {
  const { id } = await params;
  const body = await readJsonBody(request);
  if (!body.ok) return body.response;
  const action = typeof body.value.action === "string" ? body.value.action : "";
  return handle(async () => {
    switch (action) {
      case "task.create":
        return callDaemon<Record<string, unknown>>("chat.task_create", {
          session: id,
          title: typeof body.value.title === "string" ? body.value.title : "",
          description:
            typeof body.value.description === "string" ? body.value.description : "",
          assignee: typeof body.value.assignee === "string" ? body.value.assignee : "",
          sender_human: typeof body.value.by === "string" ? body.value.by : "human",
        });
      case "task.update":
        return callDaemon<Record<string, unknown>>("chat.task_update", {
          session: id,
          task: typeof body.value.task === "string" ? body.value.task : "",
          action: typeof body.value.taskAction === "string" ? body.value.taskAction : "",
          status: typeof body.value.status === "string" ? body.value.status : "",
          assignee: typeof body.value.assignee === "string" ? body.value.assignee : "",
          title: typeof body.value.title === "string" ? body.value.title : "",
          description:
            typeof body.value.description === "string" ? body.value.description : "",
          sender_human: typeof body.value.by === "string" ? body.value.by : "human",
        });
      case "fan":
        return callDaemon<Record<string, unknown>>("chat.fan", {
          session: id,
          task: typeof body.value.title === "string" ? body.value.title : "",
          to: Array.isArray(body.value.to)
            ? body.value.to.filter((t): t is string => typeof t === "string")
            : [],
          sender_human: typeof body.value.by === "string" ? body.value.by : "human",
        });
      case "quiet":
        return callDaemon<Record<string, unknown>>("chat.quiet", {
          session: id,
          lane: typeof body.value.lane === "string" ? body.value.lane : "",
          quiet: body.value.quiet !== false,
        });
      case "stop":
        return callDaemon<Record<string, unknown>>("chat.stop", {
          session: id,
          reason: typeof body.value.reason === "string" ? body.value.reason : "",
        });
      case "resume":
        return callDaemon<Record<string, unknown>>("chat.resume", {
          session: id,
          by: typeof body.value.by === "string" ? body.value.by : "human",
        });
      case "answer":
        return callDaemon<Record<string, unknown>>("chat.respond_human", {
          session: id,
          task: typeof body.value.task === "string" ? body.value.task : "",
          answer: typeof body.value.answer === "string" ? body.value.answer : "",
          by: typeof body.value.by === "string" ? body.value.by : "human",
        });
      default:
        return { ok: false, error: `unknown room action ${action}` };
    }
  });
}
