import * as THREE from "three";

import type { ClaimView } from "@/lib/api";
import { blockMaterials, blockTexture, type BlockKind } from "@/lib/world/textures";

/**
 * The Cherry Grove: a voxel valley built to look like a shader-rendered
 * cherry-blossom biome at golden hour.
 *
 * A lily pond fills the valley floor. A plank deck with a torii gate and the
 * event beacon floats in the middle; each lane gets a pink-plank pavilion on
 * the shore, joined to the deck by a bridge. Terraced hills rise behind the
 * pavilions, covered in giant cherry trees hung with lanterns.
 *
 * Seasons recolour the same layout rather than moving anything, so a season
 * change never moves an agent or a claim crate. Everything is seeded from tile
 * coordinates: the same session always grows the same grove.
 */

export type Season = "spring" | "summer" | "autumn" | "winter";
export const SEASONS: Season[] = ["spring", "summer", "autumn", "winter"];

export interface ChamberLayout {
  index: number;
  laneId: string;
  cx: number;
  cz: number;
  dirX: number;
  dirZ: number;
  farX: number;
  farZ: number;
  doorX: number;
  doorZ: number;
}

/** Colours the engine still uses directly (beacon, particles, sky). */
export const PALETTE = {
  sky: "#f7c6b0",
  beacon: "#ff8fb8",
  beaconAlert: "#ff4d4d",
  petal: "#f48fb1",
  blossom: "#ffb7d0",
  blossomPale: "#ffe1ec",
} as const;

interface SeasonLook {
  grass: string;
  tallGrass: string;
  /** Leaf tints; empty means bare branches. */
  canopy: string[];
  canopyGap: number;
  /** Flat flower patches on the grass. */
  petals: string[];
  water: string;
  frozen: boolean;
}

export const SEASON_LOOK: Record<Season, SeasonLook> = {
  spring: {
    grass: "#9ad466",
    tallGrass: "#7fc45a",
    canopy: ["#ffb3c9", "#ff9fbd", "#ffc8d8", "#f58fb0", "#ffd6e2"],
    canopyGap: 0.05,
    petals: ["#ff9fbd", "#ffb3c9", "#f58fb0"],
    water: "#7fb8c9",
    frozen: false,
  },
  summer: {
    grass: "#6cc24a",
    tallGrass: "#58a83c",
    canopy: ["#5cb85c", "#4ea84e", "#6cc96a", "#ffc2d9"],
    canopyGap: 0.04,
    petals: ["#ffffff", "#ffe36e"],
    water: "#5fa8c0",
    frozen: false,
  },
  autumn: {
    grass: "#c9b35c",
    tallGrass: "#b39a48",
    canopy: ["#e8622c", "#f28c28", "#d9402b", "#f5b041", "#c2452f"],
    canopyGap: 0.28,
    petals: ["#e8622c", "#f28c28", "#d9402b"],
    water: "#7a9aa6",
    frozen: false,
  },
  winter: {
    grass: "#f4f8fc",
    tallGrass: "#e9eef3",
    canopy: [],
    canopyGap: 1,
    petals: [],
    water: "#cfe6f2",
    frozen: true,
  },
};

function hash2(x: number, z: number): number {
  const value = Math.sin(x * 127.1 + z * 311.7) * 43758.5453;
  return value - Math.floor(value);
}

/** Smooth value noise on a coarse grid. */
function noise2(x: number, z: number, scale: number): number {
  const gx = x / scale;
  const gz = z / scale;
  const x0 = Math.floor(gx);
  const z0 = Math.floor(gz);
  const tx = gx - x0;
  const tz = gz - z0;
  const sx = tx * tx * (3 - 2 * tx);
  const sz = tz * tz * (3 - 2 * tz);
  const a = hash2(x0, z0);
  const b = hash2(x0 + 1, z0);
  const c = hash2(x0, z0 + 1);
  const d = hash2(x0 + 1, z0 + 1);
  return a + (b - a) * sx + (c - a) * sz + (a - b - c + d) * sx * sz;
}

function snap(value: number): number {
  return Math.round(value);
}

function pick<T>(list: readonly T[], h: number, fallback: T): T {
  return list[Math.floor(h * list.length)] ?? fallback;
}

/**
 * Place lane pavilions on a ring around the pond.
 *
 * Grid-snapped centres keep bridges and walls aligned to whole voxels; a
 * fractional centre produces half-block seams that read as broken geometry.
 */
export function chamberLayout(lanes: Array<{ id: string }>): ChamberLayout[] {
  const count = Math.max(1, lanes.length);
  // Grows with the lane count so pavilions (11 blocks wide) never overlap,
  // whether a session has 2 lanes or 20.
  const radius = Math.max(30, Math.ceil((count * 13) / (Math.PI * 2)));
  return lanes.map((lane, index) => {
    const angle = -Math.PI / 2 + (index * Math.PI * 2) / count;
    const cx = snap(Math.cos(angle) * radius);
    const cz = snap(Math.sin(angle) * radius);
    const length = Math.hypot(cx, cz) || 1;
    const dirX = -cx / length;
    const dirZ = -cz / length;
    return {
      index,
      laneId: lane.id,
      cx,
      cz,
      dirX,
      dirZ,
      farX: -dirX,
      farZ: -dirZ,
      doorX: snap(cx + dirX * 5),
      doorZ: snap(cz + dirZ * 5),
    };
  });
}

function ringRadius(layouts: ChamberLayout[]): number {
  return Math.max(22, ...layouts.map((layout) => Math.hypot(layout.cx, layout.cz)));
}

/** Pond edge. Also the camera's framing radius. */
export function lakeRadius(layouts: ChamberLayout[]): number {
  return Math.ceil(ringRadius(layouts) - 7);
}

