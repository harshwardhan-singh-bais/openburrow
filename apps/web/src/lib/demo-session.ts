import type { PlanView, ClaimView } from "@/lib/api";
import type { A2ATask, Approval, BusEvent, Lane, Session } from "@/types/openburrow";

/**
 * Deterministic demo session.
 *
 * The demo is a fixture, not a live source: every screen that renders it carries
 * a Demo badge, and the fixture deliberately uses the same event shapes the
 * daemon writes. It exists so the dashboard can be evaluated before a harness is
 * installed, without pretending a daemon is running.
 */
export const DEMO_SESSION_ID = "sess_demo_burrow";

// Anchored to load time so the fixture reads like a session that just happened
// instead of showing an arbitrary old date. Sequence numbers and content stay
// deterministic; only the wall clock moves.
const BASE_MS = Date.now() - 32_000;

function at(seconds: number): string {
  return new Date(BASE_MS + seconds * 1000).toISOString();
}

function event(
  seq: number,
  offset: number,
  event_type: string,
  summary: string,
  lane_id: string | null,
  payload: Record<string, unknown> = {},
  priority = "informative",
): BusEvent {
  return {
    seq,
    event_type,
    session_id: DEMO_SESSION_ID,
    lane_id,
    summary,
    payload,
    id: `evt_demo_${String(seq).padStart(3, "0")}`,
    created_at: at(offset),
    priority,
  };
}

export interface DemoSnapshot {
  session: Session;
  lanes: Lane[];
  tasks: A2ATask[];
  approvals: Approval[];
  events: BusEvent[];
  plan: PlanView;
  claims: ClaimView[];
}

