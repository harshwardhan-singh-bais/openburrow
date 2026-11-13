import * as THREE from "three";

/**
 * Procedural 16x16 block textures, painted once on canvases.
 *
 * Generated rather than shipped as PNGs so the world has no asset pipeline and
 * no third-party art: every pixel here is ours. Tintable surfaces (grass,
 * leaves, petals) are painted in light greys and coloured per instance, which
 * is what lets one texture serve all four seasons.
 */

export type BlockKind =
  | "grass"
  | "dirt"
  | "stone"
  | "sand"
  | "log"
  | "leaves"
  | "planks"
  | "darkPlanks"
  | "red"
  | "lantern"
  | "snow"
  | "lakebed";

const SIZE = 16;

function rng(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state * 1664525 + 1013904223) >>> 0;
    return state / 4294967296;
  };
}

function canvas(): [HTMLCanvasElement, CanvasRenderingContext2D] {
  const element = document.createElement("canvas");
  element.width = SIZE;
  element.height = SIZE;
  const ctx = element.getContext("2d");
  if (!ctx) throw new Error("2D canvas unavailable");
  return [element, ctx];
}

function shadeHex(hex: string, factor: number): string {
  const color = new THREE.Color(hex);
  color.multiplyScalar(factor);
  return `#${color.getHexString()}`;
}

/** Fill with a base colour and per-pixel brightness jitter. */
function noiseFill(ctx: CanvasRenderingContext2D, base: string, spread: number, seed: number): void {
  const random = rng(seed);
  for (let y = 0; y < SIZE; y += 1) {
    for (let x = 0; x < SIZE; x += 1) {
      ctx.fillStyle = shadeHex(base, 1 - spread / 2 + random() * spread);
      ctx.fillRect(x, y, 1, 1);
    }
  }
}

function speckle(ctx: CanvasRenderingContext2D, colors: string[], count: number, seed: number): void {
  const random = rng(seed);
  for (let i = 0; i < count; i += 1) {
    ctx.fillStyle = colors[Math.floor(random() * colors.length)] ?? "#000";
    ctx.fillRect(Math.floor(random() * SIZE), Math.floor(random() * SIZE), 1, 1);
  }
}

function finish(element: HTMLCanvasElement, srgb = true): THREE.CanvasTexture {
  const texture = new THREE.CanvasTexture(element);
  texture.magFilter = THREE.NearestFilter;
  texture.minFilter = THREE.NearestMipmapLinearFilter;
  texture.generateMipmaps = true;
  texture.anisotropy = 8;
  if (srgb) texture.colorSpace = THREE.SRGBColorSpace;
  return texture;
}