/**
 * Half the side of the square world, in blocks. The lanes sit in the middle
 * of it; everything past them is open country to walk: terraced hills, a
 * stream, ponds, houses, a hillside shrine and mountains at the rim. At least
 * 100, growing with the lane ring so big sessions still get countryside.
 */
function worldHalf(ring: number): number {
  return Math.max(100, Math.ceil(ring + 66));
}

/** Edge of the whole world (half its side). */
export function islandRadius(layouts: ChamberLayout[]): number {
  return worldHalf(ringRadius(layouts));
}

export const WATER_Y = -0.35;
const DECK_RADIUS = 6.5;

export interface Placed {
  x: number;
  y: number;
  z: number;
  /** Instance tint (leaves, flowers); omitted means untinted. */
  color?: string;
  /** Non-uniform size for posts, rails and chains. Default: a full block. */
  sx?: number;
  sy?: number;
  sz?: number;
}

export interface WorldBuild {
  blocks: Map<BlockKind, Placed[]>;
  /** Crossed-quad tall grass. */
  tufts: Placed[];
  /** Flat flower patches lying on block tops. */
  petals: Placed[];
  lilies: Placed[];
  /** Walkable surface height per column, keyed "x|z". */
  heights: Map<string, number>;
  /** A few lantern positions worth a real point light. */
  lights: THREE.Vector3[];
  look: SeasonLook;
}

class Builder {
  readonly blocks = new Map<BlockKind, Map<string, Placed>>();
  readonly reserved = new Set<string>();
  readonly heights = new Map<string, number>();
  readonly tufts: Placed[] = [];
  readonly petals: Placed[] = [];
  readonly lilies: Placed[] = [];
  readonly lights: THREE.Vector3[] = [];
  /** Levelled ground for built things on the hills: height and top block. */
  readonly pads = new Map<string, { h: number; kind: BlockKind }>();

  pad(x: number, z: number, h: number, kind: BlockKind): void {
    this.pads.set(`${x}|${z}`, { h, kind });
    this.reserve(x, z);
  }

  set(kind: BlockKind, x: number, y: number, z: number, extra: Omit<Placed, "x" | "y" | "z"> = {}): void {
    let bucket = this.blocks.get(kind);
    if (!bucket) {
      bucket = new Map();
      this.blocks.set(kind, bucket);
    }
    bucket.set(`${x}|${y}|${z}`, { x, y, z, ...extra });
  }

  reserve(x: number, z: number): void {
    this.reserved.add(`${x}|${z}`);
  }

  isReserved(x: number, z: number): boolean {
    return this.reserved.has(`${x}|${z}`);
  }

  setHeight(x: number, z: number, h: number): void {
    this.heights.set(`${x}|${z}`, h);
  }

  heightAt(x: number, z: number): number | undefined {
    return this.heights.get(`${x}|${z}`);
  }
}

function addLantern(b: Builder, x: number, y: number, z: number, light: boolean): void {
  b.set("darkPlanks", x, y + 0.45, z, { sx: 0.08, sy: 0.5, sz: 0.08 });
  b.set("lantern", x, y, z, { sx: 0.46, sy: 0.5, sz: 0.46 });
  if (light && b.lights.length < 10) b.lights.push(new THREE.Vector3(x, y, z));
}

/** Centre deck with torii gate and beacon plinth. */
function addDeck(b: Builder): void {
  for (let x = -7; x <= 7; x += 1) {
    for (let z = -7; z <= 7; z += 1) {
      const d = Math.hypot(x, z);
      if (d > DECK_RADIUS) continue;
      b.set(d > DECK_RADIUS - 1 ? "darkPlanks" : "planks", x, -0.5, z);
      b.reserve(x, z);
      b.setHeight(x, z, 0);
    }
  }
  b.set("stone", 0, 0.5, 0);
  // Torii gate across the deck's +z side, facing the default camera.
  for (const px of [-3, 3]) {
    for (let y = 0.5; y <= 4.5; y += 1) b.set("red", px, y, 4, { sx: 0.7, sz: 0.7 });
    b.set("darkPlanks", px, 0.15, 4, { sx: 0.9, sy: 0.3, sz: 0.9 });
  }
  for (let x = -4; x <= 4; x += 1) {
    b.set("red", x, 5.5, 4, { sz: 0.8 });
    if (Math.abs(x) <= 3) b.set("red", x, 4.1, 4, { sy: 0.4, sz: 0.5 });
  }
  b.set("darkPlanks", -5, 5.75, 4, { sy: 0.5, sz: 0.8 });
  b.set("darkPlanks", 5, 5.75, 4, { sy: 0.5, sz: 0.8 });
  for (let x = -5; x <= 5; x += 1) b.set("darkPlanks", x, 6.15, 4, { sy: 0.3, sz: 1 });
  addLantern(b, -2, 3.4, 4, true);
  addLantern(b, 2, 3.4, 4, false);
}

/** Pink plank bridge from the deck to a pavilion, with rails. */
function addBridge(b: Builder, layout: ChamberLayout): void {
  const start = DECK_RADIUS - 0.5;
  const end = Math.hypot(layout.cx, layout.cz) - 5;
  const steps = Math.ceil((end - start) * 2);
  const perpX = -layout.dirZ;
  const perpZ = layout.dirX;
  for (let step = 0; step <= steps; step += 1) {
    const dist = start + ((end - start) * step) / Math.max(1, steps);
    const cx = snap(-layout.dirX * dist);
    const cz = snap(-layout.dirZ * dist);
    for (let o = -1; o <= 1; o += 1) {
      const x = snap(cx + perpX * o);
      const z = snap(cz + perpZ * o);
      if (b.isReserved(x, z)) continue;
      b.set("planks", x, -0.5, z);
      b.reserve(x, z);
      b.setHeight(x, z, 0);
    }
    if (step % 8 === 0) {
      for (const side of [-2, 2]) {
        const x = snap(cx + perpX * side);
        const z = snap(cz + perpZ * side);
        if (b.isReserved(x, z)) continue;
        b.set("planks", x, 0.4, z, { sx: 0.25, sy: 1.8, sz: 0.25 });
        if (step % 16 === 8) addLantern(b, x, 1.6, z, false);
      }
    }
  }
}