export function demoSnapshot(): DemoSnapshot {
  const session: Session = {
    id: DEMO_SESSION_ID,
    name: "Checkout hardening — demo",
    description: "Harden cart pricing, add retry-safe payment intent tests, and review the checkout boundary.",
    status: "active",
    branch: "burrow/demo-checkout",
    base_branch: "main",
    owner: "operator@local",
    tags: ["demo", "checkout"],
    created_at: at(0),
  };

  // Several agents of the same harness on purpose: the world draws one avatar
  // per lane, not one per harness.
  // Agents are peers with no job assigned: names are just who they are
  // (harness + number), and the room briefing never imposes a title. Roles are
  // optional labels a human can set later, so plan/step ownership lives on the
  // Plan page, not in the agent list here.
  const extra = (
    id: string,
    name: string,
    harness: string,
    status: Lane["status"],
    claim: string,
    minute: number,
  ): Lane => ({
    id,
    session_id: DEMO_SESSION_ID,
    name,
    harness,
    role: "peer",
    status,
    owner: "operator@local",
    claims: [claim],
    branch: "burrow/demo-checkout",
    worktree: `.openburrow/worktrees/${id.replace("lane_", "")}`,
    created_at: at(minute),
    started_at: at(minute),
  });

  const lanes: Lane[] = [
    {
      id: "lane_demo_claude",
      session_id: DEMO_SESSION_ID,
      name: "claude-1",
      harness: "claude-code",
      role: "peer",
      status: "working",
      owner: "operator@local",
      claims: ["src/checkout/cart.ts"],
      branch: "burrow/demo-checkout",
      worktree: ".openburrow/worktrees/demo-claude",
      created_at: at(1),
      started_at: at(2),
    },
    {
      id: "lane_demo_codex",
      session_id: DEMO_SESSION_ID,
      name: "codex-1",
      harness: "codex",
      role: "peer",
      status: "negotiating",
      owner: "operator@local",
      claims: ["src/checkout/*"],
      branch: "burrow/demo-checkout",
      worktree: ".openburrow/worktrees/demo-codex",
      created_at: at(1),
      started_at: at(3),
    },
    {
      id: "lane_demo_crush",
      session_id: DEMO_SESSION_ID,
      name: "crush-1",
      harness: "crush",
      role: "peer",
      status: "waiting_auth",
      owner: "operator@local",
      claims: ["tests/checkout/pricing.test.ts"],
      branch: "burrow/demo-checkout",
      worktree: ".openburrow/worktrees/demo-crush",
      created_at: at(1),
      started_at: at(4),
    },
    {
      id: "lane_demo_gemini",
      session_id: DEMO_SESSION_ID,
      name: "gemini-1",
      harness: "gemini",
      role: "peer",
      status: "blocked",
      owner: "operator@local",
      claims: ["docs/checkout.md"],
      branch: "burrow/demo-checkout",
      worktree: ".openburrow/worktrees/demo-gemini",
      created_at: at(1),
      started_at: at(5),
      last_error: "waiting on claude-1 handoff",
    },
  ];

  lanes.push(
    extra("lane_demo_claude_api", "claude-2", "claude-code", "working", "src/api/checkout.ts", 3),
    extra("lane_demo_claude_ui", "claude-3", "claude-code", "working", "src/ui/cart-view.tsx", 4),
    extra("lane_demo_codex_perf", "codex-2", "codex", "idle", "src/checkout/totals.ts", 5),
  );

  const tasks: A2ATask[] = [
    {
      id: "task_demo_review",
      session_id: DEMO_SESSION_ID,
      state: "working",
      lane_id: "lane_demo_codex",
      requester_lane: "lane_demo_claude",
      assignee_lane: "lane_demo_codex",
      title: "Review cart pricing boundary",
      description: "Review src/checkout/cart.ts before crush-1 locks the pricing shape.",
      delegation_depth: 0,
      created_at: at(8),
      updated_at: at(12),
      submitted_at: at(8),
      started_at: at(9),
    },
    {
      id: "task_demo_auth",
      session_id: DEMO_SESSION_ID,
      state: "auth_required",
      lane_id: "lane_demo_crush",
      requester_lane: "lane_demo_claude",
      assignee_lane: "lane_demo_crush",
      title: "Run integration suite",
      description: "Run npm test after pricing change; blocked by the high-risk command approval.",
      blocking_reason: "approval awaiting operator decision",
      delegation_depth: 1,
      created_at: at(14),
      updated_at: at(20),
      submitted_at: at(14),
      started_at: at(16),
    },
    {
      id: "task_demo_doc",
      session_id: DEMO_SESSION_ID,
      state: "input_required",
      lane_id: "lane_demo_gemini",
      requester_lane: "lane_demo_codex",
      assignee_lane: "lane_demo_gemini",
      title: "Document the checkout boundary",
      description: "Needs the final claim map before writing docs/checkout.md.",
      blocking_reason: "claim collision unresolved between claude-1 and codex-1",
      delegation_depth: 1,
      created_at: at(17),
      updated_at: at(22),
      submitted_at: at(17),
    },
  ];

  const approvals: Approval[] = [
    {
      id: "apl_demo_1",
      session_id: DEMO_SESSION_ID,
      lane_id: "lane_demo_crush",
      task_id: "task_demo_auth",
      action: "npm test -- --runInBand",
      action_kind: "exec",
      risk_tier: "high",
      reason: "test command matches the configured high-risk exec tier",
      affected_paths: ["tests/checkout/pricing.test.ts"],
      preview: "npm test -- --runInBand tests/checkout/pricing.test.ts",
      status: "pending",
      requested_from: ["operator"],
      task_owner: "operator@local",
      requested_at: at(20),
      expires_at: new Date(BASE_MS + 15 * 60 * 1000).toISOString(),
      on_timeout: "escalate",
    },
  ];

  const events: BusEvent[] = [
    event(1, 0, "session.created", "session created: Checkout hardening — demo", null, {
      name: session.name,
    }),
    event(2, 2, "lane.started", "lane claude-1 started with claude-code", "lane_demo_claude", {
      lane: "claude-1",
      harness: "claude-code",
      role: "peer",
    }),
    event(3, 3, "lane.started", "lane codex-1 started with codex", "lane_demo_codex", {
      lane: "codex-1",
      harness: "codex",
      role: "peer",
    }),
    event(4, 4, "lane.started", "lane crush-1 started with crush", "lane_demo_crush", {
      lane: "crush-1",
      harness: "crush",
      role: "peer",
    }),
    event(5, 5, "plan.created", "plan v1 created with 4 steps", "lane_demo_claude", {
      title: "Checkout hardening plan",
      steps: 4,
    }),
    event(6, 7, "claim.created", "claude-1 claimed src/checkout/cart.ts", "lane_demo_claude", {
      resource: "src/checkout/cart.ts",
      lane: "lane_demo_claude",
    }),
    event(7, 9, "claim.created", "codex-1 claimed src/checkout/*", "lane_demo_codex", {
      resource: "src/checkout/*",
      lane: "lane_demo_codex",
      patterns: ["src/checkout/*"],
    }),
    event(8, 11, "bus.message", "claude-1 → codex-1: review cart pricing boundary", "lane_demo_claude", {
      sender: "lane_demo_claude",
      recipient: "lane_demo_codex",
      body: "Please review the pricing boundary in src/checkout/cart.ts before tests lock it.",
      intent: "propose",
      requires_reply: true,
    }),
    event(9, 12, "negotiation.move", "codex-1 proposes splitting pricing helper", "lane_demo_codex", {
      performative: "propose",
      body: "Extract the pricing boundary into a pure helper so tests can pin it.",
      recipient: "lane_demo_claude",
    }),
    event(10, 14, "lane.status", "crush-1 waiting for authorization", "lane_demo_crush", {
      status: "waiting_auth",
      reason: "high-risk command approval pending",
    }),
    event(11, 16, "approval.awaiting", "approval needed: npm test -- --runInBand", "lane_demo_crush", {
      approval_id: "apl_demo_1",
      action: "npm test -- --runInBand",
      risk_tier: "high",
    }, "blocking"),
    event(12, 17, "task.auth_required", "task Run integration suite needs authorization", "lane_demo_crush", {
      task_id: "task_demo_auth",
      reason: "approval awaiting operator decision",
    }, "blocking"),
    event(13, 18, "negotiation.move", "claude-1 counters with helper in same PR", "lane_demo_claude", {
      performative: "counter",
      body: "I can extract the helper in this branch if tests wait for the new file.",
      recipient: "lane_demo_codex",
    }),
    event(14, 20, "governance.flag", "governance flag: delegated exec scope exceeded", "lane_demo_codex", {
      flag_id: "flag_demo_1",
      kind: "authority_scope",
      reason: "codex-1 requested an exec outside its delegated scope; request refused",
      refused: true,
    }, "blocking"),
    event(15, 21, "brain.lesson_promoted", "lesson promoted: claim whole directory before review", "lane_demo_codex", {
      lesson: "claim whole directory before review",
      corroborated_by: ["lane_demo_claude", "lane_demo_gemini"],
    }),
    event(16, 22, "handoff.created", "claude-1 handed pricing tests to crush-1", "lane_demo_claude", {
      from: "lane_demo_claude",
      to: "lane_demo_crush",
      note: "pricing boundary is stable enough to test",
    }),
    event(17, 24, "negotiation.move", "codex-1 accepts split with follow-up", "lane_demo_codex", {
      performative: "accept",
      body: "Fine for this PR; keep the helper pure and add one boundary test.",
      recipient: "lane_demo_claude",
    }),
    event(18, 25, "lane.status", "codex-1 negotiating scope with claude-1", "lane_demo_codex", {
      status: "negotiating",
    }),
    event(19, 26, "bus.message", "gemini-1 blocked on claim collision", "lane_demo_gemini", {
      sender: "lane_demo_gemini",
      recipient: "lane_demo_codex",
      body: "src/checkout/* overlaps claude-1's file claim; I need the final map for docs.",
      intent: "request",
      requires_reply: true,
    }),
    event(20, 28, "conflict.predicted", "claim collision predicted on src/checkout/cart.ts", null, {
      paths: ["src/checkout/cart.ts", "src/checkout/*"],
      lanes: ["lane_demo_claude", "lane_demo_codex"],
    }, "blocking"),
    event(21, 29, "bus.message", "claude-2 → claude-3: cart endpoint shape is final", "lane_demo_claude_api", {
      sender: "lane_demo_claude_api",
      recipient: "lane_demo_claude_ui",
      body: "POST /checkout/cart now returns { items, totals }. Safe to wire the view.",
      intent: "inform",
    }),
    event(22, 30, "bus.message", "claude-3 → claude-1: which helper name are we keeping?", "lane_demo_claude_ui", {
      sender: "lane_demo_claude_ui",
      recipient: "lane_demo_claude",
      body: "Which pricing helper name are we keeping? I'll import it in cart-view.",
      intent: "query",
      requires_reply: true,
    }),
    event(23, 31, "bus.message", "codex-2 → codex-1: totals loop is O(n²)", "lane_demo_codex_perf", {
      sender: "lane_demo_codex_perf",
      recipient: "lane_demo_codex",
      body: "totals.ts recomputes tax per line inside the discount loop. Worth flagging in review.",
      intent: "inform",
    }),
  ];

  const plan: PlanView = {
    id: "plan_demo_1",
    session_id: DEMO_SESSION_ID,
    title: "Checkout hardening plan",
    description: "Stabilise cart pricing, prove it with tests, document the boundary.",
    version: 2,
    status: "active",
    source: "harness",
    source_lane: "lane_demo_claude",
    steps: [
      {
        id: "step_demo_1",
        plan_id: "plan_demo_1",
        title: "Extract pure pricing helper",
        description: "Split pricing math out of cart.ts without changing behaviour.",
        status: "done",
        order: 1,
        owner_lane: "lane_demo_claude",
        original_owner_lane: "lane_demo_claude",
        target_paths: ["src/checkout/cart.ts"],
        estimated_effort: "S",
      },
      {
        id: "step_demo_2",
        plan_id: "plan_demo_1",
        title: "Review pricing boundary",
        description: "codex-1 confirms the boundary before tests lock it.",
        status: "in_progress",
        order: 2,
        depends_on: ["step_demo_1"],
        owner_lane: "lane_demo_codex",
        original_owner_lane: "lane_demo_codex",
        target_paths: ["src/checkout/*"],
        estimated_effort: "M",
      },
      {
        id: "step_demo_3",
        plan_id: "plan_demo_1",
        title: "Add retry-safe pricing tests",
        description: "Cover rounding, zero totals and retry boundaries.",
        status: "blocked",
        order: 3,
        depends_on: ["step_demo_2"],
        owner_lane: "lane_demo_crush",
        target_paths: ["tests/checkout/pricing.test.ts"],
        estimated_effort: "M",
      },
      {
        id: "step_demo_4",
        plan_id: "plan_demo_1",
        title: "Document checkout boundary",
        description: "Short operator-facing note on ownership and failure modes.",
        status: "pending",
        order: 4,
        depends_on: ["step_demo_2", "step_demo_3"],
        owner_lane: "lane_demo_gemini",
        target_paths: ["docs/checkout.md"],
        estimated_effort: "S",
      },
    ],
  };

  const claims: ClaimView[] = [
    {
      id: "claim_demo_1",
      session_id: DEMO_SESSION_ID,
      lane_id: "lane_demo_claude",
      owner: "operator@local",
      kind: "file",
      resource: "src/checkout/cart.ts",
      patterns: [],
      status: "active",
      intent: "extract pricing helper",
      step_id: "step_demo_1",
    },
    {
      id: "claim_demo_2",
      session_id: DEMO_SESSION_ID,
      lane_id: "lane_demo_codex",
      owner: "operator@local",
      kind: "directory",
      resource: "src/checkout/*",
      patterns: ["src/checkout/*"],
      status: "active",
      intent: "review boundary",
      step_id: "step_demo_2",
    },
    {
      id: "claim_demo_3",
      session_id: DEMO_SESSION_ID,
      lane_id: "lane_demo_crush",
      owner: "operator@local",
      kind: "file",
      resource: "tests/checkout/pricing.test.ts",
      patterns: [],
      status: "active",
      intent: "add tests",
      step_id: "step_demo_3",
    },
    {
      id: "claim_demo_4",
      session_id: DEMO_SESSION_ID,
      lane_id: "lane_demo_gemini",
      owner: "operator@local",
      kind: "file",
      resource: "docs/checkout.md",
      patterns: [],
      status: "active",
      intent: "document boundary",
      step_id: "step_demo_4",
    },
  ];

  return { session, lanes, tasks, approvals, events, plan, claims };
}
