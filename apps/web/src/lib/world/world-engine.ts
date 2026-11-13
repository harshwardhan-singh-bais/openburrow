import * as THREE from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import { Sky } from "three/examples/jsm/objects/Sky.js";
import { EffectComposer } from "three/examples/jsm/postprocessing/EffectComposer.js";
import { RenderPass } from "three/examples/jsm/postprocessing/RenderPass.js";
import { UnrealBloomPass } from "three/examples/jsm/postprocessing/UnrealBloomPass.js";
import { OutputPass } from "three/examples/jsm/postprocessing/OutputPass.js";

import type { ClaimView } from "@/lib/api";
import type { BusEvent, Lane, LaneStatus } from "@/types/openburrow";
import {
  createCharacter,
  createCrate,
  disposeObject,
  type CharacterRig,
  type CrateRig,
} from "@/lib/world/actors";
import {
  buildWorld,
  chamberLayout,
  islandRadius,
  claimConflicts,
  createWorldMeshes,
  WATER_Y,
  lakeRadius,
  SEASON_LOOK,
  SEASONS,
  type Season,
  PALETTE,
  type ChamberLayout,
} from "@/lib/world/voxel";
import { WorldOverlay } from "@/lib/world/world-overlay";
import { Wildlife } from "@/lib/world/wildlife";

export interface WorldSnapshot {
  session: { id: string; name: string } | null;
  lanes: Lane[];
  events: BusEvent[];
  claims: ClaimView[];
  demo?: boolean;
}

export interface WorldCallbacks {
  /** Eyes/follow camera switched to this lane ("" when not riding along). */
  onFollowLane?: (laneId: string) => void;
  /** Walk mode: the lane whose character you are standing next to, or null. */
  onNearLane?: (laneId: string | null) => void;
  /** Season or time-of-day changed (including automatic cycling). */
  onEnvironmentChange?: (environment: {
    season: Season;
    seasonMode: SeasonMode;
    timeMode: TimeOfDay;
    dayT: number;
  }) => void;
  onSelectLane: (laneId: string) => void;
  onSelectClaim: (claim: { claimId: string; resource: string; laneId: string | null }) => void;
  onHover: (info: string | null) => void;
  onAskLane?: (fromLaneId: string, toLaneId: string) => void;
  onSelectTunnel?: (laneId: string) => void;
  onSelectIntruder?: () => void;
}

interface WalkState {
  points: THREE.Vector3[];
  index: number;
  from: THREE.Vector3;
  legStartedAt: number;
  legDurationMs: number;
  finalPoint: THREE.Vector3;
}

interface ActorState {
  rig: CharacterRig;
  layout: ChamberLayout;
  home: THREE.Vector3;
  status: LaneStatus;
  labelName: string;
  walk: WalkState | null;
  returnAt: number | null;
  lastEventAt: number;
}

interface CrateState {
  rig: CrateRig;
  claim: ClaimView;
  laneId: string;
}

const STATUS_AURA: Record<string, string> = {
  working: "#5fa8ff",
  idle: "#8b95a8",
  starting: "#8b95a8",
  watching: "#6bd6c4",
  negotiating: "#c59bff",
  waiting_input: "#ffbf74",
  waiting_auth: "#ffbf74",
  blocked: "#ff7a66",
  crashed: "#ff6b5e",
  stopped: "#6c7484",
};

const BUBBLE_TYPES: Record<string, "message" | "negotiation" | "warn" | "governance" | "handoff" | "approval"> = {
  "bus.message": "message",
  "negotiation.move": "negotiation",
  "negotiation.escalated": "warn",
  "negotiation.accepted": "negotiation",
  "handoff.created": "handoff",
  "approval.awaiting": "approval",
  "approval.escalated": "approval",
  "approval.resolved": "approval",
  "task.auth_required": "approval",
  "task.input_required": "approval",
  "governance.flag": "governance",
  "delegation.rejected": "governance",
  "conflict.predicted": "warn",
  "recovery.dead_lettered": "warn",
  "recovery.orphan_requeued": "warn",
};

const WALK_TYPES = new Set([
  "bus.message",
  "negotiation.move",
  "negotiation.accepted",
  "handoff.created",
]);

const SEED_TYPES = new Set([...Object.keys(BUBBLE_TYPES), "brain.lesson_promoted"]);

function laneOfObject(object: THREE.Object3D | null): string | null {
  let current: THREE.Object3D | null = object;
  while (current) {
    const laneId = current.userData.laneId;
    if (typeof laneId === "string" && laneId) return laneId;
    current = current.parent;
  }
  return null;
}

function claimOfObject(
  object: THREE.Object3D | null,
): { claimId: string; resource: string; laneId: string | null } | null {
  let current: THREE.Object3D | null = object;
  while (current) {
    if (typeof current.userData.claimId === "string") {
      return {
        claimId: current.userData.claimId,
        resource: String(current.userData.resource ?? ""),
        laneId: laneOfObject(current),
      };
    }
    current = current.parent;
  }
  return null;
}

/**
 * The Three.js voxel scene.
 *
 * Rendering is imperative and lives outside React: lane polls arrive a few
 * times a second, while the camera and character animation run at frame rate.
 * Mixing those clocks inside React state would re-render the tree every event
 * and every frame. `sync(snapshot)` diffs lane/claim identities and replays new
 * bus events; the render loop only reads its own state and the DOM overlay.
 */
/** Map-style camera presets: free 3D orbit, a flat top-down map, and a side view. */
/**
 * "walk" is the open-world mode: you steer your own character with WASD.
 * "eyes" puts the camera in the selected agent's head (first person);
 * "follow" trails it from behind (third person). Both ride along as the
 * agent walks in response to bus events.
 */
export type CameraMode = "3d" | "top" | "side" | "walk" | "eyes" | "follow";

interface CameraTween {
  fromPos: THREE.Vector3;
  toPos: THREE.Vector3;
  fromTarget: THREE.Vector3;
  toTarget: THREE.Vector3;
  fromFov: number;
  toFov: number;
  start: number;
  ms: number;
}

/** Weather particles: petals, leaves or snow depending on the season. */
const PETAL_COUNT = 420;

/** Time of day; "auto" runs a full day in DAY_LENGTH_S seconds. */
export type TimeOfDay = "auto" | "day" | "sunset" | "night";
export type SeasonMode = Season | "auto";
const DAY_LENGTH_S = 240;
const SEASON_LENGTH_S = 120;

/** Sky, sun and ambient keyframes over a day, t in [0, 1) with 0.25 = noon. */
const DAY_KEYS: Array<{ t: number; sky: string; sun: string; sunI: number; hemi: string; hemiI: number; night: number }> = [
  { t: 0.0, sky: "#1d1f4d", sun: "#b4c4ff", sunI: 0.75, hemi: "#8a8fe0", hemiI: 0.8, night: 1 },
  { t: 0.08, sky: "#ffb3c7", sun: "#ffb48a", sunI: 1.3, hemi: "#ffd0dc", hemiI: 1.0, night: 0.2 },
  { t: 0.25, sky: "#cfeaff", sun: "#fff3e0", sunI: 2.4, hemi: "#ffffff", hemiI: 1.5, night: 0 },
  { t: 0.42, sky: "#ffc9a8", sun: "#ffbf8a", sunI: 1.6, hemi: "#ffe0cc", hemiI: 1.15, night: 0.1 },
  { t: 0.52, sky: "#5c3a78", sun: "#ff8fb8", sunI: 0.7, hemi: "#a98bd6", hemiI: 0.8, night: 0.65 },
  { t: 0.62, sky: "#1d1f4d", sun: "#b4c4ff", sunI: 0.75, hemi: "#8a8fe0", hemiI: 0.8, night: 1 },
  { t: 1.0, sky: "#1d1f4d", sun: "#b4c4ff", sunI: 0.75, hemi: "#8a8fe0", hemiI: 0.8, night: 1 },
];
const FIXED_TIME: Record<Exclude<TimeOfDay, "auto">, number> = { day: 0.25, sunset: 0.47, night: 0.8 };

function prefersReducedMotion(): boolean {
  return (
    document.documentElement.dataset.reducedMotion === "true" ||
    window.matchMedia("(prefers-reduced-motion: reduce)").matches
  );
}

/** Tileable ripple normal map from summed sine waves, painted once. */
function rippleNormalMap(): THREE.Texture {
  const size = 128;
  const data = new Uint8Array(size * size * 4);
  const height = (x: number, y: number) => {
    const u = (x / size) * Math.PI * 2;
    const v = (y / size) * Math.PI * 2;
    return Math.sin(u * 3 + v * 2) * 0.5 + Math.sin(u * 5 - v * 4) * 0.3 + Math.sin(u * 2 + v * 7) * 0.2;
  };
  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      const dx = height(x + 1, y) - height(x - 1, y);
      const dy = height(x, y + 1) - height(x, y - 1);
      const n = new THREE.Vector3(-dx, -dy, 1).normalize();
      const i = (y * size + x) * 4;
      data[i] = (n.x * 0.5 + 0.5) * 255;
      data[i + 1] = (n.y * 0.5 + 0.5) * 255;
      data[i + 2] = (n.z * 0.5 + 0.5) * 255;
      data[i + 3] = 255;
    }
  }
  const texture = new THREE.DataTexture(data, size, size, THREE.RGBAFormat);
  texture.wrapS = THREE.RepeatWrapping;
  texture.wrapT = THREE.RepeatWrapping;
  texture.repeat.set(40, 40);
  texture.needsUpdate = true;
  return texture;
}