/**
 * Lane pavilion: pink plank floor, cherry-log corner posts, pink railings
 * with a gap facing the deck, roof beams hung with lanterns. Open-topped so
 * the camera always sees the agent inside.
 */
function addPavilion(b: Builder, layout: ChamberLayout, winter: boolean): void {
  const { cx, cz, dirX, dirZ, farX, farZ } = layout;
  const perpX = -farZ;
  const perpZ = farX;
  for (let dx = -5; dx <= 5; dx += 1) {
    for (let dz = -5; dz <= 5; dz += 1) {
      const x = cx + dx;
      const z = cz + dz;
      b.reserve(x, z);
      b.setHeight(x, z, 0);
      const edge = Math.abs(dx) === 5 || Math.abs(dz) === 5;
      b.set(edge ? "darkPlanks" : "planks", x, -0.5, z);
      b.set("stone", x, -1.5, z);
      if (!edge) continue;
      const corner = Math.abs(dx) === 5 && Math.abs(dz) === 5;
      if (corner) {
        for (let y = 0.5; y <= 3.5; y += 1) b.set("log", x, y, z);
        if (winter) b.set("snow", x, 4.1, z, { sy: 0.2 });
        continue;
      }
      // Gap in the rail facing the bridge.
      const dot = dx * dirX + dz * dirZ;
      const cross = Math.abs(dx * dirZ - dz * dirX);
      const doorway = dot > 4 && cross <= 1.4;
      if (!doorway) {
        b.set("planks", x, 0.5, z, { sx: 0.22, sy: 1, sz: 0.22 });
        b.set("planks", x, 0.95, z, { sx: Math.abs(dz) === 5 ? 1 : 0.18, sy: 0.14, sz: Math.abs(dx) === 5 ? 1 : 0.18 });
      }
      // Roof beams.
      b.set("darkPlanks", x, 3.7, z, { sy: 0.35 });
      if (winter) b.set("snow", x, 4, z, { sy: 0.2 });
    }
  }
  for (const [sx, sz] of [
    [-3, -5],
    [3, 5],
    [5, 2],
    [-5, -2],
  ] as const) {
    addLantern(b, cx + sx, 3, cz + sz, sx === -3);
  }
  // Crafting desk and a bed.
  const deskX = snap(cx + farX * 2.8);
  const deskZ = snap(cz + farZ * 2.8);
  b.set("darkPlanks", deskX, 0.5, deskZ);
  b.set("log", deskX + snap(perpX), 0.5, deskZ + snap(perpZ));
  const bedX = snap(cx + perpX * 3);
  const bedZ = snap(cz + perpZ * 3);
  b.set("red", bedX, 0.3, bedZ, { sy: 0.6 });
  b.set("snow", bedX + snap(farX), 0.3, bedZ + snap(farZ), { sy: 0.6 });
}

/**
 * A cherry tree in the grove style: a crooked trunk splitting into two or
 * three limbs, each crowned by a wide, flat-bottomed canopy that droops at the
 * rim, with lanterns hanging beneath. `scale` > 1 makes the giants.
 */
function addCherryTree(b: Builder, look: SeasonLook, x: number, baseY: number, z: number, scale: number): void {
  const giant = scale > 1.3;
  const height = Math.round((5 + hash2(x * 3, z * 5) * 3) * scale);
  const trunk = (tx: number, ty: number, tz: number) => {
    b.set("log", tx, ty, tz);
    if (giant) {
      b.set("log", tx + 1, ty, tz);
      b.set("log", tx, ty, tz + 1);
      b.set("log", tx + 1, ty, tz + 1);
    }
  };
  for (let y = 0; y < height; y += 1) trunk(x, baseY + y + 0.5, z);
  const top = baseY + height;
  const limbs = giant ? 3 : 2;
  const crowns: Array<[number, number, number]> = [];
  for (let i = 0; i < limbs; i += 1) {
    const angle = (i / limbs) * Math.PI * 2 + hash2(x, z) * 6;
    const reach = (2 + hash2(x + i, z) * 2) * scale;
    let lx = x;
    let lz = z;
    let ly = top - 1.5;
    const steps = Math.ceil(reach);
    for (let s = 1; s <= steps; s += 1) {
      lx = snap(x + Math.cos(angle) * s);
      lz = snap(z + Math.sin(angle) * s);
      ly += s % 2 === 0 ? 1 : 0;
      b.set("log", lx, ly + 0.5, lz);
    }
    crowns.push([lx, ly + 1.5, lz]);
  }
  crowns.push([x, top + 0.5, z]);

  if (look.canopy.length === 0) {
    // Winter: snow caps on the limb ends only.
    for (const [cx2, cy, cz2] of crowns) b.set("snow", cx2, cy, cz2, { sy: 0.35 });
    return;
  }
  let lanterns = 0;
  for (const [cx2, cy, cz2] of crowns) {
    const r = (2.6 + hash2(cx2, cz2) * 1.4) * (giant ? 1.35 : 1);
    const span = Math.ceil(r);
    for (let ox = -span; ox <= span; ox += 1) {
      for (let oz = -span; oz <= span; oz += 1) {
        const flat = Math.hypot(ox, oz);
        if (flat > r) continue;
        // Flat-bottomed dome: thick in the middle, one block at the rim, and a
        // drooping fringe that hangs below the rim like the reference.
        const thickness = Math.max(1, Math.round((1 - flat / r) * 3.2));
        for (let oy = 0; oy < thickness; oy += 1) {
          const h = hash2(cx2 + ox * 7 + oy * 13, cz2 + oz * 11);
          if (h < look.canopyGap) continue;
          b.set("leaves", cx2 + ox, cy + oy, cz2 + oz, { color: pick(look.canopy, hash2(ox + cx2, oz - oy), "#ffb3c9") });
        }
        if (flat > r - 1.2 && hash2(ox * 3 + cx2, oz * 5 + cz2) > 0.6) {
          b.set("leaves", cx2 + ox, cy - 1, cz2 + oz, { color: pick(look.canopy, hash2(oz, ox), "#ffb3c9") });
          // String lights along the drooping rim: tiny glowing beads that
          // bloom at night.
          if (hash2(ox * 5 + cz2, oz * 3 - cx2) > 0.55) {
            b.set("lantern", cx2 + ox, cy - 1.62, cz2 + oz, { sx: 0.16, sy: 0.16, sz: 0.16 });
          }
        }
        if (lanterns < (giant ? 6 : 3) && flat > r * 0.4 && flat < r * 0.8 && hash2(ox + cz2, oz + cx2) > 0.8) {
          lanterns += 1;
          b.set("darkPlanks", cx2 + ox, cy - 0.9, cz2 + oz, { sx: 0.06, sy: 1.2, sz: 0.06 });
          addLantern(b, cx2 + ox, cy - 1.9, cz2 + oz, giant);
        }
      }
    }
  }
}

