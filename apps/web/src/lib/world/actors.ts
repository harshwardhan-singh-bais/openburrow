import * as THREE from "three";

import { harnessIdentity, type HarnessIdentity } from "@/lib/harness-identity";

export interface CharacterRig {
  group: THREE.Group;
  root: THREE.Group;
  torso: THREE.Object3D;
  /** The face (eyes, mouth, emblem): rotating it turns the character's gaze. */
  head: THREE.Object3D;
  armL: THREE.Group;
  armR: THREE.Group;
  legL: THREE.Group;
  legR: THREE.Group;
  selectionRing: THREE.Mesh;
  statusAura: THREE.Mesh;
  identity: HarnessIdentity;
  /** Mutable animation state owned by the world engine. */
  phase: number;
  facing: number;
  walk: {
    from: THREE.Vector3;
    to: THREE.Vector3;
    startedAt: number;
    duration: number;
  } | null;
}

/**
 * Three-step toon ramp, shared by every character. Toon shading is what makes
 * the mascots read as soft plush toys against the hard-edged voxel world.
 * Never disposed: `disposeObject` frees materials, not their gradient maps.
 */
let toonRamp: THREE.DataTexture | null = null;
function ramp(): THREE.DataTexture {
  if (toonRamp) return toonRamp;
  const data = new Uint8Array([110, 110, 110, 255, 190, 190, 190, 255, 255, 255, 255, 255]);
  toonRamp = new THREE.DataTexture(data, 3, 1, THREE.RGBAFormat);
  toonRamp.magFilter = THREE.NearestFilter;
  toonRamp.minFilter = THREE.NearestFilter;
  toonRamp.needsUpdate = true;
  return toonRamp;
}

function toon(geometry: THREE.BufferGeometry, color: string): THREE.Mesh {
  const mesh = new THREE.Mesh(geometry, new THREE.MeshToonMaterial({ color, gradientMap: ramp() }));
  mesh.castShadow = true;
  return mesh;
}

function shade(color: string, factor: number): string {
  return new THREE.Color(color).multiplyScalar(factor).getStyle();
}

/** Extruded flat shape (star, heart), centred, for emblem bodies. */
function extrude(shape: THREE.Shape, depth: number): THREE.BufferGeometry {
  const geometry = new THREE.ExtrudeGeometry(shape, {
    depth,
    bevelEnabled: true,
    bevelThickness: 0.08,
    bevelSize: 0.06,
    bevelSegments: 4,
    curveSegments: 16,
  });
  geometry.center();
  return geometry;
}

function starShape(points: number, outer: number, inner: number): THREE.Shape {
  const shape = new THREE.Shape();
  for (let i = 0; i <= points * 2; i += 1) {
    const r = i % 2 === 0 ? outer : inner;
    const angle = (i / (points * 2)) * Math.PI * 2 + Math.PI / 2;
    const x = Math.cos(angle) * r;
    const y = Math.sin(angle) * r;
    if (i === 0) shape.moveTo(x, y);
    else shape.lineTo(x, y);
  }
  return shape;
}

function heartShape(size: number): THREE.Shape {
  const s = size;
  const shape = new THREE.Shape();
  shape.moveTo(0, -0.9 * s);
  shape.bezierCurveTo(-0.15 * s, -0.6 * s, -1 * s, -0.2 * s, -1 * s, 0.3 * s);
  shape.bezierCurveTo(-1 * s, 0.85 * s, -0.25 * s, 1 * s, 0, 0.55 * s);
  shape.bezierCurveTo(0.25 * s, 1 * s, 1 * s, 0.85 * s, 1 * s, 0.3 * s);
  shape.bezierCurveTo(1 * s, -0.2 * s, 0.15 * s, -0.6 * s, 0, -0.9 * s);
  return shape;
}

