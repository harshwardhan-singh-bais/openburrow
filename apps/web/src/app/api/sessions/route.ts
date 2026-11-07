import { callDaemon } from "@/lib/daemon-bridge";
import { boolParam, fail, handle, readJsonBody } from "@/lib/http";

export const dynamic = "force-dynamic";

/**
 * List sessions.
 *
 * `open_only` defaults to true because that is what the board wants and because
 * it is the cheap query. The full list is one flag away rather than being a
 * second endpoint, since the shape is identical.
 */
export async function GET(request: Request): Promise<Response> {
  const params = new URL(request.url).searchParams;
  const openOnly = boolParam(params, "open_only", true);

  return handle(() => callDaemon<unknown[]>("session.list", { open_only: openOnly }));
}

/**
 * Create a session and start its lanes.
 *
 * The New Task screen submits goal, lanes and caps here; the daemon owns the
 * worktree, policy gate and adapter start. Validation only rejects the empty
 * cases that would produce a daemon error with less context.
 */
export async function POST(request: Request): Promise<Response> {
  const body = await readJsonBody(request);
  if (!body.ok) return body.response;

  const name = typeof body.value.name === "string" ? body.value.name.trim() : "";
  const description = typeof body.value.description === "string" ? body.value.description.trim() : "";
  if (!name) {
    return fail(
      {
        code: "openburrow.web.missing_field",
        message: "a session needs a name",
        hint: "The name appears in the sidebar, the bus summary and the reel.",
        context: { field: "name" },
      },
      400,
    );
  }
  if (!description) {
    return fail(
      {
        code: "openburrow.web.missing_field",
        message: "describe the task before starting",
        hint: "This description is what the lanes are asked to work on.",
        context: { field: "description" },
      },
      400,
    );
  }

  const rawLanes = Array.isArray(body.value.lanes) ? body.value.lanes : [];
  const lanes = rawLanes
    .filter((item): item is Record<string, unknown> => typeof item === "object" && item !== null)
    .map((item, index) => ({
      name:
        typeof item.name === "string" && item.name.trim()
          ? item.name.trim()
          : `lane-${index + 1}`,
      harness: typeof item.harness === "string" && item.harness.trim() ? item.harness.trim() : "mock",
      role: typeof item.role === "string" && item.role.trim() ? item.role.trim() : "peer",
      owner: typeof item.owner === "string" ? item.owner : "",
      claims: Array.isArray(item.claims) ? item.claims.map(String) : [],
    }));

  return handle(() =>
    callDaemon<Record<string, unknown>>("session.create", {
      name,
      description,
      owner: typeof body.value.owner === "string" ? body.value.owner : "",
      tags: Array.isArray(body.value.tags) ? body.value.tags.map(String) : [],
      lanes,
    }),
  );
}