function pondCentre(ring: number): { x: number; z: number } {
  return { x: Math.round(Math.cos(2.3) * (ring + 28)), z: Math.round(Math.sin(2.3) * (ring + 28)) };
}

/** Three octaves of value noise in [0, 1]. */
function fbm(x: number, z: number): number {
  return noise2(x, z, 31) * 0.55 + noise2(x + 91, z - 37, 14) * 0.3 + noise2(x - 13, z + 71, 6) * 0.15;
}

/** Centre line of the stream that leaves the pond eastward and wanders off. */
function streamZ(x: number): number {
  return 8 + Math.sin(x / 13) * 6 + (noise2(x, 3, 22) - 0.5) * 14;
}

/**
 * Natural terrain height of a column: -1 for water, 0 for the flat shore the
 * pavilions stand on, rising through terraced hills to mountains at the rim.
 * -99 is outside the world.
 */
function naturalHeight(x: number, z: number, lake: number, ring: number): number {
  const edge = worldHalf(ring);
  if (Math.max(Math.abs(x), Math.abs(z)) > edge) return -99;
  // An irregular pond, not a circle: stretched, then wobbled by noise.
  const wobble = (noise2(x + 200, z, 9) - 0.5) * 8;
  const fromLake = Math.hypot(x * 0.82, z * 1.05) + wobble - lake;
  if (fromLake < 0) return -1;
  const fromStream = x > lake * 0.6 ? Math.abs(z - streamZ(x)) - 1.4 - noise2(x, z, 4) * 1.2 : 99;
  if (fromStream < 0) return -1;
  const shore = Math.min(fromLake, fromStream * 1.6);
  const fromRing = Math.max(0, Math.hypot(x, z) - (ring + 6));
  const t = Math.min(1, Math.min(shore * 0.7, fromRing) / 34);
  const ease = t * t * (3 - 2 * t);
  const hills = 2 + fbm(x, z) * 17;
  const rim = Math.max(0, Math.max(Math.abs(x), Math.abs(z)) - (edge - 30)) / 30;
  // A second, smaller pond up in the hills; the ground slopes down to it.
  const pond = pondCentre(ring);
  const fromPond = Math.hypot(x - pond.x, z - pond.z) + (noise2(x - 300, z, 5) - 0.5) * 3 - 8;
  if (fromPond < 0) return -1;
  const bowl = Math.min(1, fromPond / 14);
  return Math.max(0, Math.floor((ease * hills + rim * rim * 24) * bowl));
}

/**
 * Hillside shrine like the reference's right half: a pink pagoda on a
 * levelled terrace, stairs running down toward the pond, lanterns along them,
 * and a giant cherry tree beside it.
 */
