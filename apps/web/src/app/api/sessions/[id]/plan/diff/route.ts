import { callDaemon } from "@/lib/daemon-bridge";
import { handle } from "@/lib/http";

export const dynamic = "force-dynamic";

export async function GET(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
): Promise<Response> {
  const { id } = await params;
  const version = Number(new URL(request.url).searchParams.get("version") ?? 1);
  return handle(() => callDaemon<Record<string, unknown>>("plan.diff", { session: id, version }));
}
