import type {
  A2ATask,
  Approval,
  BusEvent,
  Lane,
  ReelBundle,
  ReelManifest,
  RelayRoom,
  Session,
} from "@/types/openburrow";

/**
 * The daemon and relay REST client.
 *
 * Two things here are worth reading before changing anything.
 *
 * **The error envelope is the contract.** Every OpenBurrow error carries a stable
 * machine `code`, a human `hint`, and a `context` object — that is true in the
 * daemon, in the relay, and here. `ApiError` preserves all three rather than
 * collapsing them into a message string, because the UI wants to render the hint
 * under the message and branch on the code, and re-deriving either from prose is
 * how a UI ends up string-matching error text.
 *
 * **The base URL is resolved at call time, not import time.** A static export
 * talks to the daemon directly and a server build talks to its own route
 * handlers; resolving once at module scope would bake in whichever was set when
 * the bundle was built.
 */

export interface ApiErrorPayload {
  code: string;
  message: string;
  hint?: string;
  context?: Record<string, unknown>;
}

export class ApiError extends Error {
  readonly code: string;
  readonly hint?: string;
  readonly context: Record<string, unknown>;
  readonly status: number;
  /** True when retrying the same request could plausibly succeed. */
  readonly retryable: boolean;

  constructor(payload: ApiErrorPayload, status: number) {
    super(payload.message);
    this.name = "ApiError";
    this.code = payload.code;
    this.hint = payload.hint;
    this.context = payload.context ?? {};
    this.status = status;
    // 5xx and 429 are worth retrying; a 401 or a 403 will say the same thing
    // forever, and a client that retries those is a client that hammers a door
    // that will not open.
    this.retryable = status >= 500 || status === 429 || status === 0;
  }

  /** `[code] message` — the form used in log lines and the error panel header. */
  get label(): string {
    return `[${this.code}] ${this.message}`;
  }
}

/** Thrown when the daemon is unreachable, as opposed to having answered badly. */
export const UNREACHABLE_CODE = "openburrow.web.daemon_unreachable";

function apiBase(): string {
  const configured = process.env.NEXT_PUBLIC_OPENBURROW_API;
  if (configured) return configured.replace(/\/$/, "");
  // Server build: the route handlers under src/app/api proxy the daemon, which
  // keeps the control token out of the browser.
  return "";
}

export function isDirectMode(): boolean {
  return Boolean(process.env.NEXT_PUBLIC_OPENBURROW_API);
}

export interface RequestOptions {
  method?: "GET" | "POST" | "DELETE";
  body?: unknown;
  signal?: AbortSignal;
  /**
   * Sent as `Authorization: Bearer …`. Only the relay uses it: the daemon's
   * control plane is protected by filesystem permissions on its socket, not by
   * a header, and an empty string is treated as no token at all rather than
   * as a malformed one.
   */
  token?: string;
  /** Milliseconds. The daemon polls fast; a stalled request should not wedge the UI. */
  timeoutMs?: number;
}

const DEFAULT_TIMEOUT_MS = 15_000;

/**
 * One request, with the error envelope unwrapped.
 *
 * The timeout is implemented with `AbortSignal.timeout` combined with the
 * caller's signal rather than a `setTimeout` that calls `abort()`, so a request
 * that finishes early does not leave a timer holding the event loop open — which
 * in a polling dashboard is a slow leak of pending timers.
 */