function addShrine(b: Builder, look: SeasonLook, cx: number, cz: number, lake: number, ring: number): void {
  const H = Math.max(4, naturalHeight(cx, cz, lake, ring));
  for (let dx = -6; dx <= 6; dx += 1) {
    for (let dz = -6; dz <= 6; dz += 1) {
      const edge = Math.abs(dx) === 6 || Math.abs(dz) === 6;
      b.pad(cx + dx, cz + dz, H, edge ? "stone" : "planks");
    }
  }
  // Stairs down toward the pond until they meet the ground.
  const length = Math.hypot(cx, cz) || 1;
  const dirX = -cx / length;
  const dirZ = -cz / length;
  const perpX = -dirZ;
  const perpZ = dirX;
  for (let i = 1; i <= 40; i += 1) {
    const h = H - i;
    const sx = cx + dirX * (6.5 + i);
    const sz = cz + dirZ * (6.5 + i);
    if (h < 0 || naturalHeight(snap(sx), snap(sz), lake, ring) >= h) break;
    for (let o = -1.5; o <= 1.5; o += 0.5) {
      b.pad(snap(sx + perpX * o), snap(sz + perpZ * o), h, "planks");
    }
    if (i % 3 === 1) {
      for (const side of [-2.5, 2.5]) {
        const lx = snap(sx + perpX * side);
        const lz = snap(sz + perpZ * side);
        b.pad(lx, lz, h, "darkPlanks");
        b.set("darkPlanks", lx, h + 0.75, lz, { sx: 0.18, sy: 1.5, sz: 0.18 });
        addLantern(b, lx, h + 1.75, lz, i === 1);
      }
    }
  }
  // Pagoda: log posts, pink rails, a stepped pink roof with dark eaves.
  for (const px of [-4, 4]) {
    for (const pz of [-4, 4]) {
      for (let y = 0; y < 5; y += 1) b.set("log", cx + px, H + y + 0.5, cz + pz);
    }
  }
  for (let d = -3; d <= 3; d += 1) {
    for (const [x, z] of [
      [cx + d, cz - 4],
      [cx + d, cz + 4],
      [cx - 4, cz + d],
      [cx + 4, cz + d],
    ] as const) {
      const facingStairs = (x - cx) * dirX + (z - cz) * dirZ > 3 && Math.abs(d) <= 1;
      if (!facingStairs) b.set("planks", x, H + 0.6, z, { sx: 0.9, sy: 0.2, sz: 0.9 });
    }
  }
  const tiers: Array<[number, number, BlockKind]> = [
    [6, 5.5, "darkPlanks"],
    [5, 6.5, "planks"],
    [4, 7.5, "planks"],
    [3, 8.5, "darkPlanks"],
    [2, 9.5, "planks"],
    [1, 10.5, "planks"],
  ];
  for (const [r, y, kind] of tiers) {
    for (let dx = -r; dx <= r; dx += 1) {
      for (let dz = -r; dz <= r; dz += 1) {
        // Hollow under the top tiers: the roof is a shell, not a solid block.
        if (r < 5 && Math.abs(dx) < r && Math.abs(dz) < r) continue;
        b.set(kind, cx + dx, H + y, cz + dz);
        if (look.frozen && (Math.abs(dx) === r || Math.abs(dz) === r)) b.set("snow", cx + dx, H + y + 0.6, cz + dz, { sy: 0.2 });
      }
    }
  }
  b.set("red", cx, H + 11.5, cz, { sx: 0.4, sz: 0.4 });
  for (const [px, pz] of [
    [-6, -6],
    [6, -6],
    [-6, 6],
    [6, 6],
  ] as const) {
    addLantern(b, cx + px, H + 4.6, cz + pz, px < 0 && pz < 0);
  }
  for (let dx = -2; dx <= 2; dx += 1) b.set("red", cx + dx, H + 0.1, cz, { sy: 0.2, sz: 1.6 });
  const treeX = snap(cx + perpX * 10 - dirX * 2);
  const treeZ = snap(cz + perpZ * 10 - dirZ * 2);
  const treeH = naturalHeight(treeX, treeZ, lake, ring);
  if (treeH >= 0) {
    for (let dx = -2; dx <= 2; dx += 1) for (let dz = -2; dz <= 2; dz += 1) b.reserve(treeX + dx, treeZ + dz);
    addCherryTree(b, look, treeX, treeH, treeZ, 1.8);
  }
}

/** A red gate on a hilltop, seen across the valley. */
function addHillGate(b: Builder, gx: number, gz: number, lake: number, ring: number): void {
  const H = Math.max(2, naturalHeight(gx, gz, lake, ring));
  for (let dx = -4; dx <= 4; dx += 1) {
    for (let dz = -2; dz <= 2; dz += 1) b.pad(gx + dx, gz + dz, H, Math.abs(dz) <= 1 ? "stone" : "grass");
  }
  for (const px of [-3, 3]) for (let y = 0; y < 6; y += 1) b.set("red", gx + px, H + y + 0.5, gz, { sx: 0.75, sz: 0.75 });
  for (let x = -4; x <= 4; x += 1) b.set("red", gx + x, H + 4.6, gz, { sy: 0.45, sz: 0.55 });
  for (let x = -5; x <= 5; x += 1) b.set("darkPlanks", gx + x, H + 6.3, gz, { sy: 0.5, sz: 0.9 });
}

function addTerrain(b: Builder, look: SeasonLook, lake: number, ring: number): void {
  const heights = new Map<string, number>();
  const span = worldHalf(ring) + 1;
  for (let x = -span; x <= span; x += 1) {
    for (let z = -span; z <= span; z += 1) {
      const pad = b.pads.get(`${x}|${z}`);
      heights.set(`${x}|${z}`, pad ? pad.h : naturalHeight(x, z, lake, ring));
    }
  }
  const at = (x: number, z: number) => heights.get(`${x}|${z}`) ?? -99;
  for (let x = -span; x <= span; x += 1) {
    for (let z = -span; z <= span; z += 1) {
      const h = at(x, z);
      if (h === -99) continue;
      const pad = b.pads.get(`${x}|${z}`);
      const builtOn = b.isReserved(x, z) && !pad;
      if (!builtOn) b.setHeight(x, z, h < 0 ? -1 : h);
      if (h < 0) {
        if (!builtOn) b.set("lakebed", x, -1.5, z);
        continue;
      }
      // Only emit blocks with an exposed side: from the lowest neighbour up.
      const n = [at(x + 1, z), at(x - 1, z), at(x, z + 1), at(x, z - 1)];
      const low = Math.min(...n);
      const bottom = low === -99 ? h - 4 : Math.min(h, low + 1) - 1;
      const bank = h <= 1 && n.some((v) => v === -1);
      for (let y = Math.min(bottom, h - 1); y < h; y += 1) {
        const top = y === h - 1;
        if (top && builtOn) continue;
        const kind: BlockKind = top
          ? (pad?.kind ?? (bank ? (look.frozen ? "snow" : "sand") : "grass"))
          : y < h - 3
            ? "stone"
            : "dirt";
        b.set(kind, x, y + 0.5, z);
      }
    }
  }
}

