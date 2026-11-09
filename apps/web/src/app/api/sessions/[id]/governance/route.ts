import { callDaemon } from "@/lib/daemon-bridge";
import { handle } from "@/lib/http";

export const dynamic = "force-dynamic";

/**
 * Accountability report, attacks-caught scorecard and the delegation list for a
 * session. The delegation list answers the cross-person question on the
 * Governance page: who may ask whose agent to do what, and on whose authority.
 */
export async function GET(
  _request: Request,
  { params }: { params: Promise<{ id: string }> },
): Promise<Response> {
  const { id } = await params;
  return handle(async () => {
    const [audit, scorecard, delegations] = await Promise.all([
      callDaemon<Record<string, unknown>>("governance.audit", { session: id }),
      callDaemon<Record<string, unknown>>("governance.scorecard", { session: id }),
      callDaemon<Record<string, unknown>>("delegation.list", { session: id }),
    ]);
    return { audit, scorecard, delegations };
  });
}