const painters: Record<string, () => HTMLCanvasElement> = {
  // Tintable grass top: light grey-green noise, coloured per instance.
  grassTop: () => {
    const [el, ctx] = canvas();
    noiseFill(ctx, "#e6e6e6", 0.28, 11);
    return el;
  },
  dirt: () => {
    const [el, ctx] = canvas();
    noiseFill(ctx, "#8a5a3a", 0.32, 21);
    speckle(ctx, ["#6a4026", "#a77650", "#5c3820"], 50, 22);
    return el;
  },
  stone: () => {
    const [el, ctx] = canvas();
    noiseFill(ctx, "#8f8f94", 0.22, 31);
    speckle(ctx, ["#77777c", "#a3a3a8"], 60, 32);
    return el;
  },
  sand: () => {
    const [el, ctx] = canvas();
    noiseFill(ctx, "#ead9ae", 0.14, 41);
    return el;
  },
  snow: () => {
    const [el, ctx] = canvas();
    noiseFill(ctx, "#fbfdff", 0.06, 51);
    return el;
  },
  lakebed: () => {
    const [el, ctx] = canvas();
    noiseFill(ctx, "#b9a782", 0.2, 61);
    speckle(ctx, ["#9a8a69", "#cfc09c"], 40, 62);
    return el;
  },
  // Cherry log bark: dark plum-brown with vertical grain.
  logSide: () => {
    const [el, ctx] = canvas();
    const random = rng(71);
    for (let x = 0; x < SIZE; x += 1) {
      const column = 0.8 + random() * 0.35;
      for (let y = 0; y < SIZE; y += 1) {
        ctx.fillStyle = shadeHex("#4a2c2e", column * (0.92 + random() * 0.14));
        ctx.fillRect(x, y, 1, 1);
      }
    }
    return el;
  },
  logTop: () => {
    const [el, ctx] = canvas();
    for (let y = 0; y < SIZE; y += 1) {
      for (let x = 0; x < SIZE; x += 1) {
        const ring = Math.floor(Math.hypot(x - 7.5, y - 7.5));
        ctx.fillStyle = ring >= 7 ? "#4a2c2e" : ring % 2 ? "#e9a4b4" : "#d98ea0";
        ctx.fillRect(x, y, 1, 1);
      }
    }
    return el;
  },
  // Leaves: tintable with holes, so canopies read as foliage, not boxes.
  leaves: () => {
    const [el, ctx] = canvas();
    const random = rng(81);
    for (let y = 0; y < SIZE; y += 1) {
      for (let x = 0; x < SIZE; x += 1) {
        if (random() < 0.16) continue;
        ctx.fillStyle = shadeHex("#ffffff", 0.72 + random() * 0.28);
        ctx.fillRect(x, y, 1, 1);
      }
    }
    return el;
  },
  // Cherry planks: pink boards with seams.
  planks: () => {
    const [el, ctx] = canvas();
    noiseFill(ctx, "#f2b9c4", 0.12, 91);
    ctx.fillStyle = "#c98595";
    for (const y of [3, 7, 11, 15]) ctx.fillRect(0, y, SIZE, 1);
    for (const [x, y] of [
      [5, 0],
      [12, 4],
      [3, 8],
      [10, 12],
    ] as const) {
      ctx.fillRect(x, y, 1, 3);
    }
    return el;
  },
  darkPlanks: () => {
    const [el, ctx] = canvas();
    noiseFill(ctx, "#6b4532", 0.14, 101);
    ctx.fillStyle = "#4a2e21";
    for (const y of [3, 7, 11, 15]) ctx.fillRect(0, y, SIZE, 1);
    return el;
  },
  // Torii red lacquer.
  red: () => {
    const [el, ctx] = canvas();
    noiseFill(ctx, "#d7352c", 0.1, 111);
    ctx.fillStyle = "#a9241d";
    ctx.fillRect(0, 15, SIZE, 1);
    return el;
  },
  lantern: () => {
    const [el, ctx] = canvas();
    ctx.fillStyle = "#3a2a22";
    ctx.fillRect(0, 0, SIZE, SIZE);
    const random = rng(121);
    for (let y = 2; y < 14; y += 1) {
      for (let x = 2; x < 14; x += 1) {
        ctx.fillStyle = shadeHex("#ffcf7a", 0.85 + random() * 0.3);
        ctx.fillRect(x, y, 1, 1);
      }
    }
    ctx.fillStyle = "#3a2a22";
    ctx.fillRect(7, 2, 2, 12);
    ctx.fillRect(2, 7, 12, 2);
    return el;
  },
  // Cross-plane sprites.
  tallGrass: () => {
    const [el, ctx] = canvas();
    const random = rng(131);
    for (let blade = 0; blade < 7; blade += 1) {
      const x = 1 + Math.floor(random() * 14);
      const height = 6 + Math.floor(random() * 9);
      for (let y = 0; y < height; y += 1) {
        ctx.fillStyle = shadeHex("#ffffff", 0.7 + random() * 0.3);
        const lean = Math.round((y / height) * (random() - 0.5) * 2);
        ctx.fillRect(x + lean, SIZE - 1 - y, 1, 1);
      }
    }
    return el;
  },
  // Flat cluster of four-petal flowers lying on the grass.
  petals: () => {
    const [el, ctx] = canvas();
    const random = rng(141);
    for (let i = 0; i < 6; i += 1) {
      const cx = 2 + Math.floor(random() * 12);
      const cy = 2 + Math.floor(random() * 12);
      ctx.fillStyle = "#ffffff";
      ctx.fillRect(cx - 1, cy, 3, 1);
      ctx.fillRect(cx, cy - 1, 1, 3);
      ctx.fillStyle = "#ffe08a";
      ctx.fillRect(cx, cy, 1, 1);
    }
    return el;
  },
  lily: () => {
    const [el, ctx] = canvas();
    for (let y = 0; y < SIZE; y += 1) {
      for (let x = 0; x < SIZE; x += 1) {
        const d = Math.hypot(x - 7.5, y - 7.5);
        const notch = x > 7 && Math.abs(y - 7.5) < 1.5;
        if (d > 7 || notch) continue;
        ctx.fillStyle = d > 5 ? "#3d8a3a" : "#4fa64a";
        ctx.fillRect(x, y, 1, 1);
      }
    }
    return el;
  },
};

