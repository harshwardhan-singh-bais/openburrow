import { callDaemon } from "@/lib/daemon-bridge";
import { handle } from "@/lib/http";

export const dynamic = "force-dynamic";

export async function GET(): Promise<Response> {
  return handle(() => callDaemon<Record<string, unknown>>("governance.policy_show"));
}
