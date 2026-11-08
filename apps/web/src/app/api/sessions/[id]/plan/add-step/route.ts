import { callDaemon } from "@/lib/daemon-bridge";
import { handle, readJsonBody } from "@/lib/http";

export const dynamic = "force-dynamic";

export async function POST(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
): Promise<Response> {
  const { id } = await params;
  const body = await readJsonBody(request);
  if (!body.ok) return body.response;
  return handle(() =>
    callDaemon<Record<string, unknown>>("plan.add_step", {
      session: id,
      title: typeof body.value.title === "string" ? body.value.title : "",
      description: typeof body.value.description === "string" ? body.value.description : "",
      after: typeof body.value.after === "string" ? body.value.after : "",
      depends_on: Array.isArray(body.value.depends_on) ? body.value.depends_on.map(String) : [],
      target_paths: Array.isArray(body.value.target_paths) ? body.value.target_paths.map(String) : [],
      owner_lane: typeof body.value.owner_lane === "string" ? body.value.owner_lane : "",
      estimated_effort: typeof body.value.estimated_effort === "string" ? body.value.estimated_effort : "",
    }),
  );
}
