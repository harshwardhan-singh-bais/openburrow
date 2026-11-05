import { describe, expect, it } from "vitest";

import { EVENT_TYPE_SET, EVENT_TYPES } from "@/lib/event-schema.generated";
import { eventChannel } from "@/lib/event-contract";
import { versionMismatch } from "@/lib/version";

describe("generated event schema", () => {
  it("mirrors daemon event types, sorted and unique", () => {
    expect(EVENT_TYPES.length).toBeGreaterThan(70);
    expect(new Set(EVENT_TYPES).size).toBe(EVENT_TYPES.length);
    expect([...EVENT_TYPES]).toEqual([...EVENT_TYPES].sort());
  });

  it("includes the dashboard control-plane additions", () => {
    for (const type of [
      "approval.awaiting",
      "governance.flag",
      "lane.locked",
      "lane.rolled_back",
      "daemon.admission_paused",
      "webhook.received",
    ]) {
      expect(EVENT_TYPE_SET.has(type)).toBe(true);
    }
  });
});

describe("bridge API version", () => {
  it("flags only a known mismatch", () => {
    expect(versionMismatch("1", "1")).toBe(false);
    expect(versionMismatch("2", "1")).toBe(true);
    expect(versionMismatch(null, "1")).toBe(false);
    expect(versionMismatch(undefined, "1")).toBe(false);
  });
});

describe("event contract", () => {
  it("routes new control events to a channel", () => {
    expect(eventChannel("lane.locked")).toBeTruthy();
    expect(eventChannel("lane.rolled_back")).toBeTruthy();
    expect(eventChannel("daemon.admission_paused")).toBeTruthy();
  });
});
