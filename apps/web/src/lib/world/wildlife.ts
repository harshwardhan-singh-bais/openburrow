import * as THREE from "three";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";

import type { Season } from "@/lib/world/voxel";

/**
 * Ambient life for the grove: flocks of birds overhead, rabbits, foxes and
 * deer wandering the hills, and fireflies at night.
 *
 * None of this is session data, and none of it touches the lanes: it is set
 * dressing, so it never pretends to be an agent doing something. Animals only
 * move when they are near where you are looking (the rest freeze, unseen),
 * and every animal is one merged mesh, so the whole herd costs a couple of
 * dozen draw calls rather than hundreds.
 */

type AnimalKind = "rabbit" | "fox" | "deer";

interface Animal {
  mesh: THREE.Mesh;
  kind: AnimalKind;
  target: THREE.Vector2;
  pauseUntil: number;
  speed: number;
  hop: number;
}

interface Flock {
  centre: THREE.Vector2;
  radius: number;
  height: number;
  speed: number;
  phase: number;
}

const BIRDS_PER_FLOCK = 7;
const FIREFLIES = 140;

/** Box with a flat vertex colour, positioned in the animal's local space. */
function part(w: number, h: number, d: number, x: number, y: number, z: number, color: string): THREE.BufferGeometry {
  const geometry = new THREE.BoxGeometry(w, h, d).toNonIndexed();
  geometry.translate(x, y, z);
  const c = new THREE.Color(color);
  const colors = new Float32Array(geometry.getAttribute("position").count * 3);
  for (let i = 0; i < colors.length; i += 3) {
    colors[i] = c.r;
    colors[i + 1] = c.g;
    colors[i + 2] = c.b;
  }
  geometry.setAttribute("color", new THREE.BufferAttribute(colors, 3));
  return geometry;
}

function animalGeometry(kind: AnimalKind, winter: boolean): THREE.BufferGeometry {
  if (kind === "rabbit") {
    const fur = winter ? "#ffffff" : "#c9a27e";
    return mergeGeometries([
      part(0.45, 0.4, 0.6, 0, 0.25, 0, fur),
      part(0.32, 0.32, 0.32, 0, 0.52, 0.3, fur),
      part(0.08, 0.32, 0.06, -0.08, 0.82, 0.3, fur),
      part(0.08, 0.32, 0.06, 0.08, 0.82, 0.3, fur),
      part(0.16, 0.16, 0.12, 0, 0.32, -0.34, "#ffffff"),
      part(0.05, 0.05, 0.02, -0.09, 0.56, 0.47, "#1b1220"),
      part(0.05, 0.05, 0.02, 0.09, 0.56, 0.47, "#1b1220"),
    ])!;
  }
  if (kind === "fox") {
    return mergeGeometries([
      part(0.42, 0.4, 0.9, 0, 0.5, 0, "#e8762c"),
      part(0.36, 0.34, 0.36, 0, 0.72, 0.56, "#e8762c"),
      part(0.18, 0.14, 0.2, 0, 0.64, 0.82, "#ffffff"),
      part(0.1, 0.16, 0.06, -0.12, 0.96, 0.52, "#e8762c"),
      part(0.1, 0.16, 0.06, 0.12, 0.96, 0.52, "#e8762c"),
      part(0.2, 0.2, 0.6, 0, 0.6, -0.68, "#e8762c"),
      part(0.2, 0.2, 0.14, 0, 0.6, -1.02, "#ffffff"),
      ...[-0.14, 0.14].flatMap((x) => [part(0.1, 0.32, 0.1, x, 0.16, 0.32, "#3a2418"), part(0.1, 0.32, 0.1, x, 0.16, -0.32, "#3a2418")]),
      part(0.05, 0.05, 0.02, -0.09, 0.78, 0.75, "#1b1220"),
      part(0.05, 0.05, 0.02, 0.09, 0.78, 0.75, "#1b1220"),
    ])!;
  }
  return mergeGeometries([
    part(0.55, 0.55, 1.2, 0, 1.0, 0, "#9a6a43"),
    part(0.3, 0.6, 0.3, 0, 1.45, 0.55, "#9a6a43"),
    part(0.34, 0.34, 0.5, 0, 1.75, 0.78, "#9a6a43"),
    part(0.16, 0.14, 0.12, 0, 1.68, 1.06, "#2a1a14"),
    part(0.06, 0.4, 0.06, -0.14, 2.1, 0.7, "#e9dcc6"),
    part(0.06, 0.4, 0.06, 0.14, 2.1, 0.7, "#e9dcc6"),
    part(0.2, 0.06, 0.06, -0.22, 2.25, 0.7, "#e9dcc6"),
    part(0.2, 0.06, 0.06, 0.22, 2.25, 0.7, "#e9dcc6"),
    part(0.2, 0.2, 0.1, 0, 1.15, -0.62, "#ffffff"),
    ...[-0.18, 0.18].flatMap((x) => [part(0.12, 0.75, 0.12, x, 0.37, 0.45, "#7a5236"), part(0.12, 0.75, 0.12, x, 0.37, -0.45, "#7a5236")]),
  ])!;
}

