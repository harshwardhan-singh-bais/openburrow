import { callDaemon } from "@/lib/daemon-bridge";
import { fail, handle } from "@/lib/http";

export const dynamic = "force-dynamic";

/** Export a session, its bus window, Brain and audit ledger as one JSON document. */
export async function GET(request: Request): Promise<Response> {
  const session = new URL(request.url).searchParams.get("session") ?? "";
  if (!session) {
    return fail(
      { code: "openburrow.web.missing_parameter", message: "session is required", context: { parameter: "session" } },
      400,
    );
  }
  return handle(async () => {
    const [show, events, brain, audit] = await Promise.all([
      callDaemon<Record<string, unknown>>("session.show", { session }),
      callDaemon<unknown[]>("bus.tail", { session, since_seq: 0, limit: 10000 }),
      callDaemon<unknown[]>("brain.list", { session }),
      callDaemon<Record<string, unknown>>("governance.audit", { session }),
    ]);
    return {
      exported_at: new Date().toISOString(),
      session: show,
      events,
      brain,
      audit,
    };
  });
}