export class WorldEngine {
  private readonly container: HTMLElement;
  private readonly callbacks: WorldCallbacks;
  private readonly renderer: THREE.WebGLRenderer;
  private readonly scene: THREE.Scene;
  private readonly camera: THREE.PerspectiveCamera;
  private readonly controls: OrbitControls;
  private readonly overlay: WorldOverlay;
  private readonly raycaster = new THREE.Raycaster();
  private readonly pointer = new THREE.Vector2();
  private readonly terrainGroup = new THREE.Group();
  private readonly actorGroup = new THREE.Group();
  private readonly crateGroup = new THREE.Group();
  private readonly tunnelGroup = new THREE.Group();
  private readonly intruderGroup = new THREE.Group();
  private readonly beaconGroup = new THREE.Group();
  private readonly groundMaterial: THREE.MeshLambertMaterial;
  private readonly beaconBeam: THREE.MeshBasicMaterial;
  private readonly cloudGroup = new THREE.Group();
  private cameraMode: CameraMode = "3d";
  private cameraTween: CameraTween | null = null;
  private petals: THREE.InstancedMesh | null = null;
  private petalState: Float32Array = new Float32Array(0);
  private petalRadius = 20;
  /**
   * Simulation clock in ms. It advances only while frames render, by at most
   * 50 ms a frame, so a hidden tab or a page you navigated away from freezes
   * the world instead of letting walks "complete" off-screen and teleport
   * characters across the map when you come back.
   */
  private simTime = 0;
  private paused = false;
  private readonly visibilityObserver: IntersectionObserver;
  private onScreen = true;
  private seasonMode: SeasonMode = "spring";
  private season: Season = "spring";
  private timeMode: TimeOfDay = "auto";
  private dayT = 0.25;
  private lanes: Lane[] = [];
  private readonly water: THREE.Mesh;
  private readonly waterMaterial: THREE.MeshStandardMaterial;
  private readonly waterNormal: THREE.Texture;
  private readonly sky: Sky;
  private readonly skyScene: THREE.Scene;
  private readonly pmrem: THREE.PMREMGenerator;
  private envTarget: THREE.WebGLRenderTarget | null = null;
  private envDayT = -1;
  private composer: EffectComposer | null = null;
  private heights = new Map<string, number>();
  private player: CharacterRig | null = null;
  private readonly playerVelocity = new THREE.Vector3();
  private readonly keys = new Set<string>();
  private nearLaneId: string | null = null;
  private readonly sunOffset = new THREE.Vector3(30, 70, 20);
  private readonly wildlife = new Wildlife();
  private night = 0;
  private lanternMaterial: THREE.MeshStandardMaterial | null = null;
  private bloom: UnrealBloomPass | null = null;
  // Adaptive resolution: drop pixel ratio when frames run slow, raise it back
  // when there is headroom. Measured on wall time, smoothed.
  private frameMs = 16;
  private pixelScale = 1;
  private slowFrames = 0;
  private fastFrames = 0;
  private frameIndex = 0;
  private readonly lastShadowFocus = new THREE.Vector3(1e9, 0, 0);
  private followLaneId = "";
  private followPrev: THREE.Vector3 | null = null;
  private demoReplay: BusEvent[] = [];
  private demoReplayIndex = 0;
  private demoReplayAt = 0;
  private readonly stars: THREE.Points;
  private readonly lanternLights: THREE.PointLight[] = [];
  private readonly hemiLight: THREE.HemisphereLight;
  private readonly keyLight: THREE.DirectionalLight;
  private readonly fillLight: THREE.DirectionalLight;
  private readonly dragLine: HTMLDivElement;
  private dragState: {
    laneId: string;
    startX: number;
    startY: number;
    active: boolean;
    targetLaneId: string | null;
  } | null = null;
  private intruderUntil = 0;
  private readonly beaconLight: THREE.PointLight;
  private readonly beaconMaterial: THREE.MeshBasicMaterial;
  private readonly resizeObserver: ResizeObserver;

  private readonly actors = new Map<string, ActorState>();
  private readonly crates = new Map<string, CrateState>();
  private readonly layouts = new Map<string, ChamberLayout>();

  private width = 640;
  private height = 420;
  private laneSignature = "";
  private claimSignature = "";
  private conflictSignature = "";
  private lastSeq: number | null = null;
  private selectedLaneId = "";
  private hoveredInfo: string | null = null;
  private pointerDown: { x: number; y: number } | null = null;
  private raf = 0;
  private disposed = false;
  private firstBuild = true;
  private initialWalkDone = false;
  private eventPulse = 0;
  private lastFrame = 0;
  private conflictIds = new Set<string>();