export class Wildlife {
  readonly group = new THREE.Group();
  private animals: Animal[] = [];
  private flocks: Flock[] = [];
  private birdBodies: THREE.InstancedMesh | null = null;
  private birdWings: THREE.InstancedMesh | null = null;
  private readonly fireflies: THREE.Points;
  private readonly fireflyBase: Float32Array;
  private readonly material = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.85 });
  private heights = new Map<string, number>();
  private season: Season = "spring";

  constructor() {
    const positions = new Float32Array(FIREFLIES * 3);
    this.fireflyBase = new Float32Array(FIREFLIES * 3);
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute("position", new THREE.BufferAttribute(positions, 3));
    this.fireflies = new THREE.Points(
      geometry,
      new THREE.PointsMaterial({
        color: "#fff27a",
        size: 5,
        sizeAttenuation: false,
        transparent: true,
        opacity: 0,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
        toneMapped: false,
      }),
    );
    this.fireflies.frustumCulled = false;
    this.group.add(this.fireflies);
  }

  private ground(x: number, z: number): number | null {
    const h = this.heights.get(`${Math.round(x)}|${Math.round(z)}`);
    return h === undefined || h < 0 ? null : h;
  }

  /** Repopulate for a new map or season. Seeded, so the herd is stable. */
  rebuild(heights: Map<string, number>, edge: number, season: Season): void {
    this.heights = heights;
    this.season = season;
    this.clear();
    const winter = season === "winter";
    let seed = 7;
    const random = () => {
      seed = (seed * 16807) % 2147483647;
      return seed / 2147483647;
    };
    const geometries = new Map<AnimalKind, THREE.BufferGeometry>();
    const kinds: AnimalKind[] = ["rabbit", "rabbit", "rabbit", "fox", "deer", "rabbit", "deer", "fox"];
    for (let i = 0; i < 26; i += 1) {
      const kind = kinds[i % kinds.length] ?? "rabbit";
      let geometry = geometries.get(kind);
      if (!geometry) {
        geometry = animalGeometry(kind, winter);
        geometries.set(kind, geometry);
      }
      for (let attempt = 0; attempt < 20; attempt += 1) {
        const angle = random() * Math.PI * 2;
        const r = 30 + random() * (edge - 40);
        const x = Math.cos(angle) * r;
        const z = Math.sin(angle) * r;
        const h = this.ground(x, z);
        if (h === null) continue;
        const mesh = new THREE.Mesh(geometry, this.material);
        mesh.castShadow = true;
        mesh.position.set(x, h, z);
        mesh.rotation.y = random() * Math.PI * 2;
        this.group.add(mesh);
        this.animals.push({
          mesh,
          kind,
          target: new THREE.Vector2(x, z),
          pauseUntil: random() * 4,
          speed: kind === "rabbit" ? 2.4 : kind === "fox" ? 3.2 : 1.8,
          hop: 0,
        });
        break;
      }
    }

    const flockCount = winter ? 2 : 4;
    for (let i = 0; i < flockCount; i += 1) {
      this.flocks.push({
        centre: new THREE.Vector2((random() - 0.5) * edge, (random() - 0.5) * edge),
        radius: 25 + random() * 35,
        height: 26 + random() * 16,
        speed: 0.12 + random() * 0.1,
        phase: random() * Math.PI * 2,
      });
    }
    const birds = flockCount * BIRDS_PER_FLOCK;
    const birdMaterial = new THREE.MeshStandardMaterial({ color: winter ? "#3a3a48" : "#fdf4f6", roughness: 0.8, side: THREE.DoubleSide });
    this.birdBodies = new THREE.InstancedMesh(new THREE.BoxGeometry(0.28, 0.22, 0.8), birdMaterial, birds);
    const wing = new THREE.PlaneGeometry(0.9, 0.4);
    wing.rotateX(-Math.PI / 2);
    wing.translate(0.45, 0, 0);
    this.birdWings = new THREE.InstancedMesh(wing, birdMaterial, birds * 2);
    this.birdBodies.frustumCulled = false;
    this.birdWings.frustumCulled = false;
    this.group.add(this.birdBodies, this.birdWings);
  }

  private clear(): void {
    for (const animal of this.animals) this.group.remove(animal.mesh);
    const unique = new Set(this.animals.map((animal) => animal.mesh.geometry));
    for (const geometry of unique) geometry.dispose();
    this.animals = [];
    this.flocks = [];
    for (const mesh of [this.birdBodies, this.birdWings]) {
      if (!mesh) continue;
      this.group.remove(mesh);
      mesh.geometry.dispose();
      (mesh.material as THREE.Material).dispose();
      mesh.dispose();
    }
    this.birdBodies = null;
    this.birdWings = null;
  }

  step(time: number, delta: number, night: number, focus: THREE.Vector3): void {
    this.stepAnimals(time, delta, focus);
    this.stepBirds(time);
    this.stepFireflies(time, night, focus);
  }

  private stepAnimals(time: number, delta: number, focus: THREE.Vector3): void {
    for (const animal of this.animals) {
      const { mesh } = animal;
      const dx = mesh.position.x - focus.x;
      const dz = mesh.position.z - focus.z;
      // Far animals hold still: nobody can see them, and it keeps the cost
      // flat however big the map gets.
      if (dx * dx + dz * dz > 75 * 75) continue;
      if (time < animal.pauseUntil) {
        mesh.position.y = this.ground(mesh.position.x, mesh.position.z) ?? mesh.position.y;
        continue;
      }
      const to = new THREE.Vector2(animal.target.x - mesh.position.x, animal.target.y - mesh.position.z);
      if (to.length() < 0.4) {
        // Arrived: graze a while, then pick a nearby spot.
        animal.pauseUntil = time + 1.5 + Math.random() * 5;
        const angle = Math.random() * Math.PI * 2;
        const r = 3 + Math.random() * 8;
        animal.target.set(mesh.position.x + Math.cos(angle) * r, mesh.position.z + Math.sin(angle) * r);
        continue;
      }
      to.normalize();
      const nx = mesh.position.x + to.x * animal.speed * delta;
      const nz = mesh.position.z + to.y * animal.speed * delta;
      const here = this.ground(mesh.position.x, mesh.position.z) ?? 0;
      const next = this.ground(nx, nz);
      if (next === null || Math.abs(next - here) > 1) {
        animal.target.set(mesh.position.x, mesh.position.z);
        continue;
      }
      mesh.position.x = nx;
      mesh.position.z = nz;
      animal.hop += delta * (animal.kind === "rabbit" ? 9 : 12);
      const bounce = animal.kind === "rabbit" ? Math.abs(Math.sin(animal.hop)) * 0.35 : Math.abs(Math.sin(animal.hop)) * 0.05;
      mesh.position.y = next + bounce;
      const yaw = Math.atan2(to.x, to.y);
      let diff = yaw - mesh.rotation.y;
      diff = Math.atan2(Math.sin(diff), Math.cos(diff));
      mesh.rotation.y += diff * Math.min(1, delta * 8);
    }
  }

  private stepBirds(time: number): void {
    const bodies = this.birdBodies;
    const wings = this.birdWings;
    if (!bodies || !wings) return;
    const matrix = new THREE.Matrix4();
    const position = new THREE.Vector3();
    const rotation = new THREE.Quaternion();
    const euler = new THREE.Euler();
    const one = new THREE.Vector3(1, 1, 1);
    let index = 0;
    for (const flock of this.flocks) {
      const angle = time * flock.speed + flock.phase;
      for (let b = 0; b < BIRDS_PER_FLOCK; b += 1) {
        const a = angle - b * 0.05;
        const spread = (b % 3) - 1;
        position.set(
          flock.centre.x + Math.cos(a) * (flock.radius + spread * 1.6),
          flock.height + Math.sin(time * 0.7 + b) * 1.2 + spread * 0.6,
          flock.centre.y + Math.sin(a) * (flock.radius + spread * 1.6),
        );
        // Heading is the circle's tangent.
        const yaw = Math.atan2(-Math.sin(a), Math.cos(a));
        euler.set(0, yaw, 0);
        rotation.setFromEuler(euler);
        matrix.compose(position, rotation, one);
        bodies.setMatrixAt(index, matrix);
        const flap = Math.sin(time * 10 + b * 1.3) * 0.7;
        for (const side of [1, -1]) {
          euler.set(0, yaw, side * flap, "YXZ");
          rotation.setFromEuler(euler);
          if (side === -1) rotation.multiply(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), Math.PI));
          matrix.compose(position, rotation, one);
          wings.setMatrixAt(index * 2 + (side === 1 ? 0 : 1), matrix);
        }
        index += 1;
      }
    }
    bodies.instanceMatrix.needsUpdate = true;
    wings.instanceMatrix.needsUpdate = true;
  }

  private stepFireflies(time: number, night: number, focus: THREE.Vector3): void {
    const material = this.fireflies.material as THREE.PointsMaterial;
    const visible = night > 0.3 && this.season !== "winter";
    this.fireflies.visible = visible;
    if (!visible) return;
    material.opacity = Math.min(1, (night - 0.3) * 2) * (0.75 + Math.sin(time * 3) * 0.25);
    const attribute = this.fireflies.geometry.getAttribute("position") as THREE.BufferAttribute;
    const array = attribute.array as Float32Array;
    for (let i = 0; i < FIREFLIES; i += 1) {
      const o = i * 3;
      // Re-seed around the camera focus when one drifts too far away.
      const bx = this.fireflyBase[o] ?? 0;
      const bz = this.fireflyBase[o + 2] ?? 0;
      if (Math.hypot(bx - focus.x, bz - focus.z) > 40 || (bx === 0 && bz === 0)) {
        const angle = Math.random() * Math.PI * 2;
        const r = Math.random() * 38;
        const x = focus.x + Math.cos(angle) * r;
        const z = focus.z + Math.sin(angle) * r;
        this.fireflyBase[o] = x;
        this.fireflyBase[o + 1] = (this.ground(x, z) ?? 0) + 0.6 + Math.random() * 2.5;
        this.fireflyBase[o + 2] = z;
      }
      array[o] = (this.fireflyBase[o] ?? 0) + Math.sin(time * 0.8 + i) * 0.8;
      array[o + 1] = (this.fireflyBase[o + 1] ?? 0) + Math.sin(time * 1.3 + i * 2.1) * 0.4;
      array[o + 2] = (this.fireflyBase[o + 2] ?? 0) + Math.cos(time * 0.7 + i * 1.7) * 0.8;
    }
    attribute.needsUpdate = true;
  }

  dispose(): void {
    this.clear();
    this.material.dispose();
    this.fireflies.geometry.dispose();
    (this.fireflies.material as THREE.Material).dispose();
  }
}