function addGroundCover(b: Builder, look: SeasonLook, season: Season, edge: number): void {
  for (let x = -edge; x <= edge; x += 1) {
    for (let z = -edge; z <= edge; z += 1) {
      const h = b.heightAt(x, z);
      if (h === undefined || b.isReserved(x, z)) continue;
      const r = hash2(x * 1.3, z * 1.7);
      if (h < 0) {
        if (!look.frozen && r > 0.9) {
          b.lilies.push({
            x: x + (hash2(z, x) - 0.5) * 0.5,
            y: WATER_Y + 0.02,
            z: z + (hash2(x, z) - 0.5) * 0.5,
            color: season === "autumn" ? "#9aa24a" : undefined,
          });
        }
        continue;
      }
      if (look.petals.length > 0 && r > 0.74) {
        b.petals.push({ x, y: h + 0.02, z, color: pick(look.petals, hash2(z, x), "#ff9fbd") });
      } else if (!look.frozen && r > 0.48 && r < 0.66) {
        b.tufts.push({ x: x + (hash2(z, x) - 0.5) * 0.4, y: h, z: z + (hash2(x, z) - 0.5) * 0.4, color: look.tallGrass });
      }
    }
  }
}

function addGrove(b: Builder, look: SeasonLook, lake: number, edge: number): void {
  const clear = (x: number, z: number, pad: number) => {
    for (let dx = -pad; dx <= pad; dx += 1) {
      for (let dz = -pad; dz <= pad; dz += 1) {
        if (b.isReserved(x + dx, z + dz)) return false;
        const h = b.heightAt(x + dx, z + dz);
        if (h === undefined || h < 0) return false;
      }
    }
    return true;
  };
  // Giants on the shore, framing the pond like the reference.
  for (let i = 0; i < 8; i += 1) {
    const angle = ((i + 0.5) / 8) * Math.PI * 2 + 0.2;
    const r = lake + 9 + hash2(i, 7) * 4;
    const x = snap(Math.cos(angle) * r);
    const z = snap(Math.sin(angle) * r);
    if (!clear(x, z, 2)) continue;
    addCherryTree(b, look, x, b.heightAt(x, z) ?? 0, z, 1.7);
    for (let dx = -3; dx <= 3; dx += 1) for (let dz = -3; dz <= 3; dz += 1) b.reserve(x + dx, z + dz);
  }
  // The rest on a jittered grid: even coverage without an O(n²) spacing test.
  const cell = 8;
  for (let gx = -edge; gx < edge; gx += cell) {
    for (let gz = -edge; gz < edge; gz += cell) {
      const chance = hash2(gx * 0.37, gz * 0.53);
      if (chance < 0.3) continue;
      const x = gx + 1 + Math.floor(hash2(gx, gz + 9) * (cell - 2));
      const z = gz + 1 + Math.floor(hash2(gx + 9, gz) * (cell - 2));
      if (Math.hypot(x, z) < lake + 3 || !clear(x, z, 2)) continue;
      const h = b.heightAt(x, z) ?? 0;
      addCherryTree(b, look, x, h, z, 0.9 + hash2(z, x) * 0.45);
      for (let dx = -2; dx <= 2; dx += 1) for (let dz = -2; dz <= 2; dz += 1) b.reserve(x + dx, z + dz);
    }
  }
}

/**
 * A big two-storey house: stone footing, dark timber frame, white plaster
 * walls with warm glowing windows, a stepped pink hip roof with dark eaves.
 * Axis-aligned (voxels have no diagonals); the door faces the pond.
 */
function addHouse(b: Builder, look: SeasonLook, cx: number, cz: number, lake: number, ring: number): boolean {
  const hx = 6;
  const hz = 5;
  let H = -1;
  for (let dx = -hx - 1; dx <= hx + 1; dx += 1) {
    for (let dz = -hz - 1; dz <= hz + 1; dz += 1) {
      const h = naturalHeight(cx + dx, cz + dz, lake, ring);
      if (h < 0 || b.isReserved(cx + dx, cz + dz)) return false;
      H = Math.max(H, h);
    }
  }
  for (let dx = -hx - 1; dx <= hx + 1; dx += 1) {
    for (let dz = -hz - 1; dz <= hz + 1; dz += 1) {
      const rim = Math.abs(dx) === hx + 1 || Math.abs(dz) === hz + 1;
      b.pad(cx + dx, cz + dz, H, rim ? "grass" : Math.abs(dx) === hx || Math.abs(dz) === hz ? "stone" : "darkPlanks");
    }
  }
  const doorOnX = Math.abs(cx) > Math.abs(cz);
  const doorSign = doorOnX ? -Math.sign(cx) : -Math.sign(cz);
  for (let dx = -hx; dx <= hx; dx += 1) {
    for (let dz = -hz; dz <= hz; dz += 1) {
      const onX = Math.abs(dx) === hx;
      const onZ = Math.abs(dz) === hz;
      if (!onX && !onZ) continue;
      const corner = onX && onZ;
      const along = onX ? dz : dx;
      const door = doorOnX ? onX && Math.sign(dx) === doorSign && Math.abs(dz) <= 1 : onZ && Math.sign(dz) === doorSign && Math.abs(dx) <= 1;
      for (let y = 0; y < 7; y += 1) {
        const frame = corner || along % 3 === 0 || y === 3 || y === 6;
        if (door && y < 3) continue;
        const window = !frame && (y === 1 || y === 4 || y === 5) && Math.abs(along) % 3 !== 0;
        const kind: BlockKind = frame ? "darkPlanks" : window && (y === 4 || !door) ? "lantern" : "snow";
        // Snow's texture is plain white: it doubles as plaster.
        b.set(kind, cx + dx, H + y + 0.5, cz + dz, kind === "lantern" ? { sx: onX ? 0.4 : 1, sz: onZ ? 0.4 : 1 } : {});
      }
    }
  }
  // Roof: hollow stepped hip, eaves one block out.
  for (let k = 0; hz + 1 - k >= 0; k += 1) {
    const rx = hx + 1 - k;
    const rz = hz + 1 - k;
    for (let dx = -rx; dx <= rx; dx += 1) {
      for (let dz = -rz; dz <= rz; dz += 1) {
        if (rz > 0 && Math.abs(dx) < rx && Math.abs(dz) < rz) continue;
        const kind: BlockKind = k === 0 ? "darkPlanks" : rz === 0 ? "red" : "planks";
        b.set(kind, cx + dx, H + 7.5 + k, cz + dz);
        if (look.frozen && k > 0) b.set("snow", cx + dx, H + 8.1 + k, cz + dz, { sy: 0.2 });
      }
    }
  }
  const lx = doorOnX ? cx + doorSign * (hx + 1) : cx;
  const lz = doorOnX ? cz : cz + doorSign * (hz + 1);
  addLantern(b, lx + (doorOnX ? 0 : 2), H + 2.6, lz + (doorOnX ? 2 : 0), false);
  addLantern(b, lx - (doorOnX ? 0 : 2), H + 2.6, lz - (doorOnX ? 2 : 0), false);
  return true;
}

