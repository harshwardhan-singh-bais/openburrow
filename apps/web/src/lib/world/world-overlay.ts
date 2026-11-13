import type * as THREE from "three";

import type { HarnessIdentity } from "@/lib/harness-identity";

interface LabelEntry {
  el: HTMLButtonElement;
  nameEl: HTMLSpanElement;
  metaEl: HTMLSpanElement;
  statusEl: HTMLSpanElement;
  anchor: () => THREE.Vector3;
  laneId: string;
}

interface BubbleEntry {
  el: HTMLDivElement;
  anchor: () => THREE.Vector3;
  createdAt: number;
  ttl: number;
  laneId: string | null;
}

/**
 * DOM overlay anchored to 3D points.
 *
 * Speech bubbles are DOM rather than sprites because their text has to stay
 * readable at any zoom and selectable for accessibility; the engine projects
 * anchors each frame and writes transforms directly, avoiding a 60fps React
 * render.
 */
export class WorldOverlay {
  readonly root: HTMLDivElement;
  private labels = new Map<string, LabelEntry>();
  /** In first-person view the camera is inside this lane's head; its own tag would cover the screen. */
  hiddenLaneId: string | null = null;
  private bubbles: BubbleEntry[] = [];

  constructor(container: HTMLElement) {
    this.root = document.createElement("div");
    this.root.className = "world-overlay";
    this.root.setAttribute("aria-label", "World labels and messages");
    container.appendChild(this.root);
  }

  addLabel(
    laneId: string,
    identity: HarnessIdentity,
    name: string,
    status: string,
    anchor: () => THREE.Vector3,
    onClick: (laneId: string) => void,
  ): void {
    this.removeLabel(laneId);
    const el = document.createElement("button");
    el.type = "button";
    el.className = "world-lane-label";
    el.dataset.harness = identity.id;
    el.dataset.status = status;
    el.title = `Open ${name} (${identity.label})`;
    el.addEventListener("pointerdown", (event) => event.stopPropagation());
    el.addEventListener("click", (event) => {
      event.stopPropagation();
      onClick(laneId);
    });

    const dot = document.createElement("span");
    dot.className = "world-lane-dot";
    dot.style.backgroundColor = identity.color;
    dot.textContent = identity.glyph;

    const nameEl = document.createElement("span");
    nameEl.className = "world-lane-name";
    nameEl.textContent = name;

    const metaEl = document.createElement("span");
    metaEl.className = "world-lane-meta";
    metaEl.textContent = identity.label;

    const statusEl = document.createElement("span");
    statusEl.className = "world-lane-status";
    statusEl.textContent = status;

    el.append(dot, nameEl, metaEl, statusEl);
    this.root.appendChild(el);
    this.labels.set(laneId, { el, nameEl, metaEl, statusEl, anchor, laneId });
  }

  updateLabel(laneId: string, update: { name?: string; harnessLabel?: string; status?: string }): void {
    const entry = this.labels.get(laneId);
    if (!entry) return;
    if (update.name !== undefined) entry.nameEl.textContent = update.name;
    if (update.harnessLabel !== undefined) entry.metaEl.textContent = update.harnessLabel;
    if (update.status !== undefined) {
      entry.statusEl.textContent = update.status;
      entry.el.dataset.status = update.status;
    }
  }

  removeLabel(laneId: string): void {
    const entry = this.labels.get(laneId);
    if (!entry) return;
    entry.el.remove();
    this.labels.delete(laneId);
  }

  clearLabels(): void {
    for (const entry of this.labels.values()) entry.el.remove();
    this.labels.clear();
  }

  addBubble(
    anchor: () => THREE.Vector3,
    text: string,
    kind: "message" | "negotiation" | "warn" | "governance" | "handoff" | "approval",
    now: number,
    laneId: string | null = null,
    ttl = 7000,
  ): void {
    const existing = this.bubbles.filter((bubble) => laneId !== null && bubble.laneId === laneId);
    if (existing.length >= 2) {
      const oldest = existing[0];
      if (oldest) {
        oldest.el.remove();
        this.bubbles = this.bubbles.filter((bubble) => bubble !== oldest);
      }
    }
    if (this.bubbles.length >= 12) {
      const oldest = this.bubbles.shift();
      oldest?.el.remove();
    }

    const el = document.createElement("div");
    el.className = `world-bubble world-bubble--${kind}`;
    el.textContent = text.length > 130 ? `${text.slice(0, 127)}…` : text;
    this.root.appendChild(el);
    this.bubbles.push({ el, anchor, createdAt: now, ttl, laneId });
  }

  update(camera: THREE.Camera, width: number, height: number, now: number): void {
    const project = (world: THREE.Vector3) => {
      const projected = world.clone().project(camera);
      return {
        visible: projected.z > -1 && projected.z < 1,
        x: (projected.x * 0.5 + 0.5) * width,
        y: (-projected.y * 0.5 + 0.5) * height,
      };
    };

    for (const entry of this.labels.values()) {
      const point = project(entry.anchor());
      if (entry.laneId === this.hiddenLaneId || !point.visible || point.x < -60 || point.x > width + 60 || point.y < -30 || point.y > height + 80) {
        entry.el.style.visibility = "hidden";
        continue;
      }
      entry.el.style.visibility = "visible";
      entry.el.style.transform = `translate3d(${point.x}px, ${point.y}px, 0) translate(-50%, 0)`;
    }

    const alive: BubbleEntry[] = [];
    for (const bubble of this.bubbles) {
      const age = now - bubble.createdAt;
      if (age >= bubble.ttl) {
        bubble.el.remove();
        continue;
      }
      alive.push(bubble);
      const point = project(bubble.anchor());
      if (bubble.laneId === this.hiddenLaneId || !point.visible || point.x < -120 || point.x > width + 120 || point.y < -80) {
        bubble.el.style.visibility = "hidden";
        continue;
      }
      const fade = age > bubble.ttl - 700 ? Math.max(0, (bubble.ttl - age) / 700) : 1;
      bubble.el.style.visibility = "visible";
      bubble.el.style.opacity = String(fade);
      bubble.el.style.transform = `translate3d(${point.x}px, ${point.y}px, 0) translate(-50%, -100%)`;
    }
    this.bubbles = alive;
  }

  bubbleCount(): number {
    return this.bubbles.length;
  }

  dispose(): void {
    this.clearLabels();
    for (const bubble of this.bubbles) bubble.el.remove();
    this.bubbles = [];
    this.root.remove();
  }
}