/** Big googly eyes and a smile: the "muppet" part every mascot shares. */
function addFace(head: THREE.Object3D, z: number, y: number, spread = 0.14, mouth = true): void {
  for (const side of [-1, 1]) {
    const white = toon(new THREE.SphereGeometry(0.12, 16, 12), "#ffffff");
    white.position.set(side * spread, y, z);
    white.scale.z = 0.7;
    const pupil = new THREE.Mesh(
      new THREE.SphereGeometry(0.058, 12, 10),
      new THREE.MeshBasicMaterial({ color: "#1b1220" }),
    );
    pupil.position.set(side * spread + side * 0.015, y - 0.01, z + 0.075);
    const glint = new THREE.Mesh(
      new THREE.SphereGeometry(0.018, 8, 6),
      new THREE.MeshBasicMaterial({ color: "#ffffff" }),
    );
    glint.position.set(side * spread + side * 0.03, y + 0.025, z + 0.12);
    head.add(white, pupil, glint);
  }
  if (mouth) {
    const smile = new THREE.Mesh(
      new THREE.TorusGeometry(0.075, 0.018, 8, 16, Math.PI),
      new THREE.MeshBasicMaterial({ color: "#5a1a2c" }),
    );
    smile.rotation.z = Math.PI;
    smile.position.set(0, y - 0.15, z + 0.02);
    head.add(smile);
  }
}

interface Build {
  torso: THREE.Object3D;
  head: THREE.Object3D;
  footColor: string;
  armColor: string;
  armY: number;
  armX: number;
}

/**
 * Per-harness mascots. Each is a plush creature built from the harness's own
 * mark (sun-burst, knot, four-point star, heart, goose…) in its identity
 * colour, so a lane is recognisable from across the lake without reading the
 * nametag. Harnesses without a bespoke mascot get a fluffy round muppet.
 */