const cache = new Map<string, THREE.CanvasTexture>();

export function blockTexture(name: keyof typeof painters | string): THREE.CanvasTexture {
  const cached = cache.get(name);
  if (cached) return cached;
  const painter = painters[name];
  if (!painter) throw new Error(`unknown texture ${name}`);
  const texture = finish(painter());
  cache.set(name, texture);
  return texture;
}

/** Grass side with a coloured fringe; one texture per fringe colour (season). */
function grassSideTexture(fringe: string): THREE.CanvasTexture {
  const key = `grassSide:${fringe}`;
  const cached = cache.get(key);
  if (cached) return cached;
  const [el, ctx] = canvas();
  noiseFill(ctx, "#8a5a3a", 0.3, 12);
  speckle(ctx, ["#6e4428", "#a06b45"], 40, 13);
  const random = rng(14);
  for (let x = 0; x < SIZE; x += 1) {
    const depth = 3 + Math.floor(random() * 3);
    for (let y = 0; y < depth; y += 1) {
      ctx.fillStyle = shadeHex(fringe, 0.85 + random() * 0.3);
      ctx.fillRect(x, y, 1, 1);
    }
  }
  const texture = finish(el);
  cache.set(key, texture);
  return texture;
}

/**
 * Materials per block kind, in BoxGeometry face order (+x, -x, +y, -y, +z,
 * -z). Standard (PBR) materials so the sky environment map lights them like
 * the reference render rather than flat Lambert colour. `grass` is the season
 * colour of grass tops and side fringes.
 */
export function blockMaterials(kind: BlockKind, grass = "#8fd15c"): THREE.Material | THREE.Material[] {
  const std = (map: THREE.Texture, extra: THREE.MeshStandardMaterialParameters = {}) =>
    new THREE.MeshStandardMaterial({ map, roughness: 0.92, metalness: 0, ...extra });
  switch (kind) {
    case "grass": {
      const side = std(grassSideTexture(grass));
      const top = std(blockTexture("grassTop"), { color: grass });
      const bottom = std(blockTexture("dirt"));
      return [side, side, top, bottom, side, side];
    }
    case "log": {
      const side = std(blockTexture("logSide"));
      const top = std(blockTexture("logTop"));
      return [side, side, top, top, side, side];
    }
    case "leaves":
      return std(blockTexture("leaves"), { alphaTest: 0.5, side: THREE.DoubleSide, roughness: 0.75 });
    case "lantern":
      return std(blockTexture("lantern"), {
        emissive: new THREE.Color("#ffb347"),
        emissiveMap: blockTexture("lantern"),
        emissiveIntensity: 2.6,
      });
    default:
      return std(blockTexture(kind));
  }
}
