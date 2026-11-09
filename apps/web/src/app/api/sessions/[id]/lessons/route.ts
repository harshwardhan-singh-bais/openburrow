import { callDaemon } from "@/lib/daemon-bridge";
import { handle, readJsonBody } from "@/lib/http";

export const dynamic = "force-dynamic";

export async function GET(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
): Promise<Response> {
  const { id } = await params;
  const url = new URL(request.url);
  return handle(() =>
    callDaemon<unknown[]>("lessons.list", {
      session: id,
      query: url.searchParams.get("query") ?? "",
      scope: url.searchParams.get("scope") ?? "",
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
  return handle(() =>
    callDaemon<Record<string, unknown>>("lessons.promote", {
      session: id,
      title: typeof body.value.title === "string" ? body.value.title : "",
      body: typeof body.value.body === "string" ? body.value.body : "",
      trigger: typeof body.value.trigger === "string" ? body.value.trigger : "",
      remedy: typeof body.value.remedy === "string" ? body.value.remedy : "",
      scope: typeof body.value.scope === "string" ? body.value.scope : "session",
      ttl_days: typeof body.value.ttl_days === "number" ? body.value.ttl_days : undefined,
      source_lane: typeof body.value.source_lane === "string" ? body.value.source_lane : "",
      source_harness: typeof body.value.source_harness === "string" ? body.value.source_harness : "",
      promoted_by: typeof body.value.promoted_by === "string" ? body.value.promoted_by : "human",
    }),
  );
}
