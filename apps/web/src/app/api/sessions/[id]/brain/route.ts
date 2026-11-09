import { callDaemon } from "@/lib/daemon-bridge";
import { fail, handle, readJsonBody } from "@/lib/http";

export const dynamic = "force-dynamic";

export async function GET(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
): Promise<Response> {
  const { id } = await params;
  const url = new URL(request.url);
  return handle(() =>
    callDaemon<unknown[]>("brain.list", {
      session: id,
      active_only: url.searchParams.get("active_only") !== "false",
      query: url.searchParams.get("query") ?? "",
      path: url.searchParams.get("path") ?? "",
    }),
  );
}

export async function POST(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
): Promise<Response> {
  const { id } = await params;
  const body = await readJsonBody(request);
  if (!body.ok) return body.response;
  const title = typeof body.value.title === "string" ? body.value.title.trim() : "";
  if (!title) {
    return fail(
      { code: "openburrow.web.missing_field", message: "a Brain entry needs a title", context: { field: "title" } },
      400,
    );
  }
  return handle(() =>
    callDaemon<Record<string, unknown>>("brain.add", {
      session: id,
      title,
      body: typeof body.value.body === "string" ? body.value.body : "",
      entry_type: typeof body.value.entry_type === "string" ? body.value.entry_type : "convention",
      anchor_path: typeof body.value.anchor_path === "string" ? body.value.anchor_path : "",
      anchor_symbol: typeof body.value.anchor_symbol === "string" ? body.value.anchor_symbol : "",
      anchor_commit: typeof body.value.anchor_commit === "string" ? body.value.anchor_commit : "",
      source_lane: typeof body.value.source_lane === "string" ? body.value.source_lane : "",
      source_harness: typeof body.value.source_harness === "string" ? body.value.source_harness : "",
      source_message_id: typeof body.value.source_message_id === "string" ? body.value.source_message_id : "",
      promoted_by: typeof body.value.promoted_by === "string" ? body.value.promoted_by : "human",
      confirmed_by: typeof body.value.confirmed_by === "string" ? body.value.confirmed_by : "",
      tags: Array.isArray(body.value.tags) ? body.value.tags.map(String) : [],
    }),
  );
}
