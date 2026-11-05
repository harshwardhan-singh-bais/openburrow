import type { BusEvent } from "@/types/openburrow";

/**
 * The single map from daemon event types to UI behaviour.
 *
 * Pages read this instead of inventing their own string switches. Keeping the
 * mapping in one module is what makes it possible to state, and test, that every
 * animation and number is driven by a real event; when the daemon adds an event
 * the contract is the one file that needs a deliberate answer.
 */
export const CHAT_CHANNELS = [
  "session",
  "negotiations",
  "approvals",
  "governance",
  "brain",
  "handoffs",
  "recovery",
  "direct",
] as const;

export type ChatChannel = (typeof CHAT_CHANNELS)[number];

export const CHANNEL_LABELS: Record<ChatChannel, string> = {
  session: "session-thread",
  negotiations: "negotiations",
  approvals: "approvals",
  governance: "governance",
  brain: "brain",
  handoffs: "handoffs",
  recovery: "recovery",
  direct: "direct",
};

export type EventChannel = ChatChannel | "reels" | "lanes";

const CHANNEL_BY_PREFIX: Record<string, EventChannel> = {
  session: "session",
  task: "session",
  lane: "session",
  bus: "session",
  plan: "session",
  negotiation: "negotiations",
  review: "negotiations",
  approval: "approvals",
  governance: "governance",
  delegation: "governance",
  policy: "governance",
  brain: "brain",
  lesson: "brain",
  handoff: "handoffs",
  recovery: "recovery",
  checkpoint: "recovery",
  reel: "reels",
  claim: "lanes",
  conflict: "lanes",
  file: "lanes",
};

export function eventChannel(eventType: string): EventChannel {
  const prefix = eventType.split(".")[0] ?? "";
  return CHANNEL_BY_PREFIX[prefix] ?? "session";
}

export type EventReaction =
  | "lane-state"
  | "movement"
  | "speech"
  | "approval-alert"
  | "governance-alert"
  | "negotiation-alert"
  | "claim"
  | "brain"
  | "recovery"
  | "reel"
  | "audit";

const REACTION_BY_PREFIX: Record<string, EventReaction> = {
  lane: "lane-state",
  task: "lane-state",
  bus: "speech",
  negotiation: "movement",
  review: "movement",
  approval: "approval-alert",
  governance: "governance-alert",
  delegation: "governance-alert",
  policy: "governance-alert",
  claim: "claim",
  conflict: "claim",
  file: "claim",
  brain: "brain",
  lesson: "brain",
  handoff: "movement",
  recovery: "recovery",
  checkpoint: "recovery",
  reel: "reel",
};

export function eventReaction(eventType: string): EventReaction {
  const prefix = eventType.split(".")[0] ?? "";
  return REACTION_BY_PREFIX[prefix] ?? "audit";
}

const ACTIONABLE_TYPES = new Set([
  "approval.awaiting",
  "approval.escalated",
  "governance.flag",
  "delegation.rejected",
  "negotiation.escalated",
  "conflict.predicted",
  "recovery.dead_lettered",
  "recovery.orphan_requeued",
  "task.auth_required",
  "task.input_required",
]);

export function isActionableEvent(eventType: string): boolean {
  return ACTIONABLE_TYPES.has(eventType) || eventReaction(eventType) === "approval-alert";
}

export function isBlockingEvent(event: BusEvent): boolean {
  return event.priority === "blocking" || isActionableEvent(event.event_type);
}

/** Human phrase for a chat message badge, derived from the event family. */
export function messageKind(event: BusEvent): string {
  const payload = event.payload ?? {};
  const explicit = payload.intent ?? payload.performative ?? payload.kind;
  if (typeof explicit === "string" && explicit) return explicit;
  const suffix = event.event_type.split(".").slice(1).join(".");
  return suffix || event.event_type;
}

/** The alert object the shell renders from a real event. */
export interface AlertItem {
  id: string;
  kind: "approval" | "negotiation" | "governance" | "task" | "recovery";
  title: string;
  detail: string;
  href: string;
  seq: number;
  laneId?: string | null;
}

const ALERT_KIND: Record<string, AlertItem["kind"]> = {
  "approval.awaiting": "approval",
  "approval.escalated": "approval",
  "negotiation.escalated": "negotiation",
  "governance.flag": "governance",
  "delegation.rejected": "governance",
  "task.auth_required": "task",
  "task.input_required": "task",
  "recovery.dead_lettered": "recovery",
  "recovery.orphan_requeued": "recovery",
};

export function alertFromEvent(event: BusEvent, sessionId: string): AlertItem | null {
  const kind = ALERT_KIND[event.event_type];
  if (!kind) return null;
  const hrefByKind: Record<AlertItem["kind"], string> = {
    approval: "/approvals",
    negotiation: "/negotiations",
    governance: "/governance",
    task: "/approvals",
    recovery: "/recovery",
  };
  return {
    id: event.id,
    kind,
    title: event.event_type,
    detail: event.summary,
    href: `${hrefByKind[kind]}?session=${encodeURIComponent(sessionId)}`,
    seq: event.seq,
    laneId: event.lane_id,
  };
}