export function buildWorld(layouts: ChamberLayout[], season: Season = "spring"): WorldBuild {
  const b = new Builder();
  const look = SEASON_LOOK[season];
  const winter = look.frozen;
  const lake = lakeRadius(layouts);
  const ring = ringRadius(layouts);
  // Built things first: they reserve their columns, and terrain, trees and
  // ground cover only fill what is left.
  addDeck(b);
  for (const layout of layouts) addPavilion(b, layout, winter);
  for (const layout of layouts) addBridge(b, layout);
  // Landmarks sit between lane directions, so they never block a bridge.
  const between = -Math.PI / 2 + Math.PI / Math.max(1, layouts.length);
  addShrine(b, look, snap(Math.cos(between) * (ring + 24)), snap(Math.sin(between) * (ring + 24)), lake, ring);
  const gateAngle = between + Math.PI * 1.1;
  addHillGate(b, snap(Math.cos(gateAngle) * (ring + 42)), snap(Math.sin(gateAngle) * (ring + 42)), lake, ring);
  // Five houses scattered over the hills, each nudged outward until it finds
  // dry, unclaimed ground.
  let houses = 0;
  for (let i = 0; i < 9 && houses < 5; i += 1) {
    const angle = 0.5 + i * 1.37;
    for (let r = ring + 16; r < ring + 52; r += 5) {
      if (addHouse(b, look, snap(Math.cos(angle) * r), snap(Math.sin(angle) * r), lake, ring)) {
        houses += 1;
        break;
      }
    }
  }
  const edge = worldHalf(ring);
  addTerrain(b, look, lake, ring);
  addGrove(b, look, lake, edge);
  addGroundCover(b, look, season, edge);

  const blocks = new Map<BlockKind, Placed[]>();
  for (const [kind, bucket] of b.blocks) {
    if (kind !== "leaves") {
      blocks.set(kind, [...bucket.values()]);
      continue;
    }
    // Leaves buried inside a canopy can never be seen; dropping them halves
    // the leaf count, and leaves are the most expensive blocks to draw.
    const hidden = (p: Placed) =>
      [
        [1, 0, 0],
        [-1, 0, 0],
        [0, 1, 0],
        [0, -1, 0],
        [0, 0, 1],
        [0, 0, -1],
      ].every(([dx, dy, dz]) => bucket.has(`${p.x + dx!}|${p.y + dy!}|${p.z + dz!}`));
    blocks.set(kind, [...bucket.values()].filter((p) => !hidden(p)));
  }
  return { blocks, tufts: b.tufts, petals: b.petals, lilies: b.lilies, heights: b.heights, lights: b.lights, look };
}

/**
 * One instanced mesh per block kind (plus three sprite meshes), so the whole
 * grove draws in about a dozen calls. Non-uniform sizes are per-instance
 * scale; textures stretch on posts and rails, which reads fine at that size.
 */