export async function request<T>(path: string, options: RequestOptions = {}): Promise<T> {
  const { method = "GET", body, signal, token, timeoutMs = DEFAULT_TIMEOUT_MS } = options;
  const url = `${apiBase()}${path}`;

  const timeoutSignal = AbortSignal.timeout(timeoutMs);
  const combined = signal ? AbortSignal.any([signal, timeoutSignal]) : timeoutSignal;

  let response: Response;
  try {
    response = await fetch(url, {
      method,
      signal: combined,
      headers: {
        Accept: "application/json",
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        ...(body === undefined ? {} : { "Content-Type": "application/json" }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      // The daemon's state is the whole point of the UI; a cached lane list is
      // worse than no lane list.
      cache: "no-store",
    });
  } catch (cause) {
    const aborted = cause instanceof Error && cause.name === "TimeoutError";
    throw new ApiError(
      {
        code: UNREACHABLE_CODE,
        message: aborted
          ? `the daemon did not answer within ${timeoutMs}ms`
          : "could not reach the daemon",
        hint: "Check that it is running (`burrow daemon status`) and that OPENBURROW_DAEMON_URL points at it.",
        context: { url, method, aborted },
      },
      0,
    );
  }

  if (response.status === 204) return undefined as T;

  const text = await response.text();
  let parsed: unknown = undefined;
  if (text) {
    try {
      parsed = JSON.parse(text);
    } catch {
      // A non-JSON body from a daemon is usually a proxy's error page. Passing it
      // through as the message is far more useful than "unexpected token".
      parsed = undefined;
    }
  }

  if (!response.ok) {
    const envelope = extractError(parsed, text, response.status);
    throw new ApiError(envelope, response.status);
  }

  // The daemon wraps successful payloads in `{data: ...}` on some endpoints and
  // returns them bare on others. Unwrapping here keeps that inconsistency in one
  // place instead of in every caller.
  if (parsed && typeof parsed === "object" && "data" in parsed) {
    return (parsed as { data: T }).data;
  }
  return parsed as T;
}

function extractError(parsed: unknown, text: string, status: number): ApiErrorPayload {
  if (parsed && typeof parsed === "object") {
    const record = parsed as Record<string, unknown>;
    const nested = record.error;
    if (nested && typeof nested === "object") {
      const error = nested as Record<string, unknown>;
      return {
        code: typeof error.code === "string" ? error.code : `http.${status}`,
        message: typeof error.message === "string" ? error.message : httpStatusMessage(status),
        hint: typeof error.hint === "string" ? error.hint : undefined,
        context:
          error.context && typeof error.context === "object"
            ? (error.context as Record<string, unknown>)
            : undefined,
      };
    }
  }
  return {
    code: `http.${status}`,
    message: text.slice(0, 400) || httpStatusMessage(status),
  };
}

function httpStatusMessage(status: number): string {
  return `the daemon returned HTTP ${status}`;
}

// ---------------------------------------------------------------------------
// Daemon endpoints
// ---------------------------------------------------------------------------

export interface DaemonStatus {
  running: boolean;
  api_version?: string;
  web_api_version?: string;
  version: string;
  pid: number;
  uptime_s: number;
  endpoint: string;
  repo_root: string;
  requests_served: number;
  open_sessions?: number;
  active_lanes?: number;
  admission_paused?: boolean;
  paused_reason?: string | null;
  recovery?: Record<string, unknown>;
  chaos?: Record<string, unknown>;
  relay?: {
    enabled?: boolean;
    connected?: boolean;
    room?: string;
    queued?: number;
    published?: number;
    replayed_from_relay?: number;
    dropped_offline?: number;
    dropped_chaos?: number;
  };
  resources?: Record<string, unknown>;
  crdt?: { enabled?: boolean; available?: boolean; sessions?: number; error?: string };
  repos?: Array<{ repo_root: string; endpoint: string; role: string; active: boolean }>;
}

export interface DaemonHealth {
  database: { ok: boolean; error?: string; url?: string };
  adapters: Record<string, boolean>;
  bus: { subscribers: number };
  governance: {
    enabled: boolean;
    max_delegation_depth: number;
    authority_inheritance: string;
  };
  recovery?: Record<string, unknown>;
  notifications?: Record<string, unknown>;
  chaos?: Record<string, unknown>;
  resources?: Record<string, unknown>;
  crdt?: Record<string, unknown>;
  repos?: Array<Record<string, unknown>>;
}

export interface PlanStepView {
  id: string;
  plan_id?: string;
  title: string;
  description?: string;
  status: string;
  depends_on?: string[];
  blocks?: string[];
  order?: number;
  owner_lane?: string;
  original_owner_lane?: string;
  target_paths?: string[];
  required_skills?: string[];
  estimated_effort?: string;
  task_ids?: string[];
  artifact_refs?: string[];
  commit_shas?: string[];
  parent_step_id?: string;
}

export interface PlanView {
  id: string;
  session_id: string;
  title: string;
  description?: string;
  version: number;
  status?: string;
  source?: string;
  source_lane?: string;
  approved_by?: string;
  steps: PlanStepView[];
}

export interface ClaimView {
  id: string;
  session_id: string;
  lane_id: string;
  owner?: string;
  kind?: string;
  resource: string;
  patterns?: string[];
  status?: string;
  intent?: string;
  step_id?: string;
  forced?: boolean;
  reason?: string;
}

export interface RoomPeer {
  identity: string;
  name: string;
  harness: string;
  role: string;
  status: string;
  owner: string;
  session_id?: string;
  lane_id?: string;
  local: boolean;
  presence: "online" | "offline" | "unknown" | string;
  quiet?: boolean;
  machine?: string;
  origin_repo?: string;
}

export interface RoomTask {
  id: string;
  title: string;
  description?: string;
  status: string;
  assignee?: string;
  created_by?: string;
  created_at?: string;
  updated_at?: string;
  updated_by?: string;
}

export interface RoomUsage {
  room?: string;
  totals?: { cost_usd?: number; tokens_in?: number; tokens_out?: number };
  by_agent?: Array<{
    identity: string;
    name: string;
    harness: string;
    owner: string;
    status: string;
    cost_usd: number;
    tokens_in: number;
    tokens_out: number;
    messages_sent: number;
    messages_received: number;
  }>;
  by_person?: Array<{
    person: string;
    owner: string;
    agents: number;
    cost_usd: number;
    tokens_in: number;
    tokens_out: number;
  }>;
  remote?: {
    totals?: Record<string, number>;
    by_member?: Record<string, Record<string, unknown>>;
  } | null;
}

export interface RoomView {
  peers: { room?: string; relay?: Record<string, unknown>; peers: RoomPeer[] };
  tasks: RoomTask[];
  usage: RoomUsage;
}

export interface DelegationSide {
  lane_id: string;
  name: string;
  identity: string;
  owner: string;
}

export interface DelegationRow {
  id: string;
  status: string;
  delegator: DelegationSide;
  delegatee: DelegationSide;
  scope: string[];
  narrowed: boolean;
  depth: number;
  purpose: string;
  task_description: string;
  trust_boundary: string;
  authorized_by: string;
  explicit_consent: boolean;
  transferable: boolean;
  parent_delegation_id: string;
  created_at: string;
}

export interface GovernanceReport {
  audit: Record<string, unknown>;
  scorecard: Record<string, unknown>;
  delegations?: { session?: string; delegations?: DelegationRow[] };
}

export const daemon = {
  status: (signal?: AbortSignal) => request<DaemonStatus>("/api/daemon/status", { signal }),
  health: (signal?: AbortSignal) => request<DaemonHealth>("/api/daemon/health", { signal }),
  pauseAdmission: (paused: boolean, reason = "") =>
    request<{ paused: boolean; reason: string }>("/api/daemon/pause", {
      method: "POST",
      body: { paused, reason },
    }),
};

export interface RepoChoice {
  root: string;
  running: boolean;
  startedAt: number | null;
  lastUsed: number | null;
}

export interface RepoList {
  repos: RepoChoice[];
  current: string;
  pinned: string | null;
  from_env: boolean;
}

export const repos = {
  list: (signal?: AbortSignal) => request<RepoList>("/api/repos", { signal }),
  pin: (root: string | null) =>
    request<{ pinned: string | null }>("/api/repos", { method: "POST", body: { root } }),
};

export const sessions = {
  list: (openOnly = true, signal?: AbortSignal) =>
    request<Session[]>(`/api/sessions?open_only=${openOnly ? "true" : "false"}`, { signal }),

  create: (body: {
    name: string;
    description: string;
    owner?: string;
    tags?: string[];
    lanes?: Array<{ name: string; harness: string; role?: string; owner?: string; claims?: string[] }>;
  }) =>
    request<Session>("/api/sessions", {
      method: "POST",
      body,
    }),

  show: (sessionId: string, signal?: AbortSignal) =>
    request<{ session: Session; running_lanes: Lane[] }>(
      `/api/sessions/${encodeURIComponent(sessionId)}`,
      { signal },
    ),

  approvals: (sessionId: string, signal?: AbortSignal) =>
    request<Approval[]>(`/api/sessions/${encodeURIComponent(sessionId)}/approvals`, { signal }),

  respondApproval: (
    approvalId: string,
    body: { deny?: boolean; edited_action?: string; note?: string; by?: string },
  ) =>
    request<Record<string, unknown>>(`/api/approvals/${encodeURIComponent(approvalId)}/respond`, {
      method: "POST",
      body,
    }),

  sendMessage: (
    sessionId: string,
    body: {
      body: string;
      sender_human?: string;
      subject?: string;
      recipients?: string[];
      requires_reply?: boolean;
      priority?: string;
      intent?: string;
    },
  ) =>
    request<Record<string, unknown>>(`/api/sessions/${encodeURIComponent(sessionId)}/messages`, {
      method: "POST",
      body,
    }),

  stopAll: (sessionId: string, reason?: string) =>
    request<{ stopped: string[]; failed: Array<{ lane_id: string; message: string }>; total: number }>(
      `/api/sessions/${encodeURIComponent(sessionId)}/stop-all`,
      { method: "POST", body: { reason } },
    ),

  plan: (sessionId: string, signal?: AbortSignal) =>
    request<PlanView | null>(`/api/sessions/${encodeURIComponent(sessionId)}/plan`, { signal }),

  claims: (sessionId: string, signal?: AbortSignal) =>
    request<ClaimView[]>(`/api/sessions/${encodeURIComponent(sessionId)}/claims`, { signal }),

  releaseClaim: (sessionId: string, resource: string, reason = "released from dashboard") =>
    request<{ released: boolean; resource: string }>(
      `/api/sessions/${encodeURIComponent(sessionId)}/claims/release`,
      { method: "POST", body: { resource, reason } },
    ),

  generatePlan: (sessionId: string, description = "", force = false) =>
    request<Record<string, unknown>>(
      `/api/sessions/${encodeURIComponent(sessionId)}/plan/generate`,
      { method: "POST", body: { description, force } },
    ),

  resume: (sessionId: string, reason = "manual") =>
    request<Record<string, unknown>>(`/api/sessions/${encodeURIComponent(sessionId)}/resume`, {
      method: "POST",
      body: { reason },
    }),

  requestReview: (
    sessionId: string,
    body: {
      reviewer: string;
      from_lane?: string;
      step?: string;
      diff?: string;
      decision?: "accept" | "reject" | "counter";
      requested_change?: string;
    },
  ) =>
    request<Record<string, unknown>>(`/api/sessions/${encodeURIComponent(sessionId)}/review`, {
      method: "POST",
      body,
    }),

  governance: (sessionId: string, signal?: AbortSignal) =>
    request<GovernanceReport>(`/api/sessions/${encodeURIComponent(sessionId)}/governance`, {
      signal,
    }),

  brain: (sessionId: string, query = "", signal?: AbortSignal) =>
    request<BrainEntry[]>(
      `/api/sessions/${encodeURIComponent(sessionId)}/brain?query=${encodeURIComponent(query)}`,
      { signal },
    ),

  addBrain: (
    sessionId: string,
    body: {
      title: string;
      body?: string;
      entry_type?: string;
      anchor_path?: string;
      anchor_symbol?: string;
      source_lane?: string;
      source_harness?: string;
      tags?: string[];
    },
  ) =>
    request<Record<string, unknown>>(`/api/sessions/${encodeURIComponent(sessionId)}/brain`, {
      method: "POST",
      body,
    }),

  importAgentsMd: (sessionId: string, path = "") =>
    request<Record<string, unknown>>(
      `/api/sessions/${encodeURIComponent(sessionId)}/brain/import-agents`,
      { method: "POST", body: { path } },
    ),

  brainDiff: (sessionId: string, signal?: AbortSignal) =>
    request<{ added?: string[]; stale?: string[]; retired?: string[] }>(
      `/api/sessions/${encodeURIComponent(sessionId)}/brain/diff`,
      { signal },
    ),

  brainDoc: (sessionId: string, signal?: AbortSignal) =>
    request<Record<string, unknown>>(`/api/sessions/${encodeURIComponent(sessionId)}/brain/doc`, {
      signal,
    }),

  retireBrain: (entryId: string, reason = "retired from dashboard") =>
    request<Record<string, unknown>>(`/api/brain/${encodeURIComponent(entryId)}/retire`, {
      method: "POST",
      body: { reason },
    }),

  lessons: (sessionId: string, query = "", scope = "", signal?: AbortSignal) =>
    request<LessonEntry[]>(
      `/api/sessions/${encodeURIComponent(sessionId)}/lessons?query=${encodeURIComponent(query)}&scope=${encodeURIComponent(scope)}`,
      { signal },
    ),

  promoteLesson: (
    sessionId: string,
    body: {
      title: string;
      body?: string;
      trigger?: string;
      remedy?: string;
      scope?: string;
      source_lane?: string;
      source_harness?: string;
    },
  ) =>
    request<Record<string, unknown>>(`/api/sessions/${encodeURIComponent(sessionId)}/lessons`, {
      method: "POST",
      body,
    }),

  retireLesson: (lessonId: string, reason = "retired from dashboard") =>
    request<Record<string, unknown>>(`/api/lessons/${encodeURIComponent(lessonId)}/retire`, {
      method: "POST",
      body: { reason },
    }),

  offerHandoff: (
    sessionId: string,
    body: { step: string; from_lane?: string; to_lane: string; note?: string },
  ) =>
    request<Record<string, unknown>>(
      `/api/sessions/${encodeURIComponent(sessionId)}/handoffs/offer`,
      { method: "POST", body },
    ),

  executeHandoff: (
    sessionId: string,
    body: { step: string; to_lane: string; reason?: string; force?: boolean },
  ) =>
    request<Record<string, unknown>>(
      `/api/sessions/${encodeURIComponent(sessionId)}/handoffs/execute`,
      { method: "POST", body },
    ),

  assignHuman: (sessionId: string, body: { step: string; teammate: string; reason?: string }) =>
    request<Record<string, unknown>>(
      `/api/sessions/${encodeURIComponent(sessionId)}/handoffs/assign`,
      { method: "POST", body },
    ),

  addPlanStep: (
    sessionId: string,
    body: {
      title: string;
      description?: string;
      after?: string;
      depends_on?: string[];
      target_paths?: string[];
      owner_lane?: string;
      estimated_effort?: string;
    },
  ) =>
    request<Record<string, unknown>>(
      `/api/sessions/${encodeURIComponent(sessionId)}/plan/add-step`,
      { method: "POST", body },
    ),

  removePlanStep: (sessionId: string, step: string) =>
    request<Record<string, unknown>>(
      `/api/sessions/${encodeURIComponent(sessionId)}/plan/remove-step`,
      { method: "POST", body: { step } },
    ),

  takeStep: (sessionId: string, step: string, lane: string) =>
    request<Record<string, unknown>>(`/api/sessions/${encodeURIComponent(sessionId)}/plan/take`, {
      method: "POST",
      body: { step, lane },
    }),

  rollbackPlan: (sessionId: string, version: number) =>
    request<Record<string, unknown>>(
      `/api/sessions/${encodeURIComponent(sessionId)}/plan/rollback`,
      { method: "POST", body: { version } },
    ),

  planDiff: (sessionId: string, version: number, signal?: AbortSignal) =>
    request<Record<string, unknown>>(
      `/api/sessions/${encodeURIComponent(sessionId)}/plan/diff?version=${version}`,
      { signal },
    ),

  report: (sessionId: string, signal?: AbortSignal) =>
    request<SessionReport>(`/api/sessions/${encodeURIComponent(sessionId)}/report`, { signal }),

  standup: (sessionId: string, signal?: AbortSignal) =>
    request<StandupReport>(`/api/sessions/${encodeURIComponent(sessionId)}/standup`, { signal }),

  recoveryCheckpoints: (sessionId: string, signal?: AbortSignal) =>
    request<Array<Record<string, unknown>>>(
      `/api/sessions/${encodeURIComponent(sessionId)}/recovery/checkpoints`,
      { signal },
    ),

  requeueOrphans: (sessionId: string, olderThanS = 60) =>
    request<Record<string, unknown>>(
      `/api/sessions/${encodeURIComponent(sessionId)}/recovery/requeue`,
      { method: "POST", body: { older_than_s: olderThanS } },
    ),

  resetBreaker: (sessionId: string, harness: string) =>
    request<Record<string, unknown>>(
      `/api/sessions/${encodeURIComponent(sessionId)}/recovery/reset`,
      { method: "POST", body: { harness } },
    ),

  clearDeadLetter: (sessionId: string, lane: string) =>
    request<Record<string, unknown>>(
      `/api/sessions/${encodeURIComponent(sessionId)}/recovery/reset`,
      { method: "POST", body: { lane } },
    ),

  exportBundle: (sessionId: string, signal?: AbortSignal) =>
    request<Record<string, unknown>>(
      `/api/export?session=${encodeURIComponent(sessionId)}`,
      { signal, timeoutMs: 30_000 },
    ),

  git: (sessionId: string, signal?: AbortSignal) =>
    request<GitInspect>(`/api/sessions/${encodeURIComponent(sessionId)}/git`, { signal }),

  room: (sessionId: string, signal?: AbortSignal) =>
    request<RoomView>(`/api/sessions/${encodeURIComponent(sessionId)}/room`, { signal }),

  roomAction: (
    sessionId: string,
    body: {
      action: "task.create" | "task.update" | "quiet" | "stop" | "resume" | "answer" | "fan";
      /** `fan`: agent names or groups; empty reaches every agent. */
      to?: string[];
      title?: string;
      description?: string;
      assignee?: string;
      task?: string;
      taskAction?: string;
      status?: string;
      lane?: string;
      quiet?: boolean;
      reason?: string;
      answer?: string;
      by?: string;
    },
  ) =>
    request<Record<string, unknown>>(`/api/sessions/${encodeURIComponent(sessionId)}/room`, {
      method: "POST",
      body,
    }),

  close: (sessionId: string, body: { summary?: string; reason?: string } = {}) =>
    request<Record<string, unknown>>(`/api/sessions/${encodeURIComponent(sessionId)}/close`, {
      method: "POST",
      body,
    }),
};

export interface GitCommit {
  sha: string;
  short: string;
  author: string;
  date: string;
  subject: string;
  refs: string;
}

export interface GitLaneView {
  lane_id: string;
  name: string;
  harness: string;
  branch: string;
  base_commit: string;
  head_commit: string;
  worktree: string;
  exists: boolean;
  status: string[];
  diffstat: string;
  current_branch: string;
  current_head: string;
}

export interface GitInspect {
  session_id: string;
  repo_root: string;
  branch: string;
  head: string;
  commits: GitCommit[];
  lanes: GitLaneView[];
}

export const policy = {
  show: (signal?: AbortSignal) =>
    request<Record<string, unknown>>("/api/policy", { signal }),
  check: (body: { command?: string; path?: string; role?: string }) =>
    request<PolicyCheckResult>("/api/policy/check", { method: "POST", body }),
};

export const notifications = {
  test: (body: { session?: string; summary?: string }) =>
    request<Record<string, unknown>>("/api/notifications/test", { method: "POST", body }),
};

export const hooks = {
  list: (signal?: AbortSignal) => request<HookInfo[]>("/api/hooks", { signal }),
  verifyWebhook: (body: { body: string; signature: string; secret?: string; session?: string }) =>
    request<Record<string, unknown>>("/api/webhooks/verify", { method: "POST", body }),
};

export const system = {
  security: (signal?: AbortSignal) =>
    request<Record<string, unknown>>("/api/security", { signal }),
  registry: (signal?: AbortSignal) =>
    request<{
      configured: boolean;
      url: string;
      adapters: RegistryEntry[];
      reason?: string;
    }>("/api/registry", { signal }),
  logs: (params: { lines?: number; lane?: string } = {}, signal?: AbortSignal) =>
    request<LogsPayload>(
      `/api/logs?lines=${params.lines ?? 200}&lane=${encodeURIComponent(params.lane ?? "")}`,
      { signal },
    ),
  feedback: (body: { summary: string; snapshot: Record<string, unknown> }) =>
    request<{ id: string; path: string; stored: boolean }>("/api/feedback", {
      method: "POST",
      body,
    }),
  revokeShare: (reelId: string) =>
    request<{ revoked: boolean; reason?: string }>(
      `/api/reels/${encodeURIComponent(reelId)}/revoke`,
      { method: "POST" },
    ),
};

export interface ReelSummary {
  id: string;
  session_id: string | null;
  session_name: string | null;
  duration_s: number | null;
  lane_count: number | null;
  event_count: number | null;
  governance_event_count: number | null;
  exported_at: string | null;
  has_static_viewer: boolean;
  files: number;
  bytes: number;
}

export const reelCatalog = {
  list: (signal?: AbortSignal) =>
    request<{ reels: ReelSummary[]; directory: string }>("/api/reels", { signal }),
};

export interface BrainEntry {
  id: string;
  entry_type?: string;
  title: string;
  body?: string;
  anchor_path?: string;
  anchor_symbol?: string;
  anchor_commit?: string;
  source_lane?: string;
  source_harness?: string;
  source_message_id?: string;
  promoted_by?: string;
  tags?: string[];
  confidence?: number;
  status?: string;
  retired_reason?: string;
  stale?: boolean;
  created_at?: string;
  updated_at?: string;
}

export interface LessonEntry {
  id: string;
  scope?: string;
  title: string;
  body?: string;
  trigger?: string;
  remedy?: string;
  source_lane?: string;
  source_harness?: string;
  promoted_by?: string;
  ttl_days?: number | null;
  status?: string;
  retired_reason?: string;
  created_at?: string;
}

export interface HookInfo {
  name: string;
  command: string;
  on: string[];
}

export interface StandupReport {
  session_name?: string;
  lanes?: Array<{ lane_id: string; highlights: string[] }>;
  conversation?: Array<{ at: string; who: string; what: string }>;
  governance?: Array<{ at: string; what: string }>;
  negotiations?: number;
  collisions_avoided?: number;
  counts?: Record<string, number>;
}

export interface SessionReport {
  session_id: string;
  session_name: string;
  generated_at: string;
  metrics: Record<string, number | null>;
  lanes: Array<Record<string, unknown>>;
  negotiations: Array<Record<string, unknown>>;
}

export interface PolicyCheckResult {
  allowed?: boolean;
  verdict?: string;
  reason?: string;
  rule?: string;
  enforce?: boolean;
  [key: string]: unknown;
}

export interface LogsPayload {
  exists: boolean;
  path: string;
  bytes: number;
  lines: string[];
  content: string;
  lanes: string[];
}

export interface RegistryEntry {
  name: string;
  version?: string;
  harnesses?: string[];
  description?: string;
  docs?: string;
  trust?: string;
}

export const lanes = {
  list: (sessionId: string, signal?: AbortSignal) =>
    request<Lane[]>(`/api/sessions/${encodeURIComponent(sessionId)}/lanes`, { signal }),

  start: (
    sessionId: string,
    body: { name: string; harness: string; role?: string; owner?: string; claims?: string[] },
  ) =>
    request<Lane>(`/api/sessions/${encodeURIComponent(sessionId)}/lanes`, { method: "POST", body }),

  stop: (sessionId: string, laneId: string, reason = "") =>
    request<{ stopped: boolean; lane_id: string }>(
      `/api/sessions/${encodeURIComponent(sessionId)}/lanes/${encodeURIComponent(laneId)}/stop`,
      { method: "POST", body: { reason } },
    ),

  prompt: (
    sessionId: string,
    laneId: string,
    prompt: string,
    options: { requesterLane?: string; stepId?: string } = {},
  ) =>
    request<{ delivered: boolean }>(
      `/api/sessions/${encodeURIComponent(sessionId)}/lanes/${encodeURIComponent(laneId)}/prompt`,
      {
        method: "POST",
        body: {
          prompt,
          requester_lane: options.requesterLane ?? "",
          step_id: options.stepId ?? "",
        },
      },
    ),

  lock: (sessionId: string, laneId: string, locked: boolean, reason = "") =>
    request<Lane>(
      `/api/sessions/${encodeURIComponent(sessionId)}/lanes/${encodeURIComponent(laneId)}/lock`,
      { method: "POST", body: { locked, reason } },
    ),

  rollback: (sessionId: string, laneId: string, path: string) =>
    request<{ rolled_back: boolean; path: string }>(
      `/api/sessions/${encodeURIComponent(sessionId)}/lanes/${encodeURIComponent(laneId)}/rollback`,
      { method: "POST", body: { path } },
    ),
};

export const bus = {
  /**
   * Events after `sinceSeq`.
   *
   * `seq` is the ordering key, not a timestamp and not a ULID: the daemon assigns
   * it monotonically, so "give me everything after 412" is exact. Polling with it
   * is also self-healing — a dropped tick is recovered by the next one, which is
   * why the board polls rather than subscribing.
   */
  tail: (sessionId: string, sinceSeq = 0, limit = 200, signal?: AbortSignal) =>
    request<BusEvent[]>(
      `/api/sessions/${encodeURIComponent(sessionId)}/bus?since_seq=${sinceSeq}&limit=${limit}`,
      { signal },
    ),
};

export const tasks = {
  list: (sessionId: string, blockingOnly = false, signal?: AbortSignal) =>
    request<A2ATask[]>(
      `/api/sessions/${encodeURIComponent(sessionId)}/tasks?blocking_only=${
        blockingOnly ? "true" : "false"
      }`,
      { signal },
    ),
};

export interface AdapterDescription {
  name: string;
  available: boolean;
  version?: string | null;
  executable?: string | null;
  supports: string[];
  description?: string;
  binary?: string;
  builtin?: boolean;
  capabilities?: Record<string, unknown>;
  extra_skills?: string[];
  docs?: string | null;
}

export const adapters = {
  list: (signal?: AbortSignal) => request<AdapterDescription[]>("/api/adapters", { signal }),
};

// ---------------------------------------------------------------------------
// Relay endpoints
// ---------------------------------------------------------------------------

export const relay = {
  redeem: (invite: string, subject: string, displayName = "") =>
    request<{
      token: string;
      room: RelayRoom;
      member: { id: string; subject: string; display_name: string; role: string };
      expires_in_s: number;
    }>("/api/relay/auth/token", {
      method: "POST",
      body: { invite, subject, display_name: displayName },
    }),

  // The room token goes in the `Authorization` header: the relay authenticates
  // with `Bearer <room token>` and answers 401 without it. It used to be stored
  // in `localStorage` and dropped here, which made the room list permanently
  // empty — the credential existed everywhere except on the wire.
  rooms: (token: string, signal?: AbortSignal) =>
    request<{ rooms: RelayRoom[] }>("/api/relay/rooms", { signal, token }),

  readyz: (signal?: AbortSignal) =>
    request<{
      ok: boolean;
      uptime_s: number;
      database: { ok: boolean; error?: string };
      connections: Record<string, number>;
      rooms: Record<string, number>;
    }>("/api/relay/readyz", { signal }),
};

// ---------------------------------------------------------------------------
// Reels
// ---------------------------------------------------------------------------

/**
 * The reel payload, as assembled by `/api/reels/{id}`.
 *
 * Note what is *not* here: the casts. They are fetched one lane at a time by
 * `reelFile()`, because a ten-lane session's casts are the largest thing this
 * app ever moves and the viewer only ever displays one at a time.
 */
export interface ReelPayload {
  id: string;
  /** Null when the exporter wrote a flat `<id>.json` instead of a directory. */
  directory: string | null;
  bundle: ReelBundle;
  manifest: ReelManifest | null;
  files: Array<{ name: string; bytes: number }>;
  /** True when the exporter's own self-contained `index.html` is present. */
  has_static_viewer: boolean;
  readme: string | null;
}

export const reels = {
  /**
   * The bundle for a session.
   *
   * Returns null on 404 rather than throwing, because "this session has no reel
   * yet" is a normal state the viewer renders an empty state for — not an error.
   * Every other failure still throws, so a broken export is not silently
   * mistaken for a missing one.
   */
  bundle: async (sessionId: string, signal?: AbortSignal): Promise<ReelPayload | null> => {
    try {
      return await request<ReelPayload>(`/api/reels/${encodeURIComponent(sessionId)}`, { signal });
    } catch (error) {
      if (error instanceof ApiError && error.status === 404) return null;
      throw error;
    }
  },

  /** One file from a reel. Defaults to `reel.json`. Used lazily for the casts. */
  file: (sessionId: string, file = "reel.json", signal?: AbortSignal) =>
    request<string>(
      `/api/reels/${encodeURIComponent(sessionId)}/file?file=${encodeURIComponent(file)}`,
      { signal, timeoutMs: 30_000 },
    ),

  /** A direct URL, for `<a download>` and the iframe that hosts `index.html`. */
  fileUrl: (sessionId: string, file = "reel.json") =>
    `${apiBase()}/api/reels/${encodeURIComponent(sessionId)}/file?file=${encodeURIComponent(file)}`,
};
