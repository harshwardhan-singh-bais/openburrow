import { describe, expect, test } from "vitest";

import { demoSnapshot, DEMO_SESSION_ID } from "@/lib/demo-session";
import {
  alertFromEvent,
  CHAT_CHANNELS,
  eventChannel,
  eventReaction,
  isActionableEvent,
  messageKind,
} from "@/lib/event-contract";
import { harnessIdentity } from "@/lib/harness-identity";
import { chamberLayout, claimConflicts } from "@/lib/world/voxel";

describe("harness identity", () => {
  test("every known harness has a distinct colour and shape", () => {
    const names = [
      "claude-code",
      "codex",
      "crush",
      "gemini",
      "opencode",
      "vscode",
      "aider",
      "goose",
      "openhands",
      "mock",
    ];
    const identities = names.map((name) => harnessIdentity(name));
    expect(new Set(identities.map((item) => item.color)).size).toBe(names.length);
    expect(new Set(identities.map((item) => item.shape)).size).toBeGreaterThanOrEqual(4);
  });

  test("unknown harnesses get a stable labelled fallback, never undefined", () => {
    const identity = harnessIdentity("my-custom-harness");
    expect(identity.label).toBe("my-custom-harness");
    expect(identity.color).toMatch(/^#[0-9a-f]{6}$/i);
    expect(identity.glyph.length).toBeGreaterThan(0);
  });
});

describe("event contract", () => {
  test("every mapped channel is a declared chat channel or an internal sink", () => {
    const samples = [
      "session.created",
      "lane.status",
      "bus.message",
      "negotiation.move",
      "approval.awaiting",
      "governance.flag",
      "brain.lesson_promoted",
      "handoff.created",
      "recovery.orphan_requeued",
      "claim.created",
      "reel.exported",
    ];
    for (const type of samples) {
      const channel = eventChannel(type);
      expect([...CHAT_CHANNELS, "reels", "lanes"]).toContain(channel);
      expect(eventReaction(type)).toBeTruthy();
    }
  });

  test("blocking and actionable types are the ones that raise alerts", () => {
    expect(isActionableEvent("approval.awaiting")).toBe(true);
    expect(isActionableEvent("governance.flag")).toBe(true);
    expect(isActionableEvent("lane.status")).toBe(false);
  });

  test("alertFromEvent links to the resolving page and carries the seq", () => {
    const snapshot = demoSnapshot();
    const flag = snapshot.events.find((event) => event.event_type === "governance.flag");
    expect(flag).toBeDefined();
    const alert = alertFromEvent(flag!, DEMO_SESSION_ID);
    expect(alert).not.toBeNull();
    expect(alert?.kind).toBe("governance");
    expect(alert?.href).toContain("/governance?session=");
    expect(alert?.seq).toBe(flag!.seq);
    expect(alertFromEvent({ ...flag!, event_type: "lane.status" }, DEMO_SESSION_ID)).toBeNull();
  });

  test("messageKind prefers an explicit performative", () => {
    const snapshot = demoSnapshot();
    const message = snapshot.events.find((event) => event.event_type === "bus.message");
    expect(message).toBeDefined();
    expect(messageKind(message!)).toBe("propose");
  });
});

describe("demo fixture", () => {
  test("lanes, events, claims, approvals and plan are internally consistent", () => {
    const snapshot = demoSnapshot();
    const laneIds = new Set(snapshot.lanes.map((lane) => lane.id));
    expect(laneIds.size).toBeGreaterThanOrEqual(4);
    for (const event of snapshot.events) {
      if (event.lane_id) expect(laneIds.has(event.lane_id)).toBe(true);
    }
    for (const claim of snapshot.claims) {
      expect(laneIds.has(claim.lane_id)).toBe(true);
    }
    expect(snapshot.approvals.some((approval) => approval.status === "pending")).toBe(true);
    expect(snapshot.tasks.some((task) => task.state === "auth_required")).toBe(true);
    expect(snapshot.plan.steps.length).toBeGreaterThan(0);
    expect(snapshot.events.map((event) => event.seq)).toEqual(
      [...snapshot.events.map((event) => event.seq)].sort((a, b) => a - b),
    );
  });

  test("the fixture includes a claim collision and a pending approval event", () => {
    const snapshot = demoSnapshot();
    expect(claimConflicts(snapshot.claims).length).toBeGreaterThan(0);
    expect(snapshot.events.some((event) => event.event_type === "approval.awaiting")).toBe(true);
    expect(snapshot.events.some((event) => event.event_type === "conflict.predicted")).toBe(true);
  });
});

describe("voxel layout", () => {
  test("chambers are placed on distinct grid-snapped centres", () => {
    const layouts = chamberLayout([{ id: "a" }, { id: "b" }, { id: "c" }, { id: "d" }]);
    expect(new Set(layouts.map((item) => `${item.cx},${item.cz}`)).size).toBe(4);
    for (const layout of layouts) {
      expect(Number.isInteger(layout.cx)).toBe(true);
      expect(Number.isInteger(layout.cz)).toBe(true);
      expect(Number.isInteger(layout.doorX)).toBe(true);
      expect(Number.isInteger(layout.doorZ)).toBe(true);
    }
  });

  test("claims from different lanes conflict on overlapping files and globs", () => {
    const base = {
      session_id: "s",
      owner: "u",
      kind: "file",
      status: "active",
      patterns: [] as string[],
    };
    expect(
      claimConflicts([
        { ...base, id: "c1", lane_id: "a", resource: "src/checkout/cart.ts" },
        { ...base, id: "c2", lane_id: "b", resource: "src/checkout/*" },
      ]).length,
    ).toBe(1);
    expect(
      claimConflicts([
        { ...base, id: "c1", lane_id: "a", resource: "src/checkout/cart.ts" },
        { ...base, id: "c2", lane_id: "a", resource: "src/checkout/*" },
      ]).length,
    ).toBe(0);
    expect(
      claimConflicts([
        { ...base, id: "c1", lane_id: "a", resource: "src/a.ts" },
        { ...base, id: "c2", lane_id: "b", resource: "src/b.ts" },
      ]).length,
    ).toBe(0);
  });
});