function buildMascot(identity: HarnessIdentity, root: THREE.Group): Build {
  const color = identity.color;
  const head = new THREE.Group();
  head.position.y = 0.78;
  root.add(head);
  const base = { footColor: shade(color, 0.6), armColor: color, armY: 0.72, armX: 0.42 };

  switch (identity.id) {
    case "claude-code": {
      // Sun-burst: a round terracotta body with a mane of rays.
      const body = toon(new THREE.SphereGeometry(0.42, 24, 18), color);
      body.position.y = 0.72;
      root.add(body);
      for (let i = 0; i < 12; i += 1) {
        const angle = (i / 12) * Math.PI * 2;
        const ray = toon(new THREE.ConeGeometry(0.075, 0.3, 8), shade(color, i % 2 ? 1.12 : 0.92));
        ray.position.set(Math.cos(angle) * 0.5, Math.sin(angle) * 0.5, -0.08);
        ray.rotation.z = angle - Math.PI / 2;
        head.add(ray);
      }
      addFace(head, 0.36, 0.06);
      return { ...base, torso: body, head };
    }
    case "codex": {
      // A round slate critter wearing its knot like a halo.
      const body = toon(new THREE.CapsuleGeometry(0.34, 0.22, 8, 20), "#2c3a3f");
      body.position.y = 0.7;
      root.add(body);
      const belly = toon(new THREE.SphereGeometry(0.24, 16, 12), shade(color, 1.15));
      belly.position.set(0, 0.6, 0.2);
      belly.scale.set(1, 1, 0.5);
      root.add(belly);
      const knot = toon(new THREE.TorusKnotGeometry(0.15, 0.045, 80, 10, 2, 3), color);
      knot.position.set(0, 0.5, 0);
      head.add(knot);
      addFace(head, 0.32, 0.04);
      return { ...base, footColor: "#1c2629", armColor: "#2c3a3f", torso: body, head };
    }
    case "gemini": {
      // A plump four-point star.
      const body = toon(extrude(starShape(4, 0.62, 0.24), 0.28), color);
      body.position.y = 0.78;
      root.add(body);
      addFace(head, 0.26, 0.02, 0.1);
      return { ...base, armX: 0.3, torso: body, head };
    }
    case "crush":
    case "aider": {
      // A squishy heart.
      const body = toon(extrude(heartShape(0.38), 0.3), color);
      body.position.y = 0.76;
      root.add(body);
      addFace(head, 0.27, 0.04);
      return { ...base, armX: 0.4, torso: body, head };
    }
    case "goose": {
      // An actual goose, with a scarf in the harness colour.
      const body = toon(new THREE.SphereGeometry(0.36, 20, 16), "#fbfbf7");
      body.scale.set(1, 0.9, 1.25);
      body.position.y = 0.55;
      root.add(body);
      const neck = toon(new THREE.CylinderGeometry(0.1, 0.13, 0.45, 12), "#fbfbf7");
      neck.position.set(0, 0.95, 0.18);
      root.add(neck);
      const scarf = toon(new THREE.TorusGeometry(0.13, 0.05, 8, 16), color);
      scarf.rotation.x = Math.PI / 2;
      scarf.position.set(0, 0.86, 0.18);
      root.add(scarf);
      head.position.set(0, 1.2, 0.2);
      const skull = toon(new THREE.SphereGeometry(0.17, 16, 12), "#fbfbf7");
      head.add(skull);
      const beak = toon(new THREE.ConeGeometry(0.07, 0.22, 10), "#f59e0b");
      beak.rotation.x = Math.PI / 2;
      beak.position.set(0, -0.03, 0.22);
      head.add(beak);
      addFace(head, 0.11, 0.06, 0.08, false);
      return { ...base, footColor: "#f59e0b", armColor: "#f1efe6", armY: 0.6, armX: 0.36, torso: body, head };
    }
    case "opencode": {
      // A little terminal robot with a screen for a face.
      const body = toon(new THREE.BoxGeometry(0.66, 0.66, 0.5), color);
      body.position.y = 0.76;
      root.add(body);
      const screen = new THREE.Mesh(
        new THREE.BoxGeometry(0.5, 0.36, 0.04),
        new THREE.MeshBasicMaterial({ color: "#1b1630" }),
      );
      screen.position.set(0, 0.04, 0.25);
      head.add(screen);
      const antenna = toon(new THREE.CylinderGeometry(0.02, 0.02, 0.24, 6), "#cfc6ff");
      antenna.position.y = 0.44;
      const bulb = new THREE.Mesh(
        new THREE.SphereGeometry(0.06, 10, 8),
        new THREE.MeshBasicMaterial({ color: "#ff8fb8", toneMapped: false }),
      );
      bulb.position.y = 0.58;
      head.add(antenna, bulb);
      addFace(head, 0.24, 0.06, 0.12, false);
      return { ...base, torso: body, head };
    }
    case "openhands": {
      // A friendly mitten: palm body, four fingers, a thumb.
      const body = toon(new THREE.CapsuleGeometry(0.33, 0.2, 8, 20), color);
      body.position.y = 0.66;
      root.add(body);
      for (let i = 0; i < 4; i += 1) {
        const finger = toon(new THREE.CapsuleGeometry(0.07, 0.18, 6, 10), shade(color, 1.08));
        finger.position.set(-0.21 + i * 0.14, 0.42, 0);
        head.add(finger);
      }
      addFace(head, 0.32, 0.02);
      return { ...base, torso: body, head };
    }
    case "vscode": {
      // A blue bean with a fin.
      const body = toon(new THREE.CapsuleGeometry(0.3, 0.36, 8, 20), color);
      body.position.y = 0.72;
      root.add(body);
      const fin = toon(new THREE.ConeGeometry(0.12, 0.3, 4), shade(color, 0.8));
      fin.position.y = 0.5;
      fin.scale.z = 0.4;
      head.add(fin);
      addFace(head, 0.29, 0.06);
      return { ...base, torso: body, head };
    }
    default: {
      // Fluffy round muppet with a tuft of hair.
      const body = toon(new THREE.SphereGeometry(0.42, 24, 18), color);
      body.position.y = 0.72;
      root.add(body);
      for (let i = 0; i < 5; i += 1) {
        const tuft = toon(new THREE.ConeGeometry(0.06, 0.24, 6), shade(color, 0.85));
        tuft.position.set(-0.12 + i * 0.06, 0.44, -0.02);
        tuft.rotation.z = (i - 2) * 0.25;
        head.add(tuft);
      }
      addFace(head, 0.36, 0.06);
      return { ...base, torso: body, head };
    }
  }
}

