/**
 * Stable visual identity per harness.
 *
 * Colour is never the only channel: every harness also gets a distinct shape and
 * glyph, because a colourblind reader should still be able to tell Claude Code
 * from Codex in the voxel world, the chat room, and the file table. The Three.js
 * scene uses the hex value; the DOM uses the same hex colour.
 */
export type HarnessShape = "hex" | "diamond" | "square" | "triangle" | "circle" | "pill";

export interface HarnessIdentity {
  id: string;
  label: string;
  color: string;
  soft: string;
  shape: HarnessShape;
  glyph: string;
}

const IDENTITIES: Record<string, HarnessIdentity> = {
  "claude-code": {
    id: "claude-code",
    label: "Claude Code",
    color: "#D97757",
    soft: "#3a2218",
    shape: "hex",
    glyph: "C",
  },
  codex: {
    id: "codex",
    label: "Codex",
    color: "#10A37F",
    soft: "#102e27",
    shape: "diamond",
    glyph: "X",
  },
  crush: {
    id: "crush",
    label: "Crush",
    color: "#E6A532",
    soft: "#3a2d12",
    shape: "square",
    glyph: "K",
  },
  gemini: {
    id: "gemini",
    label: "Gemini",
    color: "#4C8DF6",
    soft: "#16243f",
    shape: "triangle",
    glyph: "G",
  },
  opencode: {
    id: "opencode",
    label: "OpenCode",
    color: "#A78BFA",
    soft: "#251f3f",
    shape: "circle",
    glyph: "O",
  },
  vscode: {
    id: "vscode",
    label: "VS Code",
    color: "#38BDF8",
    soft: "#122c3a",
    shape: "pill",
    glyph: "V",
  },
  aider: {
    id: "aider",
    label: "Aider",
    color: "#F472B6",
    soft: "#3a1d2e",
    shape: "diamond",
    glyph: "A",
  },
  goose: {
    id: "goose",
    label: "Goose",
    color: "#FBBF24",
    soft: "#3a3014",
    shape: "triangle",
    glyph: "S",
  },
  openhands: {
    id: "openhands",
    label: "OpenHands",
    color: "#2DD4BF",
    soft: "#12302d",
    shape: "hex",
    glyph: "H",
  },
  mock: {
    id: "mock",
    label: "Mock",
    color: "#94A3B8",
    soft: "#242a35",
    shape: "square",
    glyph: "M",
  },
};

const FALLBACK: HarnessIdentity = {
  id: "custom",
  label: "Custom harness",
  color: "#94A3B8",
  soft: "#242a35",
  shape: "circle",
  glyph: "?",
};

export function harnessIdentity(name: string): HarnessIdentity {
  const key = name.trim().toLowerCase();
  return IDENTITIES[key] ?? { ...FALLBACK, id: key || "custom", label: name || "Custom harness" };
}

export function harnessLabel(name: string): string {
  return harnessIdentity(name).label;
}
