import { callDaemon } from "@/lib/daemon-bridge";
import { handle } from "@/lib/http";

export const dynamic = "force-dynamic";

export async function GET(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
): Promise<Response> {
  const { id } = await params;
  const limit = new URL(request.url).searchParams.get("limit") ?? "40";
  return handle(() => callDaemon<Record<string, unknown>>("git.inspect", { session: id, limit }));
}