export function createCharacter(harness: string): CharacterRig {
  const identity = harnessIdentity(harness);
  const group = new THREE.Group();
  const root = new THREE.Group();
  group.add(root);

  const build = buildMascot(identity, root);

  // Feet on pivots so the engine's walk cycle swings them.
  const legL = new THREE.Group();
  const legR = new THREE.Group();
  legL.position.set(-0.15, 0.3, 0);
  legR.position.set(0.15, 0.3, 0);
  for (const leg of [legL, legR]) {
    const foot = toon(new THREE.SphereGeometry(0.11, 14, 10), build.footColor);
    foot.scale.set(1, 0.6, 1.4);
    foot.position.set(0, -0.24, 0.04);
    leg.add(foot);
  }
  root.add(legL, legR);

  const armL = new THREE.Group();
  const armR = new THREE.Group();
  armL.position.set(-build.armX, build.armY, 0);
  armR.position.set(build.armX, build.armY, 0);
  for (const [arm, side] of [
    [armL, -1],
    [armR, 1],
  ] as const) {
    const limb = toon(new THREE.CapsuleGeometry(0.06, 0.18, 6, 10), build.armColor);
    limb.position.set(side * 0.04, -0.13, 0);
    limb.rotation.z = side * 0.35;
    arm.add(limb);
  }
  root.add(armL, armR);

  const selectionRing = new THREE.Mesh(
    new THREE.RingGeometry(0.62, 0.78, 40),
    new THREE.MeshBasicMaterial({
      color: "#ff6fa3",
      transparent: true,
      opacity: 0.95,
      side: THREE.DoubleSide,
      toneMapped: false,
    }),
  );
  selectionRing.rotation.x = -Math.PI / 2;
  selectionRing.position.y = 0.04;
  selectionRing.visible = false;
  group.add(selectionRing);

  const statusAura = new THREE.Mesh(
    new THREE.CircleGeometry(0.62, 32),
    new THREE.MeshBasicMaterial({
      color: "#7a8496",
      transparent: true,
      opacity: 0.3,
      side: THREE.DoubleSide,
      depthWrite: false,
      toneMapped: false,
    }),
  );
  statusAura.rotation.x = -Math.PI / 2;
  statusAura.position.y = 0.025;
  group.add(statusAura);

  group.userData.lanePick = true;
  root.traverse((object) => {
    object.userData.lanePick = true;
  });
  selectionRing.userData.lanePick = true;
  statusAura.userData.lanePick = true;

  return {
    group,
    root,
    torso: build.torso,
    head: build.head,
    armL,
    armR,
    legL,
    legR,
    selectionRing,
    statusAura,
    identity,
    phase: Math.random() * Math.PI * 2,
    facing: 0,
    walk: null,
  };
}

function part(geometry: THREE.BufferGeometry, color: string): THREE.Mesh {
  const mesh = new THREE.Mesh(geometry, new THREE.MeshLambertMaterial({ color, flatShading: true }));
  mesh.castShadow = true;
  return mesh;
}

export interface CrateRig {
  group: THREE.Group;
  body: THREE.Mesh;
  label: THREE.Mesh;
  conflictRing: THREE.Mesh;
  claimId: string;
  resource: string;
  baseY: number;
}

/** A voxel crate representing one active claim. */
export function createCrate(claimId: string, resource: string): CrateRig {
  const group = new THREE.Group();
  const body = part(new THREE.BoxGeometry(0.72, 0.62, 0.72), "#c08a4c");
  body.position.y = 0.31;
  const bandA = part(new THREE.BoxGeometry(0.76, 0.1, 0.76), "#6b4a2a");
  bandA.position.y = 0.08;
  const bandB = part(new THREE.BoxGeometry(0.76, 0.1, 0.76), "#6b4a2a");
  bandB.position.y = 0.56;
  const label = part(new THREE.BoxGeometry(0.5, 0.26, 0.04), "#fff4dc");
  label.position.set(0, 0.36, 0.37);
  const conflictRing = new THREE.Mesh(
    new THREE.RingGeometry(0.52, 0.66, 22),
    new THREE.MeshBasicMaterial({
      color: "#ff6b5e",
      transparent: true,
      opacity: 0.95,
      side: THREE.DoubleSide,
      toneMapped: false,
    }),
  );
  conflictRing.rotation.x = -Math.PI / 2;
  conflictRing.position.y = 0.03;
  conflictRing.visible = false;
  group.add(body, bandA, bandB, label, conflictRing);
  group.userData.claimPick = true;
  group.traverse((object) => {
    object.userData.claimPick = true;
  });
  return { group, body, label, conflictRing, claimId, resource, baseY: 0 };
}

export function disposeObject(object: THREE.Object3D): void {
  object.traverse((child) => {
    const mesh = child as THREE.Mesh;
    if (mesh.geometry) mesh.geometry.dispose();
    const material = mesh.material as THREE.Material | THREE.Material[] | undefined;
    if (Array.isArray(material)) material.forEach((item) => item.dispose());
    else material?.dispose();
  });
}