  constructor(container: HTMLElement, callbacks: WorldCallbacks) {
    this.container = container;
    this.callbacks = callbacks;

    this.renderer = new THREE.WebGLRenderer({
      antialias: true,
      alpha: false,
      powerPreference: "high-performance",
    });
    this.renderer.setClearColor(new THREE.Color(PALETTE.sky), 1);
    // Neutral tone mapping keeps the grass green and the sky blue; ACES
    // desaturated the palette toward the muddy look this world is moving away
    // from.
    // ACES: filmic roll-off for the sun and lanterns while keeping the pinks
    // saturated. AgX washed the blossoms grey; Neutral looked like a flat diorama.
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.15;
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    // Redrawing ~100k shadow casters every frame was the main cause of lag.
    // The shadow map is redrawn only when the focus or sun moves, and a few
    // times a second for the moving agents (see loop).
    this.renderer.shadowMap.autoUpdate = false;
    this.renderer.domElement.className = "world-canvas";
    this.renderer.domElement.setAttribute("role", "img");
    this.renderer.domElement.setAttribute(
      "aria-label",
      "Sakura lake map of the session: one teahouse island per lane, crates for claimed files, and speech bubbles for A2A messages",
    );
    container.appendChild(this.renderer.domElement);

    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color(PALETTE.sky);
    // Linear fog that only starts past the island, so the far clouds soften
    // into the sky without washing out the diorama itself.
    this.scene.fog = new THREE.Fog(new THREE.Color(PALETTE.sky).getHex(), 70, 160);

    this.camera = new THREE.PerspectiveCamera(43, this.width / this.height, 0.1, 900);

    // Physically based sky (Preetham scattering): the pastel gradient and the
    // sun glow come from the sun angle, not from a painted colour.
    this.sky = new Sky();
    this.sky.scale.setScalar(800);
    const skyUniforms = this.sky.material.uniforms;
    skyUniforms.turbidity!.value = 6;
    skyUniforms.rayleigh!.value = 2.4;
    skyUniforms.mieCoefficient!.value = 0.006;
    skyUniforms.mieDirectionalG!.value = 0.86;
    this.scene.add(this.sky);
    this.pmrem = new THREE.PMREMGenerator(this.renderer);
    this.skyScene = new THREE.Scene();
    this.camera.position.set(0, 23, 25);

    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    this.controls.target.set(0, 1.3, 0);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.08;
    this.controls.rotateSpeed = 0.68;
    this.controls.zoomSpeed = 0.85;
    this.controls.panSpeed = 0.7;
    this.controls.minDistance = 9;
    this.controls.maxDistance = 96;
    this.controls.maxPolarAngle = Math.PI / 2 - 0.04;
    this.controls.minPolarAngle = 0.22;
    this.controls.update();

    this.hemiLight = new THREE.HemisphereLight(0xcfeaff, 0x6b8f3a, 1.5);
    this.scene.add(this.hemiLight);
    // The sun. One shadow-casting light; the shadow box is sized to the
    // island in rebuildWorld so the map resolution is not spent on sky.
    this.keyLight = new THREE.DirectionalLight(0xfff3d6, 2.4);
    this.keyLight.position.set(22, 40, 16);
    this.keyLight.castShadow = true;
    this.keyLight.shadow.mapSize.set(2048, 2048);
    this.keyLight.shadow.radius = 3;
    this.keyLight.shadow.bias = -0.0008;
    this.keyLight.shadow.normalBias = 0.02;
    this.scene.add(this.keyLight, this.keyLight.target);
    this.fillLight = new THREE.DirectionalLight(0xb7d4ff, 0.55);
    this.fillLight.position.set(-20, 15, -14);
    this.scene.add(this.fillLight);

    this.beaconMaterial = new THREE.MeshBasicMaterial({
      color: PALETTE.beacon,
      toneMapped: false,
    });
    // Floating gem above the plaza beacon block, plus a thin light beam to
    // the sky. The beam is the "something happened" signal: it pulses on
    // every event and turns red on governance alerts.
    const beacon = new THREE.Mesh(new THREE.BoxGeometry(0.6, 0.6, 0.6), this.beaconMaterial);
    beacon.position.y = 3.1;
    beacon.rotation.set(Math.PI / 4, 0, Math.PI / 4);
    this.beaconGroup.add(beacon);
    const beamMaterial = new THREE.MeshBasicMaterial({
      color: PALETTE.beacon,
      transparent: true,
      opacity: 0.28,
      depthWrite: false,
      toneMapped: false,
    });
    const beam = new THREE.Mesh(new THREE.BoxGeometry(0.34, 40, 0.34), beamMaterial);
    beam.position.y = 22;
    this.beaconGroup.add(beam);
    this.beaconBeam = beamMaterial;
    this.scene.add(this.beaconGroup);

    this.beaconLight = new THREE.PointLight(0xff8fb8, 10, 14, 2);
    this.beaconLight.position.set(0, 3, 0);
    this.scene.add(this.beaconLight);

    // Shared by the drifting sky clouds.
    this.groundMaterial = new THREE.MeshLambertMaterial({ color: "#ffffff" });
    this.scene.add(this.cloudGroup);

    // The lake surface: one big disc rather than water voxels, so the whole
    // lake shimmers with a single material and costs one draw call.
    // Glossy PBR water that reflects the sky environment map, with a scrolling
    // procedural normal map for ripples.
    this.waterNormal = rippleNormalMap();
    this.waterMaterial = new THREE.MeshStandardMaterial({
      color: SEASON_LOOK.spring.water,
      roughness: 0.06,
      metalness: 0.15,
      normalMap: this.waterNormal,
      normalScale: new THREE.Vector2(0.35, 0.35),
      transparent: true,
      opacity: 0.86,
    });
    this.water = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), this.waterMaterial);
    this.water.rotation.x = -Math.PI / 2;
    this.water.position.y = WATER_Y;
    this.water.receiveShadow = true;
    this.scene.add(this.water);

    const starGeometry = new THREE.BufferGeometry();
    const starPositions = new Float32Array(900 * 3);
    for (let i = 0; i < 900; i += 1) {
      const theta = Math.random() * Math.PI * 2;
      const phi = Math.random() * Math.PI * 0.45;
      starPositions[i * 3] = Math.cos(theta) * Math.sin(phi) * 220;
      starPositions[i * 3 + 1] = Math.cos(phi) * 220;
      starPositions[i * 3 + 2] = Math.sin(theta) * Math.sin(phi) * 220;
    }
    starGeometry.setAttribute("position", new THREE.BufferAttribute(starPositions, 3));
    this.stars = new THREE.Points(
      starGeometry,
      new THREE.PointsMaterial({ color: "#ffffff", size: 2.2, sizeAttenuation: false, transparent: true, opacity: 0, fog: false }),
    );
    this.scene.add(this.stars, this.wildlife.group);

    this.scene.add(
      this.terrainGroup,
      this.tunnelGroup,
      this.crateGroup,
      this.actorGroup,
      this.intruderGroup,
    );
    this.buildIntruder();
    this.overlay = new WorldOverlay(container);
    this.dragLine = document.createElement("div");
    this.dragLine.className = "world-drag-line";
    this.dragLine.style.display = "none";
    container.appendChild(this.dragLine);

    const dom = this.renderer.domElement;
    dom.addEventListener("pointerdown", this.onPointerDown);
    dom.addEventListener("pointerup", this.onPointerUp);
    dom.addEventListener("pointermove", this.onPointerMove);
    dom.addEventListener("pointerleave", this.onPointerLeave);

    this.resizeObserver = new ResizeObserver(() => this.resize());
    this.resizeObserver.observe(container);
    this.resize();
    this.lastFrame = performance.now();
    // Off-screen (scrolled away) means paused, same as a hidden tab.
    this.visibilityObserver = new IntersectionObserver((entries) => {
      this.onScreen = entries.some((entry) => entry.isIntersecting);
    });
    this.visibilityObserver.observe(container);
    this.loop();
  }

  /**
   * Legacy skin preference: "space" pins night, "village" pins sunset, and
   * the default leaves the day cycle running. Kept so stored preferences and
   * the Day/Night page theme still steer the world.
   */
  setSkin(skin: "burrow" | "space" | "village"): void {
    this.setTimeOfDay(skin === "space" ? "night" : skin === "village" ? "sunset" : "auto");
    this.container.dataset.worldSkin = skin;
  }

  setTimeOfDay(mode: TimeOfDay): void {
    this.timeMode = mode;
    if (mode !== "auto") this.dayT = FIXED_TIME[mode];
    this.applyDaylight();
  }

  setSeason(mode: SeasonMode): void {
    this.seasonMode = mode;
    if (mode !== "auto") this.changeSeason(mode);
  }

  getEnvironment(): { season: Season; seasonMode: SeasonMode; timeMode: TimeOfDay; dayT: number } {
    return { season: this.season, seasonMode: this.seasonMode, timeMode: this.timeMode, dayT: this.dayT };
  }

  private changeSeason(season: Season): void {
    if (season === this.season) return;
    this.season = season;
    this.waterMaterial.color.set(SEASON_LOOK[season].water);
    // Only the terrain is rebuilt: actors, crates and their walks stay put.
    if (this.lanes.length > 0) this.rebuildTerrain();
    this.buildPetals();
    this.callbacks.onEnvironmentChange?.(this.getEnvironment());
  }

  /** Interpolate the day keyframes and push them into sky, lights and lanterns. */
  private applyDaylight(): void {
    const t = ((this.dayT % 1) + 1) % 1;
    let i = 0;
    while (i < DAY_KEYS.length - 2 && (DAY_KEYS[i + 1]?.t ?? 1) <= t) i += 1;
    const a = DAY_KEYS[i] ?? DAY_KEYS[0]!;
    const b = DAY_KEYS[i + 1] ?? a;
    const k = b.t === a.t ? 0 : (t - a.t) / (b.t - a.t);
    const mix = (x: string, y: string) => new THREE.Color(x).lerp(new THREE.Color(y), k);
    const sky = mix(a.sky, b.sky);
    this.scene.background = null;
    this.renderer.setClearColor(sky, 1);
    if (this.scene.fog instanceof THREE.Fog) this.scene.fog.color.copy(sky);
    this.keyLight.color.copy(mix(a.sun, b.sun));
    this.keyLight.intensity = THREE.MathUtils.lerp(a.sunI, b.sunI, k);
    this.hemiLight.color.copy(mix(a.hemi, b.hemi));
    this.hemiLight.groundColor.set(this.season === "winter" ? "#c9d8e6" : "#7a9a5a");
    this.hemiLight.intensity = THREE.MathUtils.lerp(a.hemiI, b.hemiI, k);
    const night = THREE.MathUtils.lerp(a.night, b.night, k);
    // The sun swings across the sky so shadows move through the day.
    const angle = t * Math.PI * 2;
    // Sun elevation follows the day; it stays low for long golden hours.
    const elevation = Math.sin(t * Math.PI * 2) * 0.5 + 0.02;
    const sunDir = new THREE.Vector3().setFromSphericalCoords(
      1,
      Math.PI / 2 - Math.max(-0.3, elevation) * 0.9,
      angle * 0.5 + Math.PI * 0.15,
    );
    this.sky.material.uniforms.sunPosition!.value.copy(sunDir);
    const lightDir = sunDir.clone();
    if (lightDir.y < 0.12) lightDir.y = 0.12; // keep shadows on the map at dusk
    this.sunOffset.copy(lightDir.normalize().multiplyScalar(90));
    this.refreshEnvironment();
    (this.stars.material as THREE.PointsMaterial).opacity = night;
    this.groundMaterial.color.set(night > 0.5 ? "#3a4470" : "#ffffff");
    for (const lamp of this.lanternLights) lamp.intensity = 1 + night * 14;
    this.waterMaterial.roughness = this.season === "winter" ? 0.35 : 0.06;
    this.waterMaterial.opacity = this.season === "winter" ? 1 : 0.86;
    this.sky.material.uniforms.rayleigh!.value = 2.4 + night * 1.5;
    this.night = night;
    // Night shine: lanterns, house windows and string lights glow hard and
    // bloom; the bloom threshold drops so they halo against the dark.
    if (this.lanternMaterial) this.lanternMaterial.emissiveIntensity = 1.4 + night * 5.5;
    if (this.bloom) {
      this.bloom.strength = 0.35 + night * 0.85;
      this.bloom.threshold = 2.2 - night * 1.5;
    }
  }

  /**
   * Re-bake the sky into an environment map so PBR blocks and the water pick
   * up its light. Costly, so only when the sun has moved noticeably.
   */
  private refreshEnvironment(): void {
    // A PMREM bake is a visible hitch; once per ~5% of the day is plenty.
    if (Math.abs(this.dayT - this.envDayT) < 0.05 && this.envTarget) return;
    this.envDayT = this.dayT;
    this.sky.position.set(0, 0, 0);
    this.skyScene.add(this.sky);
    const next = this.pmrem.fromScene(this.skyScene, 0, 1, 1000);
    this.scene.add(this.sky);
    this.envTarget?.dispose();
    this.envTarget = next;
    this.scene.environment = next.texture;
    // Preetham sky is HDR (the sun disc is in the thousands); a small factor
    // gives reflections and soft fill without bleaching every block white.
    this.scene.environmentIntensity = 0.12;
  }

  /** Height of the walkable surface under (x, z); null for water or void. */
  private groundAt(x: number, z: number): number | null {
    const h = this.heights.get(`${Math.round(x)}|${Math.round(z)}`);
    return h === undefined || h < 0 ? null : h;
  }

  /** Walk mode: spawn your character on the deck in front of the torii. */
  private enterWalk(): void {
    if (!this.player) {
      const rig = createCharacter("claude-code");
      rig.group.scale.setScalar(1.6);
      rig.group.position.set(0, 0, 9);
      if (this.groundAt(0, 9) === null) rig.group.position.set(0, 0, 2);
      rig.group.traverse((object) => {
        object.userData.lanePick = false;
      });
      (rig.statusAura.material as THREE.MeshBasicMaterial).color.set("#ff6fa3");
      this.player = rig;
      this.scene.add(rig.group);
    }
    window.addEventListener("keydown", this.onKeyDown);
    window.addEventListener("keyup", this.onKeyUp);
  }

  private exitWalk(): void {
    window.removeEventListener("keydown", this.onKeyDown);
    window.removeEventListener("keyup", this.onKeyUp);
    this.keys.clear();
    if (this.player) {
      disposeObject(this.player.group);
      this.scene.remove(this.player.group);
      this.player = null;
    }
    if (this.nearLaneId) {
      this.nearLaneId = null;
      this.callbacks.onNearLane?.(null);
    }
  }

  private onKeyDown = (event: KeyboardEvent): void => {
    const target = event.target as HTMLElement | null;
    if (target && (target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName))) return;
    if (!this.onScreen) return;
    const key = event.key.toLowerCase();
    if (["w", "a", "s", "d", "arrowup", "arrowdown", "arrowleft", "arrowright", " ", "shift", "e"].includes(key)) {
      event.preventDefault();
    }
    if (key === "e" && this.nearLaneId) this.callbacks.onSelectLane(this.nearLaneId);
    this.keys.add(key);
  };

  private onKeyUp = (event: KeyboardEvent): void => {
    this.keys.delete(event.key.toLowerCase());
  };

  /**
   * Third-person movement relative to the camera, with gravity, one-block
   * step-ups and water as a wall. The orbit target rides along with the
   * character, so the mouse still orbits and zooms around you.
   * shortcut: collides with terrain height only, not trees or rails; add
   * per-block collision if people get stuck in trunks.
   */
  private stepPlayer(delta: number): void {
    const rig = this.player;
    if (!rig || this.cameraMode !== "walk") return;
    const k = this.keys;
    const forward = (k.has("w") || k.has("arrowup") ? 1 : 0) - (k.has("s") || k.has("arrowdown") ? 1 : 0);
    const strafe = (k.has("d") || k.has("arrowright") ? 1 : 0) - (k.has("a") || k.has("arrowleft") ? 1 : 0);
    const group = rig.group;
    const before = group.position.clone();
    const ground = this.groundAt(group.position.x, group.position.z) ?? 0;
    const onGround = group.position.y <= ground + 0.001;
    if (forward || strafe) {
      const look = new THREE.Vector3();
      this.camera.getWorldDirection(look);
      look.y = 0;
      look.normalize();
      const right = new THREE.Vector3(-look.z, 0, look.x);
      const move = look.multiplyScalar(forward).add(right.multiplyScalar(strafe)).normalize();
      const speed = k.has("shift") ? 9 : 5;
      const nx = group.position.x + move.x * speed * delta;
      const nz = group.position.z + move.z * speed * delta;
      const nextGround = this.groundAt(nx, nz);
      if (nextGround !== null && nextGround - group.position.y <= 1.05) {
        group.position.x = nx;
        group.position.z = nz;
      }
      group.rotation.y = this.rotateTowards(group.rotation.y, Math.atan2(move.x, move.z), delta * 12);
      const step = Math.sin(this.simTime / 1000 * (k.has("shift") ? 16 : 11));
      rig.legL.rotation.x = step * 0.7;
      rig.legR.rotation.x = -step * 0.7;
      rig.armL.rotation.x = -step * 0.6;
      rig.armR.rotation.x = step * 0.6;
    } else {
      rig.legL.rotation.x = rig.legR.rotation.x = rig.armL.rotation.x = rig.armR.rotation.x = 0;
    }
    if (k.has(" ") && onGround) this.playerVelocity.y = 8.5;
    this.playerVelocity.y -= 24 * delta;
    group.position.y += this.playerVelocity.y * delta;
    const floor = this.groundAt(group.position.x, group.position.z) ?? 0;
    if (group.position.y < floor) {
      // Auto step-up onto a block one high, like stairs.
      group.position.y = floor;
      this.playerVelocity.y = 0;
    }
    const moved = group.position.clone().sub(before);
    this.controls.target.add(moved);
    this.camera.position.add(moved);

    let near: string | null = null;
    let best = 4.5;
    for (const [id, actor] of this.actors) {
      const d = actor.rig.group.position.distanceTo(group.position);
      if (d < best) {
        best = d;
        near = id;
      }
    }
    if (near !== this.nearLaneId) {
      this.nearLaneId = near;
      this.callbacks.onNearLane?.(near);
    }
  }

  /** Flat pixel clouds: a few slabs at two heights, drifting in the frame loop. */
  private buildClouds(radius: number): void {
    disposeObject(this.cloudGroup);
    this.cloudGroup.clear();
    const geometry = new THREE.BoxGeometry(1, 1, 1);
    const count = 22;
    for (let index = 0; index < count; index += 1) {
      const seed = Math.sin(index * 91.7) * 1000;
      const r = (seed - Math.floor(seed));
      const angle = (index / count) * Math.PI * 2 + r;
      // Big flat voxel clouds high over the whole map.
      const distance = (0.2 + ((index * 0.37) % 1) * 0.9) * radius;
      const cloud = new THREE.Group();
      const w = 16 + Math.floor(r * 18);
      const d = 8 + Math.floor(r * 10);
      const main = new THREE.Mesh(geometry, this.groundMaterial);
      main.scale.set(w, 1.2, d);
      const top = new THREE.Mesh(geometry, this.groundMaterial);
      top.scale.set(w * 0.55, 1.2, d * 0.6);
      top.position.set(-w * 0.1, 0.9, 0);
      cloud.add(main, top);
      cloud.position.set(Math.cos(angle) * distance, 55 + r * 20, Math.sin(angle) * distance);
      cloud.userData.drift = 0.4 + r * 0.6;
      this.cloudGroup.add(cloud);
    }
  }

  /** Raycast a client point to a lane actor; used by plan-step drag-and-drop. */
  laneAtClientPoint(clientX: number, clientY: number): string | null {
    const rect = this.renderer.domElement.getBoundingClientRect();
    this.pointer.x = ((clientX - rect.left) / rect.width) * 2 - 1;
    this.pointer.y = -((clientY - rect.top) / rect.height) * 2 + 1;
    this.raycaster.setFromCamera(this.pointer, this.camera);
    const hits = this.raycaster.intersectObjects(this.actorGroup.children, true);
    const hit = hits.find((candidate) => laneOfObject(candidate.object) !== null);
    return hit ? laneOfObject(hit.object) : null;
  }

  private buildIntruder(): void {
    const body = new THREE.Mesh(
      new THREE.BoxGeometry(0.55, 0.75, 0.4),
      new THREE.MeshStandardMaterial({ color: "#4b1d1d", roughness: 0.8 }),
    );
    body.position.y = 0.42;
    const head = new THREE.Mesh(
      new THREE.BoxGeometry(0.42, 0.38, 0.4),
      new THREE.MeshStandardMaterial({ color: "#6b2020", roughness: 0.7 }),
    );
    head.position.y = 0.98;
    const eyeMaterial = new THREE.MeshBasicMaterial({ color: "#ff6b5e", toneMapped: false });
    const eyeL = new THREE.Mesh(new THREE.BoxGeometry(0.09, 0.09, 0.06), eyeMaterial);
    eyeL.position.set(-0.11, 1.02, 0.21);
    const eyeR = eyeL.clone();
    eyeR.position.x = 0.11;
    this.intruderGroup.add(body, head, eyeL, eyeR);
    this.intruderGroup.position.set(6.5, 0, 0);
    this.intruderGroup.visible = false;
    this.intruderGroup.traverse((object) => {
      object.userData.intruder = true;
    });
  }

  private showIntruder(event: BusEvent, now: number): void {
    this.intruderUntil = now + 6500;
    this.intruderGroup.visible = true;
    this.overlay.addBubble(
      () => new THREE.Vector3(6.5, 2.2, 0),
      `intruder at gate: ${event.summary}`,
      "governance",
      now,
      null,
      6500,
    );
  }

  /** Where each camera mode looks, sized to the current island. */
  private cameraPreset(mode: CameraMode): { pos: THREE.Vector3; target: THREE.Vector3; fov: number } {
    const lake = lakeRadius([...this.layouts.values()]);
    if (mode === "top") {
      // Narrow FOV from high up reads almost orthographic: a flat map, but the
      // same camera, so picking and the overlay need no second code path.
      const fov = 28;
      const distance = (lake * 1.2) / Math.tan(THREE.MathUtils.degToRad(fov / 2));
      return { pos: new THREE.Vector3(0, distance, 0.01), target: new THREE.Vector3(0, 0, 0), fov };
    }
    if (mode === "walk") {
      const at = this.player?.group.position ?? new THREE.Vector3(0, 0, 9);
      return {
        pos: at.clone().add(new THREE.Vector3(0, 5.5, 10)),
        target: at.clone().add(new THREE.Vector3(0, 1.6, 0)),
        fov: 55,
      };
    }
    if (mode === "side") {
      return {
        pos: new THREE.Vector3(0, lake * 0.3, lake * 2.4),
        target: new THREE.Vector3(0, 0.5, 0),
        fov: 38,
      };
    }
    // 3D frames the lake, not the whole shore: the agents are the subject;
    // the hills are there to explore by zooming out.
    // Low, cinematic angle across the pond toward the far grove, like the
    // reference shot, rather than a high diorama view.
    const distance = lake * 2.6;
    return {
      pos: new THREE.Vector3(distance * 0.3, distance * 0.62, distance * 0.85),
      target: new THREE.Vector3(0, 1, -lake * 0.25),
      fov: 43,
    };
  }

  /** Mouse mapping follows maps: drag pans the flat map, drag orbits in 3D. */
  private applyControlMode(mode: CameraMode): void {
    const c = this.controls;
    if (mode === "top") {
      c.minPolarAngle = 0.001;
      c.maxPolarAngle = 0.001;
      c.mouseButtons = { LEFT: THREE.MOUSE.PAN, MIDDLE: THREE.MOUSE.DOLLY, RIGHT: THREE.MOUSE.ROTATE };
      c.touches = { ONE: THREE.TOUCH.PAN, TWO: THREE.TOUCH.DOLLY_ROTATE };
    } else if (mode === "side") {
      c.minPolarAngle = 1.3;
      c.maxPolarAngle = 1.42;
      c.mouseButtons = { LEFT: THREE.MOUSE.ROTATE, MIDDLE: THREE.MOUSE.DOLLY, RIGHT: THREE.MOUSE.PAN };
      c.touches = { ONE: THREE.TOUCH.ROTATE, TWO: THREE.TOUCH.DOLLY_PAN };
    } else {
      c.minPolarAngle = 0.22;
      c.maxPolarAngle = Math.PI / 2 - 0.04;
      c.mouseButtons = { LEFT: THREE.MOUSE.ROTATE, MIDDLE: THREE.MOUSE.DOLLY, RIGHT: THREE.MOUSE.PAN };
      c.touches = { ONE: THREE.TOUCH.ROTATE, TWO: THREE.TOUCH.DOLLY_PAN };
    }
    const walking = mode === "walk";
    // Walking: no panning away from your character, and a close camera.
    c.enablePan = !walking;
    c.minDistance = walking ? 3 : 2.5;
    c.maxDistance = walking ? 28 : islandRadius([...this.layouts.values()]) * 5;
    if (walking) c.maxPolarAngle = Math.PI / 2 + 0.1;
    if (mode === "eyes") {
      // Camera sits in the head; dragging looks around, no zoom or pan.
      c.minDistance = 0.05;
      c.maxDistance = 0.05;
      c.minPolarAngle = 0.15;
      c.maxPolarAngle = Math.PI - 0.15;
      c.enableZoom = false;
    } else {
      c.enableZoom = true;
    }
    if (mode === "follow") {
      c.enablePan = false;
      c.minDistance = 3;
      c.maxDistance = 30;
    }
  }

  private tweenTo(pos: THREE.Vector3, target: THREE.Vector3, fov: number, instant = false): void {
    this.cameraTween = {
      fromPos: this.camera.position.clone(),
      toPos: pos,
      fromTarget: this.controls.target.clone(),
      toTarget: target,
      fromFov: this.camera.fov,
      toFov: fov,
      start: this.simTime,
      ms: instant || prefersReducedMotion() ? 0 : 750,
    };
  }

  setCameraMode(mode: CameraMode): void {
    if (mode === "walk" && this.cameraMode !== "walk") this.enterWalk();
    if (mode !== "walk" && this.cameraMode === "walk") this.exitWalk();
    this.cameraMode = mode;
    this.applyControlMode(mode);
    if (mode === "eyes" || mode === "follow") {
      this.startFollow(this.selectedLaneId);
      return;
    }
    this.setFollowHidden(null);
    this.callbacks.onFollowLane?.("");
    const preset = this.cameraPreset(mode);
    this.tweenTo(preset.pos, preset.target, preset.fov);
  }

  /** Ride along with another lane without selecting it (no drawer opens). */
  followLane(laneId: string): void {
    if (this.cameraMode === "eyes" || this.cameraMode === "follow") this.startFollow(laneId);
  }

  private setFollowHidden(laneId: string | null): void {
    for (const [id, actor] of this.actors) actor.rig.root.visible = id !== laneId;
    this.overlay.hiddenLaneId = laneId;
  }

  /** Snap the camera onto an agent: into its head, or behind its shoulder. */
  private startFollow(laneId: string): void {
    const actor = this.actors.get(laneId) ?? this.actors.values().next().value;
    if (!actor) return;
    this.followLaneId = [...this.actors.entries()].find(([, a]) => a === actor)?.[0] ?? "";
    this.callbacks.onFollowLane?.(this.followLaneId);
    this.cameraTween = null;
    const rig = actor.rig;
    const at = rig.group.position.clone();
    const yaw = rig.group.rotation.y;
    const forward = new THREE.Vector3(Math.sin(yaw), 0, Math.cos(yaw));
    if (this.cameraMode === "eyes") {
      this.setFollowHidden(this.followLaneId);
      const eye = this.eyePosition(actor);
      this.controls.target.copy(eye);
      this.camera.position.copy(eye).add(forward.clone().multiplyScalar(-0.05)).add(new THREE.Vector3(0, 0.01, 0));
      this.camera.fov = 70;
    } else {
      this.setFollowHidden(null);
      // High over the shoulder: pavilion roof beams sit at y≈4, so a lower
      // camera ends up looking at the inside of a rail.
      this.controls.target.copy(at).add(new THREE.Vector3(0, 1.6, 0));
      this.camera.position.copy(at).add(forward.multiplyScalar(-6)).add(new THREE.Vector3(0, 7, 0));
      this.camera.fov = 55;
    }
    this.camera.updateProjectionMatrix();
    this.followPrev = at;
    this.controls.update();
    this.renderer.shadowMap.needsUpdate = true;
  }

  private eyePosition(actor: ActorState): THREE.Vector3 {
    const eye = new THREE.Vector3();
    actor.rig.head.getWorldPosition(eye);
    eye.y += 0.12 * actor.rig.group.scale.y;
    return eye;
  }

  /** Each frame: carry the camera along with the followed agent. */
  private stepFollow(): void {
    if (this.cameraMode !== "eyes" && this.cameraMode !== "follow") return;
    const actor = this.actors.get(this.followLaneId);
    if (!actor) return;
    const at = actor.rig.group.position.clone();
    if (this.cameraMode === "eyes") {
      const offset = this.camera.position.clone().sub(this.controls.target);
      const eye = this.eyePosition(actor);
      this.controls.target.copy(eye);
      this.camera.position.copy(eye).add(offset);
    } else {
      const moved = at.clone().sub(this.followPrev ?? at);
      this.controls.target.add(moved);
      this.camera.position.add(moved);
    }
    this.followPrev = at;
  }

  /** Zoom like a map's +/- buttons: move along the view ray, within limits. */
  zoomBy(factor: number): void {
    const target = this.controls.target.clone();
    const offset = this.camera.position.clone().sub(target);
    const length = THREE.MathUtils.clamp(
      offset.length() * factor,
      this.controls.minDistance,
      this.controls.maxDistance,
    );
    offset.setLength(length);
    this.tweenTo(target.clone().add(offset), target, this.camera.fov);
  }

  resetCamera(instant = false): void {
    // Frame the whole island with sky around it: seeing the edge of the
    // chunk is what sells "floating world" over "green carpet".
    this.applyControlMode(this.cameraMode);
    const preset = this.cameraPreset(this.cameraMode);
    this.tweenTo(preset.pos, preset.target, preset.fov, instant);
  }

  private stepCameraTween(now: number): boolean {
    const tween = this.cameraTween;
    if (!tween) return false;
    const raw = tween.ms === 0 ? 1 : Math.min(1, (now - tween.start) / tween.ms);
    const t = raw < 0.5 ? 4 * raw * raw * raw : 1 - Math.pow(-2 * raw + 2, 3) / 2;
    this.camera.position.lerpVectors(tween.fromPos, tween.toPos, t);
    this.controls.target.lerpVectors(tween.fromTarget, tween.toTarget, t);
    this.camera.fov = THREE.MathUtils.lerp(tween.fromFov, tween.toFov, t);
    this.camera.updateProjectionMatrix();
    this.camera.lookAt(this.controls.target);
    if (raw >= 1) this.cameraTween = null;
    return this.cameraTween !== null;
  }

  /**
   * Weather particles over the whole map: blossom petals in spring, a few
   * drifting leaves in summer, maple leaves in autumn, snow in winter. Off
   * under reduced motion.
   */
  private buildPetals(): void {
    if (this.petals) {
      disposeObject(this.petals);
      this.scene.remove(this.petals);
      this.petals = null;
    }
    if (prefersReducedMotion()) return;
    const winter = this.season === "winter";
    const count = this.season === "summer" ? 80 : PETAL_COUNT;
    const mesh = new THREE.InstancedMesh(
      winter ? new THREE.BoxGeometry(0.12, 0.12, 0.12) : new THREE.PlaneGeometry(0.24, 0.16),
      new THREE.MeshBasicMaterial({ side: THREE.DoubleSide, toneMapped: false }),
      count,
    );
    // Per particle: x, y, z, fall speed, sway phase, spin.
    this.petalState = new Float32Array(count * 6);
    const palette = winter
      ? ["#ffffff", "#f3f8ff"]
      : this.season === "spring"
        ? [PALETTE.blossom, PALETTE.blossomPale, PALETTE.petal, PALETTE.blossom]
        : SEASON_LOOK[this.season].canopy;
    const color = new THREE.Color();
    for (let i = 0; i < count; i += 1) {
      this.respawnPetal(i, Math.random() * 18);
      mesh.setColorAt(i, color.set(palette[i % palette.length] ?? "#ffffff"));
    }
    if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
    this.petals = mesh;
    this.scene.add(mesh);
  }

  private respawnPetal(i: number, y: number): void {
    const angle = Math.random() * Math.PI * 2;
    // Weather falls around wherever you are looking, not over the whole map.
    const r = Math.sqrt(Math.random()) * Math.min(this.petalRadius, 45);
    const o = i * 6;
    const winter = this.season === "winter";
    const focus = this.controls.target;
    this.petalState[o] = focus.x + Math.cos(angle) * r;
    this.petalState[o + 1] = focus.y + y;
    this.petalState[o + 2] = focus.z + Math.sin(angle) * r;
    this.petalState[o + 3] = (winter ? 1.1 : 0.5) + Math.random() * 0.6;
    this.petalState[o + 4] = Math.random() * Math.PI * 2;
    this.petalState[o + 5] = Math.random() * Math.PI;
  }

  private stepPetals(time: number, delta: number): void {
    const mesh = this.petals;
    if (!mesh) return;
    const matrix = new THREE.Matrix4();
    const rotation = new THREE.Quaternion();
    const euler = new THREE.Euler();
    const position = new THREE.Vector3();
    const scale = new THREE.Vector3(1, 1, 1);
    const st = this.petalState;
    const count = mesh.count;
    for (let i = 0; i < count; i += 1) {
      const o = i * 6;
      st[o + 1] = (st[o + 1] ?? 0) - (st[o + 3] ?? 0.5) * delta;
      if ((st[o + 1] ?? 0) < this.controls.target.y - 1.5) this.respawnPetal(i, 14 + Math.random() * 6);
      const phase = (st[o + 4] ?? 0) + time * 1.3;
      position.set(
        (st[o] ?? 0) + Math.sin(phase) * 0.7,
        st[o + 1] ?? 0,
        (st[o + 2] ?? 0) + Math.cos(phase * 0.8) * 0.5,
      );
      euler.set(phase, (st[o + 5] ?? 0) + time, phase * 0.5);
      rotation.setFromEuler(euler);
      matrix.compose(position, rotation, scale);
      mesh.setMatrixAt(i, matrix);
    }
    mesh.instanceMatrix.needsUpdate = true;
  }

  setSelectedLane(laneId: string): void {
    const changed = laneId !== this.selectedLaneId;
    this.selectedLaneId = laneId;
    for (const [id, actor] of this.actors) {
      actor.rig.selectionRing.visible = id === laneId;
    }
    // Picking another agent while riding along switches whose view you're in.
    if (changed && laneId && (this.cameraMode === "eyes" || this.cameraMode === "follow")) {
      this.startFollow(laneId);
    }
  }

  sync(snapshot: WorldSnapshot): void {
    if (this.disposed) return;
    const laneSignature = snapshot.lanes
      .map((lane) => `${lane.id}:${lane.harness}:${lane.name}`)
      .join("|");
    if (laneSignature !== this.laneSignature) {
      this.laneSignature = laneSignature;
      this.rebuildWorld(snapshot.lanes);
    }

    const laneById = new Map(snapshot.lanes.map((lane) => [lane.id, lane]));
    for (const [laneId, actor] of this.actors) {
      const lane = laneById.get(laneId);
      if (!lane) continue;
      actor.status = lane.status;
      actor.labelName = lane.name;
      (actor.rig.statusAura.material as THREE.MeshBasicMaterial).color.set(
        STATUS_AURA[lane.status] ?? "#8b95a8",
      );
      this.overlay.updateLabel(laneId, {
        name: lane.name,
        harnessLabel: actor.rig.identity.label,
        status: lane.status,
      });
    }

    const claimsForLanes = snapshot.claims.filter((claim) => this.layouts.has(claim.lane_id));
    const claimSignature = claimsForLanes
      .map((claim) => `${claim.id}:${claim.lane_id}:${claim.resource}:${claim.status}:${claim.patterns ?? ""}`)
      .join("|");
    if (claimSignature !== this.claimSignature) {
      this.claimSignature = claimSignature;
      this.rebuildCrates(claimsForLanes);
    }

    this.processEvents(snapshot.events);
    // The demo fixture never emits new events, so the world would sit still.
    // Replay its real (fixture) lane events on a loop so the agents can be
    // seen talking, walking over and handing off, as they do live.
    this.demoReplay = snapshot.demo ? [...snapshot.events].filter((e) => e.lane_id).sort((a, b) => a.seq - b.seq) : [];
  }

  private rebuildTerrain(): void {
    disposeObject(this.terrainGroup);
    this.terrainGroup.clear();
    const layouts = [...this.layouts.values()];
    const world = buildWorld(layouts, this.season);
    for (const mesh of createWorldMeshes(world)) this.terrainGroup.add(mesh);
    this.heights = world.heights;
    // A handful of real lights among the lanterns; the rest glow via bloom.
    this.lanternLights.length = 0;
    // Every point light costs per pixel on every lit material; keep three.
    for (const at of world.lights.slice(0, 3)) {
      const lamp = new THREE.PointLight(0xffb867, 2, 10, 2);
      lamp.position.copy(at);
      this.lanternLights.push(lamp);
      this.terrainGroup.add(lamp);
    }
    const lanternMesh = this.terrainGroup.children.find((child) => child.name === "lantern") as THREE.Mesh | undefined;
    this.lanternMaterial = (lanternMesh?.material as THREE.MeshStandardMaterial | undefined) ?? null;
    this.wildlife.rebuild(world.heights, islandRadius(layouts), this.season);
    this.renderer.shadowMap.needsUpdate = true;
    // One sheet under the whole map; land covers it except in the pond and stream.
    this.water.scale.setScalar(islandRadius([...this.layouts.values()]));
    this.applyDaylight();
  }

  private rebuildWorld(lanes: Lane[]): void {
    disposeObject(this.actorGroup);
    this.actorGroup.clear();
    disposeObject(this.crateGroup);
    this.crateGroup.clear();
    disposeObject(this.tunnelGroup);
    this.tunnelGroup.clear();
    this.overlay.clearLabels();
    this.actors.clear();
    this.crates.clear();
    this.layouts.clear();
    this.claimSignature = "";
    this.conflictSignature = "";
    this.conflictIds = new Set();

    this.lanes = lanes;
    const layouts = chamberLayout(lanes);
    for (const layout of layouts) this.layouts.set(layout.laneId, layout);
    this.rebuildTerrain();
    const radius = islandRadius([...this.layouts.values()]);
    const shadow = this.keyLight.shadow.camera;
    // The map is too big for one sharp shadow map; it covers the area around
    // the camera focus and follows it (see loop).
    shadow.left = -55;
    shadow.right = 55;
    shadow.top = 55;
    shadow.bottom = -55;
    shadow.far = 220;
    shadow.updateProjectionMatrix();
    this.buildClouds(radius);

    // Invisible hit volumes along each spoke: clicking a tunnel opens the
    // thread for that lane (World v2 tunnel-to-thread).
    const tunnelMaterial = new THREE.MeshBasicMaterial({
      transparent: true,
      opacity: 0,
      depthWrite: false,
      colorWrite: false,
    });
    for (const layout of layouts) {
      const dx = layout.doorX;
      const dz = layout.doorZ;
      const length = Math.hypot(dx, dz);
      if (length < 1) continue;
      const tunnel = new THREE.Mesh(
        new THREE.BoxGeometry(3.4, 1.4, length),
        tunnelMaterial,
      );
      tunnel.position.set(dx / 2, 0.2, dz / 2);
      tunnel.rotation.y = Math.atan2(dx, dz);
      tunnel.userData.tunnelLaneId = layout.laneId;
      this.tunnelGroup.add(tunnel);
    }

    lanes.forEach((lane, index) => {
      const layout = layouts[index];
      if (!layout) return;
      const rig = createCharacter(lane.harness);
      const home = new THREE.Vector3(
        layout.cx + layout.farX * 0.75,
        0,
        layout.cz + layout.farZ * 0.75,
      );
      rig.group.position.copy(home);
      // Characters are drawn a size up from the blocks around them: they are
      // the subject of the scene, and at true scale they vanish at overview zoom.
      rig.group.scale.setScalar(2.3);
      rig.group.rotation.y = Math.atan2(layout.farX, layout.farZ);
      rig.group.userData.laneId = lane.id;
      rig.group.traverse((object) => {
        object.userData.laneId = lane.id;
      });
      (rig.statusAura.material as THREE.MeshBasicMaterial).color.set(
        STATUS_AURA[lane.status] ?? "#8b95a8",
      );
      this.actorGroup.add(rig.group);

      const actor: ActorState = {
        rig,
        layout,
        home,
        status: lane.status,
        labelName: lane.name,
        walk: null,
        returnAt: null,
        lastEventAt: 0,
      };
      this.actors.set(lane.id, actor);
      const anchor = () => {
        const point = new THREE.Vector3();
        rig.group.getWorldPosition(point);
        point.y = 0.12;
        return point;
      };
      this.overlay.addLabel(lane.id, rig.identity, lane.name, lane.status, anchor, (laneId) => {
        this.setSelectedLane(laneId);
        this.callbacks.onSelectLane(laneId);
      });
      rig.selectionRing.visible = lane.id === this.selectedLaneId;
    });

    this.petalRadius = radius;
    this.buildPetals();
    if (this.firstBuild) {
      this.firstBuild = false;
      this.resetCamera(true);
    }
  }

  private rebuildCrates(claims: ClaimView[]): void {
    disposeObject(this.crateGroup);
    this.crateGroup.clear();
    this.crates.clear();

    const conflicts = claimConflicts(claims);
    this.conflictIds = new Set(conflicts.flatMap((pair) => [pair.a, pair.b]));
    const conflictSignature = conflicts
      .map((pair) => `${pair.a}:${pair.b}`)
      .sort()
      .join("|");
    this.conflictSignature = conflictSignature;

    const perLaneCount = new Map<string, number>();
    for (const claim of claims) {
      if (claim.status && claim.status !== "active") continue;
      const layout = this.layouts.get(claim.lane_id);
      if (!layout) continue;
      const slot = perLaneCount.get(claim.lane_id) ?? 0;
      perLaneCount.set(claim.lane_id, slot + 1);
      const perpX = -layout.farZ;
      const perpZ = layout.farX;
      const slots: Array<[number, number]> = [
        [layout.farX * 2.4 + perpX * 2.4, layout.farZ * 2.4 + perpZ * 2.4],
        [layout.farX * 2.4 - perpX * 2.4, layout.farZ * 2.4 - perpZ * 2.4],
        [layout.farX * 0.4 + perpX * 3.3, layout.farZ * 0.4 + perpZ * 3.3],
        [layout.farX * 0.4 - perpX * 3.3, layout.farZ * 0.4 - perpZ * 3.3],
      ];
      const [slotX, slotZ] = slots[slot % slots.length] ?? [0, 0];
      const rig = createCrate(claim.id, claim.resource);
      rig.group.position.set(
        Math.round(layout.cx + slotX),
        0,
        Math.round(layout.cz + slotZ),
      );
      rig.group.rotation.y = (slot * 0.35) % Math.PI;
      rig.group.userData.claimId = claim.id;
      rig.group.userData.resource = claim.resource;
      rig.group.userData.laneId = claim.lane_id;
      rig.group.traverse((object) => {
        object.userData.claimId = claim.id;
        object.userData.resource = claim.resource;
        object.userData.laneId = claim.lane_id;
      });
      rig.conflictRing.visible = this.conflictIds.has(claim.id);
      this.crateGroup.add(rig.group);
      this.crates.set(claim.id, { rig, claim, laneId: claim.lane_id });
    }
  }

  // --- events -------------------------------------------------------------

  private beaconAlertUntil = 0;
  private lastHoverCheck = 0;

  private processEvents(events: BusEvent[]): void {
    if (!events.length) return;
    const sorted = [...events].sort((a, b) => a.seq - b.seq);
    if (this.lastSeq === null) {
      this.lastSeq = sorted.reduce((max, event) => Math.max(max, event.seq), 0);
      const seeds = sorted.filter((event) => SEED_TYPES.has(event.event_type)).slice(-3);
      for (const event of seeds) this.triggerEvent(event, true);
      return;
    }
    const fresh = sorted.filter((event) => event.seq > (this.lastSeq ?? 0));
    if (fresh.length === 0) return;
    this.lastSeq = Math.max(this.lastSeq ?? 0, ...fresh.map((event) => event.seq));
    for (const event of fresh) this.triggerEvent(event, false);
  }

  private triggerEvent(event: BusEvent, initial: boolean): void {
    const now = this.simTime;
    this.eventPulse = Math.min(1.5, this.eventPulse + 0.35);
    const kind = BUBBLE_TYPES[event.event_type];
    const actor = event.lane_id ? this.actors.get(event.lane_id) : undefined;
    const payload = event.payload ?? {};

    if (["approval", "governance", "warn", "handoff"].includes(kind ?? "")) {
      this.beaconAlertUntil = now + 4200;
    }
    if (
      [
        "governance.flag",
        "governance.policy_denied",
        "delegation.rejected",
        "approval.escalated",
      ].includes(event.event_type)
    ) {
      this.showIntruder(event, now);
    }

    if (kind) {
      const body = typeof payload.body === "string" && payload.body.trim() ? payload.body : "";
      const detail =
        typeof payload.reason === "string" && payload.reason.trim() ? payload.reason : "";
      const text = body || detail || event.summary || event.event_type;
      const anchor = actor
        ? () =>
            new THREE.Vector3(
              actor.rig.group.position.x,
              2.18,
              actor.rig.group.position.z,
            )
        : () => new THREE.Vector3(0, 2.8, 0);
      this.overlay.addBubble(
        anchor,
        text,
        kind,
        now,
        actor ? event.lane_id ?? null : null,
        initial ? 9000 : 7000,
      );
    }

    if (actor && WALK_TYPES.has(event.event_type)) {
      if (initial) {
        if (!this.initialWalkDone) {
          this.initialWalkDone = true;
          this.startWalkFromEvent(actor, payload);
        }
      } else if (!actor.walk) {
        this.startWalkFromEvent(actor, payload);
      }
    }
  }

  private startWalkFromEvent(actor: ActorState, payload: Record<string, unknown>): void {
    const recipientId = ["recipient", "to", "assignee_lane"]
      .map((key) => payload[key])
      .find((value): value is string => typeof value === "string" && value.length > 0);
    const recipient = recipientId ? this.actors.get(recipientId) : undefined;
    const nearThis = new THREE.Vector3(
      -actor.layout.dirX * 3.7,
      0,
      -actor.layout.dirZ * 3.7,
    );
    const points: THREE.Vector3[] = [nearThis];
    if (recipient && recipient !== actor) {
      const nearRecipient = new THREE.Vector3(
        -recipient.layout.dirX * 3.7,
        0,
        -recipient.layout.dirZ * 3.7,
      );
      points.push(nearRecipient, recipient.home.clone());
    }
    this.startWalkPoints(actor, points);
  }

  private legMs(from: THREE.Vector3, to: THREE.Vector3): number {
    const distance = from.distanceTo(to);
    return Math.min(4500, Math.max(850, (distance / 3.1) * 1000));
  }

  private startWalkPoints(actor: ActorState, points: THREE.Vector3[]): void {
    const first = points[0];
    const last = points[points.length - 1];
    if (!first || !last) return;
    const now = this.simTime;
    const from = actor.rig.group.position.clone();
    actor.walk = {
      points,
      index: 0,
      from,
      legStartedAt: now,
      legDurationMs: this.legMs(from, first),
      finalPoint: last.clone(),
    };
    actor.returnAt = null;
  }

  // --- pointer interaction ------------------------------------------------

  private setPointerFromEvent(event: PointerEvent): void {
    const rect = this.renderer.domElement.getBoundingClientRect();
    this.pointer.x = ((event.clientX - rect.left) / rect.width) * 2 - 1;
    this.pointer.y = -((event.clientY - rect.top) / rect.height) * 2 + 1;
  }

  private pick(event: PointerEvent): THREE.Intersection | null {
    this.setPointerFromEvent(event);
    this.raycaster.setFromCamera(this.pointer, this.camera);
    const hits = this.raycaster.intersectObjects(
      [...this.actorGroup.children, ...this.crateGroup.children],
      true,
    );
    const hit = hits.find(
      (candidate) =>
        candidate.object.userData.laneId !== undefined ||
        candidate.object.userData.claimId !== undefined,
    );
    return hit ?? null;
  }

  private onPointerDown = (event: PointerEvent): void => {
    if (event.button !== 0) return;
    this.pointerDown = { x: event.clientX, y: event.clientY };
    const hit = this.pick(event);
    const claim = hit ? claimOfObject(hit.object) : null;
    const laneId = hit && !claim ? laneOfObject(hit.object) : null;
    if (laneId) {
      this.dragState = {
        laneId,
        startX: event.clientX,
        startY: event.clientY,
        active: false,
        targetLaneId: null,
      };
    }
  };

  private updateDragLine(clientX: number, clientY: number): void {
    if (!this.dragState) return;
    const rect = this.container.getBoundingClientRect();
    const x1 = this.dragState.startX - rect.left;
    const y1 = this.dragState.startY - rect.top;
    const x2 = clientX - rect.left;
    const y2 = clientY - rect.top;
    const length = Math.hypot(x2 - x1, y2 - y1);
    const angle = Math.atan2(y2 - y1, x2 - x1);
    this.dragLine.style.display = "block";
    this.dragLine.style.left = `${x1}px`;
    this.dragLine.style.top = `${y1}px`;
    this.dragLine.style.width = `${length}px`;
    this.dragLine.style.transform = `rotate(${angle}rad)`;
    this.dragLine.dataset.target = this.dragState.targetLaneId ? "true" : "false";
  }

  private endDrag(): void {
    this.dragState = null;
    this.dragLine.style.display = "none";
    this.controls.enabled = true;
    this.renderer.domElement.style.cursor = "grab";
  }

  private onPointerUp = (event: PointerEvent): void => {
    if (event.button !== 0) return;
    const drag = this.dragState;
    if (drag) {
      const target = this.laneAtClientPoint(event.clientX, event.clientY);
      this.endDrag();
      this.pointerDown = null;
      if (drag.active) {
        if (target && target !== drag.laneId) {
          this.callbacks.onAskLane?.(drag.laneId, target);
        }
        return;
      }
    }
    if (!this.pointerDown) return;
    const moved = Math.hypot(
      event.clientX - this.pointerDown.x,
      event.clientY - this.pointerDown.y,
    );
    this.pointerDown = null;
    if (moved > 6) return;
    const hit = this.pick(event);
    if (hit) {
      const claim = claimOfObject(hit.object);
      if (claim) {
        this.callbacks.onSelectClaim(claim);
        return;
      }
      const laneId = laneOfObject(hit.object);
      if (laneId) {
        this.setSelectedLane(laneId);
        this.callbacks.onSelectLane(laneId);
        return;
      }
    }
    // No actor or crate: check tunnels and the intruder at the gate.
    this.setPointerFromEvent(event);
    this.raycaster.setFromCamera(this.pointer, this.camera);
    if (this.intruderGroup.visible) {
      const intruderHits = this.raycaster.intersectObjects(this.intruderGroup.children, true);
      if (intruderHits.length > 0) {
        this.callbacks.onSelectIntruder?.();
        return;
      }
    }
    const tunnelHits = this.raycaster.intersectObjects(this.tunnelGroup.children, true);
    const tunnelHit = tunnelHits.find(
      (candidate) => typeof candidate.object.userData.tunnelLaneId === "string",
    );
    if (tunnelHit) {
      this.callbacks.onSelectTunnel?.(String(tunnelHit.object.userData.tunnelLaneId));
    }
  };

  private onPointerMove = (event: PointerEvent): void => {
    if (this.dragState) {
      const distance = Math.hypot(
        event.clientX - this.dragState.startX,
        event.clientY - this.dragState.startY,
      );
      if (distance > 10 && !this.dragState.active) {
        this.dragState.active = true;
        this.controls.enabled = false;
      }
      if (this.dragState.active) {
        const target = this.laneAtClientPoint(event.clientX, event.clientY);
        this.dragState.targetLaneId =
          target && target !== this.dragState.laneId ? target : null;
        this.updateDragLine(event.clientX, event.clientY);
        this.renderer.domElement.style.cursor = this.dragState.targetLaneId
          ? "copy"
          : "grabbing";
        return;
      }
    }
    const now = performance.now();
    if (now - this.lastHoverCheck < 70) return; // hover throttle: wall clock is right here
    this.lastHoverCheck = now;
    const hit = this.pick(event);
    if (!hit) {
      this.renderer.domElement.style.cursor = "grab";
      if (this.hoveredInfo !== null) {
        this.hoveredInfo = null;
        this.callbacks.onHover(null);
      }
      return;
    }
    const claim = claimOfObject(hit.object);
    let info: string | null = null;
    if (claim) {
      info = `claim: ${claim.resource}`;
    } else {
      const laneId = laneOfObject(hit.object);
      if (laneId) {
        const actor = this.actors.get(laneId);
        if (actor) info = `${actor.labelName} · ${actor.rig.identity.label} · ${actor.status}`;
      }
    }
    this.renderer.domElement.style.cursor = info ? "pointer" : "grab";
    if (info !== this.hoveredInfo) {
      this.hoveredInfo = info;
      this.callbacks.onHover(info);
    }
  };

  private onPointerLeave = (): void => {
    this.renderer.domElement.style.cursor = "grab";
    if (this.hoveredInfo !== null) {
      this.hoveredInfo = null;
      this.callbacks.onHover(null);
    }
  };

  // --- resize + frame loop ------------------------------------------------

  private resize(): void {
    if (this.disposed) return;
    const width = Math.max(1, this.container.clientWidth || this.width);
    const height = Math.max(1, this.container.clientHeight || this.height);
    this.width = width;
    this.height = height;
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.5) * this.pixelScale);
    this.renderer.setSize(width, height, false);
    this.camera.aspect = width / height;
    this.camera.updateProjectionMatrix();
    this.ensureComposer();
    this.composer?.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.5) * this.pixelScale);
    this.composer?.setSize(width, height);
  }

  /**
   * Dynamic resolution, the cheap cousin of upscalers: if frames average over
   * ~28 ms for a second, render fewer pixels; if under ~17 ms for a few
   * seconds, render more. Steps of 0.15 between 0.5 and 1.
   */
  private adaptResolution(rawMs: number): void {
    if (rawMs > 250) return; // a tab switch or hitch, not a trend
    this.frameMs = this.frameMs * 0.92 + rawMs * 0.08;
    if (this.frameMs > 28) {
      this.fastFrames = 0;
      this.slowFrames += 1;
    } else if (this.frameMs < 17) {
      this.slowFrames = 0;
      this.fastFrames += 1;
    } else {
      this.slowFrames = 0;
      this.fastFrames = 0;
    }
    let next = this.pixelScale;
    if (this.slowFrames > 45 && next > 0.5) next = Math.max(0.5, next - 0.15);
    if (this.fastFrames > 240 && next < 1) next = Math.min(1, next + 0.15);
    if (next === this.pixelScale) return;
    this.pixelScale = next;
    this.slowFrames = 0;
    this.fastFrames = 0;
    this.resize();
  }

  /** Render, bloom (lanterns, beacon, sun glow), then tone map and sRGB. */
  private ensureComposer(): void {
    if (this.composer) return;
    const composer = new EffectComposer(this.renderer);
    composer.addPass(new RenderPass(this.scene, this.camera));
    this.bloom = new UnrealBloomPass(new THREE.Vector2(this.width, this.height), 0.45, 0.5, 2.2);
    composer.addPass(this.bloom);
    composer.addPass(new OutputPass());
    this.composer = composer;
  }

  private loop = (): void => {
    if (this.disposed) return;
    this.raf = requestAnimationFrame(this.loop);
    const wall = performance.now();
    const rawMs = wall - this.lastFrame;
    const delta = Math.min(0.05, Math.max(0.001, rawMs / 1000));
    this.lastFrame = wall;
    // Hidden tab or scrolled off-screen: render nothing and let no time pass.
    this.paused = document.hidden || !this.onScreen;
    if (this.paused) return;
    this.simTime += delta * 1000;
    const now = this.simTime;
    const time = now / 1000;
    this.adaptResolution(rawMs);
    this.frameIndex += 1;
    if (this.demoReplay.length > 0 && now > this.demoReplayAt) {
      this.demoReplayAt = now + 6500;
      const event = this.demoReplay[this.demoReplayIndex % this.demoReplay.length];
      this.demoReplayIndex += 1;
      if (event && this.demoReplayIndex > 1) this.triggerEvent(event, false);
    }

    if (this.timeMode === "auto") {
      this.dayT = (this.dayT + delta / DAY_LENGTH_S) % 1;
      this.applyDaylight();
    }
    if (this.seasonMode === "auto") {
      const next = SEASONS[Math.floor(time / SEASON_LENGTH_S) % SEASONS.length] ?? "spring";
      if (next !== this.season) this.changeSeason(next);
    }
    this.water.position.y = WATER_Y + Math.sin(time * 0.6) * 0.02;
    this.waterNormal.offset.set(time * 0.012, time * 0.008);
    this.stepPlayer(delta);

    this.eventPulse = Math.max(0, this.eventPulse - delta * 0.6);
    this.beaconGroup.rotation.y += delta * (0.4 + this.eventPulse * 2.2);
    this.beaconGroup.position.y = Math.sin(time * 1.6) * 0.15;
    this.beaconBeam.opacity = 0.16 + this.eventPulse * 0.5;
    for (const cloud of this.cloudGroup.children) {
      cloud.position.x += delta * Number(cloud.userData.drift ?? 0.5);
      if (cloud.position.x > 160) cloud.position.x = -160;
    }
    if (this.intruderGroup.visible) {
      if (now >= this.intruderUntil) {
        this.intruderGroup.visible = false;
      } else {
        this.intruderGroup.position.y = Math.abs(Math.sin(time * 3.2)) * 0.16;
        this.intruderGroup.rotation.y = Math.sin(time * 1.4) * 0.25;
      }
    }
    const alerting = now < this.beaconAlertUntil;
    this.beaconMaterial.color.set(alerting ? PALETTE.beaconAlert : PALETTE.beacon);
    this.beaconBeam.color.set(alerting ? PALETTE.beaconAlert : PALETTE.beacon);
    this.beaconLight.color.set(alerting ? PALETTE.beaconAlert : PALETTE.beacon);
    this.beaconLight.intensity = 8 + Math.sin(time * 1.5) + this.eventPulse * 14;

    for (const [id, actor] of this.actors) {
      this.animateActor(id, actor, time, now, delta);
    }

    for (const crate of this.crates.values()) {
      if (crate.rig.conflictRing.visible) {
        const pulse = 0.72 + Math.sin(time * 6 + crate.rig.group.position.x) * 0.26;
        crate.rig.conflictRing.scale.setScalar(1 + Math.sin(time * 6) * 0.08);
        const material = crate.rig.conflictRing.material as THREE.MeshBasicMaterial;
        material.opacity = pulse;
      }
    }

    this.stepPetals(time, delta);
    // While a camera move animates, the controls would clamp and damp against
    // it; they resume (and settle) once the tween lands.
    if (!this.stepCameraTween(now)) {
      this.stepFollow();
      this.controls.update();
    }
    this.wildlife.step(time, delta, this.night, this.controls.target);
    // Fog follows the camera: start just past the island's far edge, so the
    // top-down map (camera far above) is not washed out while distant clouds
    // still fade into the sky in 3D.
    const fog = this.scene.fog;
    if (fog instanceof THREE.Fog) {
      // Aerial haze: the far hills fade into the sky like the reference.
      const span = this.camera.position.distanceTo(this.controls.target);
      fog.near = span * 0.7 + 30;
      fog.far = span + 200;
      // Nothing past the fog can be seen, so don't draw it: with chunked
      // meshes this culls most of the map when you're zoomed in.
      const far = fog.far + 40;
      if (Math.abs(this.camera.far - far) > 5) {
        this.camera.far = far;
        this.camera.updateProjectionMatrix();
      }
      // Sky and stars ride with the camera so the shrunken far plane never clips them.
      this.sky.position.copy(this.camera.position);
      this.sky.scale.setScalar(far * 1.1);
      this.stars.position.copy(this.camera.position);
      this.stars.scale.setScalar(Math.min(1, (far * 0.9) / 220));
    }
    // Sun and shadow box ride with the camera focus across the big map.
    const focus = this.controls.target;
    this.keyLight.target.position.set(Math.round(focus.x), 0, Math.round(focus.z));
    this.keyLight.position.copy(this.keyLight.target.position).add(this.sunOffset);
    // Shadows: redraw when the focus moves a few blocks, and ~6 times a second
    // so moving agents and animals keep theirs.
    if (this.keyLight.target.position.distanceTo(this.lastShadowFocus) > 3 || this.frameIndex % 10 === 0) {
      this.lastShadowFocus.copy(this.keyLight.target.position);
      this.renderer.shadowMap.needsUpdate = true;
    }
    this.overlay.update(this.camera, this.width, this.height, now);
    if (this.composer) this.composer.render(delta);
    else this.renderer.render(this.scene, this.camera);
  };

  private rotateTowards(current: number, target: number, maxDelta: number): number {
    let difference = target - current;
    while (difference > Math.PI) difference -= Math.PI * 2;
    while (difference < -Math.PI) difference += Math.PI * 2;
    return current + Math.max(-maxDelta, Math.min(maxDelta, difference));
  }

  private animateActor(
    laneId: string,
    actor: ActorState,
    time: number,
    now: number,
    delta: number,
  ): void {
    const { rig, layout } = actor;
    const group = rig.group;
    const root = rig.root;
    const phase = rig.phase;
    const aura = rig.statusAura.material as THREE.MeshBasicMaterial;
    rig.selectionRing.visible = laneId === this.selectedLaneId;
    if (rig.selectionRing.visible) {
      rig.selectionRing.rotation.z += delta * 0.4;
    }

    root.position.set(0, 0, 0);
    root.rotation.set(0, 0, 0);
    rig.head.rotation.set(0, 0, 0);
    rig.armL.rotation.set(0, 0, 0);
    rig.armR.rotation.set(0, 0, 0);
    rig.legL.rotation.x = 0;
    rig.legR.rotation.x = 0;

    if (actor.walk) {
      const walk = actor.walk;
      const target = walk.points[walk.index];
      if (!target) {
        actor.walk = null;
        return;
      }
      const progress = Math.min(1, (now - walk.legStartedAt) / walk.legDurationMs);
      group.position.lerpVectors(walk.from, target, progress);
      const dx = target.x - walk.from.x;
      const dz = target.z - walk.from.z;
      if (Math.hypot(dx, dz) > 0.05) {
        group.rotation.y = this.rotateTowards(group.rotation.y, Math.atan2(dx, dz), delta * 8);
      }
      const step = Math.sin(time * 10.5 + phase);
      rig.legL.rotation.x = step * 0.66;
      rig.legR.rotation.x = -step * 0.66;
      rig.armL.rotation.x = -step * 0.52;
      rig.armR.rotation.x = step * 0.52;
      root.position.y = Math.abs(step) * 0.055;
      aura.opacity = 0.2;

      if (progress >= 1) {
        group.position.copy(target);
        if (walk.index < walk.points.length - 1) {
          walk.index += 1;
          const next = walk.points[walk.index];
          if (next) {
            walk.from.copy(target);
            walk.legStartedAt = now;
            walk.legDurationMs = this.legMs(target, next);
          } else {
            actor.walk = null;
          }
        } else {
          actor.walk = null;
          if (target.distanceTo(actor.home) > 0.35) {
            actor.returnAt = now + 1400;
          }
        }
      }
      return;
    }

    if (actor.returnAt !== null && now >= actor.returnAt) {
      actor.returnAt = null;
      this.startWalkPoints(actor, [actor.home.clone()]);
      return;
    }

    const status = actor.status;
    const facingDoor = Math.atan2(layout.dirX, layout.dirZ);
    const facingDesk = Math.atan2(layout.farX, layout.farZ);
    const targetFacing = status === "working" ? facingDesk : facingDoor;
    group.rotation.y = this.rotateTowards(group.rotation.y, targetFacing, delta * 4);

    switch (status) {
      case "working": {
        root.position.y = 0.015 + Math.sin(time * 4.5 + phase) * 0.025;
        const typing = time * 7.2 + phase;
        rig.armL.rotation.x = -0.95 + Math.sin(typing) * 0.34;
        rig.armR.rotation.x = -0.95 + Math.sin(typing + Math.PI) * 0.34;
        rig.head.rotation.x = 0.1 + Math.sin(time * 2.1 + phase) * 0.04;
        rig.head.rotation.y = Math.sin(time * 1.3 + phase) * 0.06;
        aura.opacity = 0.2 + Math.sin(time * 3.2 + phase) * 0.05;
        break;
      }
      case "waiting_input":
      case "waiting_auth": {
        root.position.y = Math.sin(time * 2 + phase) * 0.02;
        rig.armR.rotation.x = -2.45 + Math.sin(time * 2.6 + phase) * 0.1;
        rig.armL.rotation.x = Math.sin(time * 1.4 + phase) * 0.08;
        rig.head.rotation.y = Math.sin(time * (status === "waiting_input" ? 1.7 : 2.8) + phase) * 0.24;
        aura.opacity = 0.26 + Math.sin(time * 3.4 + phase) * 0.08;
        break;
      }
      case "blocked": {
        root.position.y = -0.1;
        root.rotation.z = Math.sin(time * 1.2 + phase) * 0.04;
        rig.head.rotation.x = 0.34;
        rig.armL.rotation.x = 0.12;
        rig.armR.rotation.x = 0.12;
        aura.opacity = 0.25;
        break;
      }
      case "crashed":
      case "stopped": {
        root.position.y = -0.14;
        root.rotation.z = 0.14;
        rig.head.rotation.x = 0.24;
        rig.armL.rotation.x = 0.2;
        rig.armR.rotation.x = 0.2;
        aura.opacity = 0.22;
        break;
      }
      case "negotiating": {
        root.position.y = Math.sin(time * 3 + phase) * 0.03;
        const gesture = time * 3.6 + phase;
        rig.armL.rotation.x = -0.55 + Math.sin(gesture) * 0.46;
        rig.armR.rotation.x = -0.55 - Math.sin(gesture) * 0.46;
        rig.head.rotation.y = Math.sin(time * 2.1 + phase) * 0.15;
        aura.opacity = 0.24 + Math.sin(time * 4 + phase) * 0.07;
        break;
      }
      case "watching": {
        root.position.y = Math.sin(time * 1.7 + phase) * 0.018;
        rig.armR.rotation.x = -1.05;
        rig.head.rotation.y = Math.sin(time * 0.9 + phase) * 0.28;
        aura.opacity = 0.16 + Math.sin(time * 2.2 + phase) * 0.03;
        break;
      }
      case "idle":
      case "starting":
      default: {
        root.position.y = Math.sin(time * 1.9 + phase) * 0.018;
        rig.armL.rotation.x = Math.sin(time * 1.4 + phase) * 0.05;
        rig.armR.rotation.x = -Math.sin(time * 1.4 + phase) * 0.05;
        rig.head.rotation.y = Math.sin(time * 0.8 + phase) * 0.08;
        aura.opacity = 0.16;
        break;
      }
    }
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    cancelAnimationFrame(this.raf);
    this.resizeObserver.disconnect();
    const dom = this.renderer.domElement;
    dom.removeEventListener("pointerdown", this.onPointerDown);
    dom.removeEventListener("pointerup", this.onPointerUp);
    dom.removeEventListener("pointermove", this.onPointerMove);
    dom.removeEventListener("pointerleave", this.onPointerLeave);
    this.dragLine.remove();
    this.visibilityObserver.disconnect();
    this.exitWalk();
    this.wildlife.dispose();
    this.composer?.dispose();
    this.envTarget?.dispose();
    this.pmrem.dispose();
    this.waterNormal.dispose();
    this.controls.dispose();
    this.overlay.dispose();
    disposeObject(this.scene);
    this.scene.clear();
    this.renderer.dispose();
    this.renderer.forceContextLoss();
    dom.remove();
  }
}