export function createWorldMeshes(world: WorldBuild): THREE.Object3D[] {
  const meshes: THREE.Object3D[] = [];
  const matrix = new THREE.Matrix4();
  const quaternion = new THREE.Quaternion();
  const position = new THREE.Vector3();
  const scale = new THREE.Vector3();
  const color = new THREE.Color();
  const box = new THREE.BoxGeometry(1, 1, 1);

  for (const [kind, placed] of world.blocks) {
    if (placed.length === 0) continue;
    // One material per kind, shared by every chunk of that kind.
    const material = blockMaterials(kind, world.look.grass);
    const tinted = placed.some((item) => item.color);
    for (const items of chunked(placed)) {
      const mesh = new THREE.InstancedMesh(box, material, items.length);
      mesh.name = kind;
      mesh.castShadow = kind !== "lantern";
      mesh.receiveShadow = kind !== "lantern";
      items.forEach((item, index) => {
        position.set(item.x, item.y, item.z);
        scale.set(item.sx ?? 1, item.sy ?? 1, item.sz ?? 1);
        matrix.compose(position, quaternion, scale);
        mesh.setMatrixAt(index, matrix);
        if (tinted) mesh.setColorAt(index, color.set(item.color ?? "#ffffff"));
      });
      mesh.instanceMatrix.needsUpdate = true;
      if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
      mesh.computeBoundingSphere();
      meshes.push(mesh);
    }
  }

  const sprite = (
    items: Placed[],
    texture: string,
    geometry: THREE.BufferGeometry,
    shadows: boolean,
    place: (item: Placed, index: number) => void,
  ) => {
    if (items.length === 0) return;
    const material = new THREE.MeshStandardMaterial({
      map: blockTexture(texture),
      alphaTest: 0.5,
      side: THREE.DoubleSide,
      roughness: 0.9,
    });
    for (const chunk of chunked(items)) {
      const mesh = new THREE.InstancedMesh(geometry, material, chunk.length);
      mesh.castShadow = shadows;
      mesh.receiveShadow = true;
      chunk.forEach((item, index) => {
        place(item, index);
        mesh.setMatrixAt(index, matrix);
        mesh.setColorAt(index, color.set(item.color ?? "#ffffff"));
      });
      mesh.instanceMatrix.needsUpdate = true;
      if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
      mesh.computeBoundingSphere();
      meshes.push(mesh);
    }
  };

  // Tall grass: two crossed quads merged into one geometry.
  const quadA = new THREE.PlaneGeometry(1, 1);
  quadA.rotateY(Math.PI / 4);
  quadA.translate(0, 0.5, 0);
  const quadB = new THREE.PlaneGeometry(1, 1);
  quadB.rotateY(-Math.PI / 4);
  quadB.translate(0, 0.5, 0);
  const cross = mergeQuads(quadA, quadB);
  sprite(world.tufts, "tallGrass", cross, false, (item) => {
    const s = 0.8 + hash2(item.x, item.z) * 0.5;
    position.set(item.x, item.y, item.z);
    scale.set(s, s, s);
    matrix.compose(position, quaternion, scale);
  });

  const flat = new THREE.PlaneGeometry(1, 1);
  flat.rotateX(-Math.PI / 2);
  const turn = new THREE.Quaternion();
  sprite(world.petals, "petals", flat, false, (item) => {
    turn.setFromAxisAngle(new THREE.Vector3(0, 1, 0), Math.floor(hash2(item.x, item.z) * 4) * (Math.PI / 2));
    position.set(item.x, item.y, item.z);
    matrix.compose(position, turn, scale.set(1, 1, 1));
  });
  sprite(world.lilies, "lily", flat, false, (item) => {
    turn.setFromAxisAngle(new THREE.Vector3(0, 1, 0), hash2(item.x, item.z) * Math.PI * 2);
    position.set(item.x, item.y, item.z);
    matrix.compose(position, turn, scale.set(0.9, 1, 0.9));
  });
  return meshes;
}

/**
 * Split instances into square map chunks. One instanced mesh per kind would
 * have a bounding sphere covering the whole map, so the GPU drew every block
 * every frame even when you were zoomed in on one pavilion; per-chunk meshes
 * let frustum culling and the camera's far plane skip what is off-screen.
 */
const CHUNK = 40;
function chunked(items: Placed[]): Placed[][] {
  const groups = new Map<string, Placed[]>();
  for (const item of items) {
    const key = `${Math.floor(item.x / CHUNK)}|${Math.floor(item.z / CHUNK)}`;
    const group = groups.get(key);
    if (group) group.push(item);
    else groups.set(key, [item]);
  }
  return [...groups.values()];
}

function mergeQuads(a: THREE.BufferGeometry, b: THREE.BufferGeometry): THREE.BufferGeometry {
  const merged = new THREE.BufferGeometry();
  for (const name of ["position", "normal", "uv"] as const) {
    const first = a.getAttribute(name);
    const second = b.getAttribute(name);
    const array = new Float32Array(first.array.length + second.array.length);
    array.set(first.array as Float32Array, 0);
    array.set(second.array as Float32Array, first.array.length);
    merged.setAttribute(name, new THREE.BufferAttribute(array, first.itemSize));
  }
  const ia = a.getIndex();
  const ib = b.getIndex();
  if (ia && ib) {
    const offset = a.getAttribute("position").count;
    const index = new Uint16Array(ia.count + ib.count);
    index.set(ia.array as Uint16Array, 0);
    for (let i = 0; i < ib.count; i += 1) index[ia.count + i] = (ib.array[i] ?? 0) + offset;
    merged.setIndex(new THREE.BufferAttribute(index, 1));
  }
  return merged;
}

export interface ConflictPair {
  a: string;
  b: string;
}

function patternMatches(pattern: string, path: string): boolean {
  if (pattern === path) return true;
  if (pattern.endsWith("/*")) {
    return path.startsWith(pattern.slice(0, -1));
  }
  if (pattern.endsWith("/")) return path.startsWith(pattern);
  if (pattern.includes("*")) {
    const escaped = pattern
      .replace(/[.+?^${}()|[\]\\]/g, "\\$&")
      .replace(/\*/g, ".*")
      .replace(/\\\*/g, ".*")
      .replace(/\\\\\*/g, ".*");
    try {
      return new RegExp(`^${escaped}$`).test(path);
    } catch {
      return false;
    }
  }
  return false;
}

function claimCovers(claim: ClaimView, path: string): boolean {
  if (claim.resource === path) return true;
  if (claim.resource.endsWith("/*") && path.startsWith(claim.resource.slice(0, -1))) {
    return true;
  }
  return (claim.patterns ?? []).some((pattern) => patternMatches(pattern, path));
}

/** Active claims belonging to different lanes that overlap on a resource. */
export function claimConflicts(claims: ClaimView[]): ConflictPair[] {
  const active = claims.filter((claim) => !claim.status || claim.status === "active");
  const pairs: ConflictPair[] = [];
  for (let i = 0; i < active.length; i += 1) {
    for (let j = i + 1; j < active.length; j += 1) {
      const a = active[i];
      const b = active[j];
      if (!a || !b) continue;
      if (a.lane_id === b.lane_id) continue;
      if (claimCovers(a, b.resource) || claimCovers(b, a.resource)) {
        pairs.push({ a: a.id, b: b.id });
      }
    }
  }
  return pairs;
}
