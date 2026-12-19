import * as THREE from "three";
import { RoundedBoxGeometry } from "three/addons/geometries/RoundedBoxGeometry.js";
import { mergeGeometries, mergeVertices } from "three/addons/utils/BufferGeometryUtils.js";
import type { ServiceZone } from "@shared/types";

type Point = [number, number, number];
type Mechanism = Exclude<ServiceZone, "body">;

const alloy = 0xcbd1da;
const steel = 0x78838f;
const graphite = 0x2d353d;
const rubber = 0x141d29;
const blue = 0x526681;
const copper = 0xe58b4b;
const up = new THREE.Vector3(0, 1, 0);
const axleHeight = 0.345;
const halfTrack = 0.798;
const frontZ = 1.49;
const rearZ = -1.485;

class Assembly {
  private parts = new Map<number, THREE.BufferGeometry[]>();

  add(color: number, shape: THREE.BufferGeometry) {
    const shapes = this.parts.get(color) ?? [];
    shapes.push(shape);
    this.parts.set(color, shapes);
  }

  box(color: number, at: Point, size: Point, bevel = 0) {
    const shape = bevel
      ? mergeVertices(new RoundedBoxGeometry(...size, 1, bevel))
      : new THREE.BoxGeometry(...size);
    this.add(color, shape.translate(...at));
  }

  shaft(color: number, start: Point, end: Point, radius: number, tip = radius, sides = 10) {
    const a = new THREE.Vector3(...start);
    const axis = new THREE.Vector3(...end).sub(a);
    const center = a.addScaledVector(axis, 0.5);
    const shape = new THREE.CylinderGeometry(tip, radius, axis.length(), sides);
    shape.applyQuaternion(new THREE.Quaternion().setFromUnitVectors(up, axis.normalize()));
    this.add(color, shape.translate(center.x, center.y, center.z));
  }

  pipe(color: number, radius: number, path: Point[]) {
    const curve = new THREE.CatmullRomCurve3(path.map((p) => new THREE.Vector3(...p)));
    this.add(color, new THREE.TubeGeometry(curve, path.length * 3, radius, 7));
  }

  group() {
    const group = new THREE.Group();
    for (const [color, shapes] of this.parts) {
      const geometry = mergeGeometries(shapes);
      const matte = color === rubber || color === graphite;
      const material = new THREE.MeshStandardMaterial({
        color,
        metalness: matte ? 0.08 : 0.44,
        roughness: matte ? 0.78 : 0.31,
      });
      group.add(new THREE.Mesh(geometry, material));
    }
    return group;
  }
}

function wheelsAndBrakes(wheels: Assembly, brakes: Assembly, side: number, z: number) {
  const wheelX = side * halfTrack;
  const point = (depth: number, r = 0, angle = 0): Point =>
    [wheelX + side * depth, axleHeight + r * Math.cos(angle), z + r * Math.sin(angle)];
  const turned = (profile: [number, number][]) =>
    new THREE.LatheGeometry(profile.map(([radius, depth]) => new THREE.Vector2(radius, depth)), 40)
      .rotateZ(-side * Math.PI / 2).translate(...point(0));

  wheels.add(rubber, turned([
    [0.235, -0.095], [0.28, -0.116], [0.314, -0.112], [0.341, -0.096],
    [0.345, -0.08], [0.345, -0.05], [0.336, -0.048], [0.345, -0.044],
    [0.345, -0.004], [0.336, 0], [0.345, 0.004], [0.345, 0.044],
    [0.336, 0.048], [0.345, 0.05], [0.345, 0.08], [0.341, 0.096],
    [0.314, 0.112], [0.28, 0.116], [0.235, 0.095],
  ]));
  wheels.add(graphite, turned([[0.239, 0.102], [0.221, 0.099], [0.219, -0.105], [0.24, -0.104]]));
  wheels.add(alloy, turned([[0.245, 0.096], [0.241, 0.106], [0.226, 0.106], [0.221, 0.098]]));
  wheels.shaft(steel, point(0.032), point(0.092), 0.074, 0.059, 24);
  wheels.shaft(alloy, point(0.092), point(0.099), 0.034, 0.031, 20);
  wheels.shaft(blue, point(0.099), point(0.101), 0.025, 0.025, 20);
  for (let i = 0; i < 5; i++) {
    const angle = i * Math.PI * 2 / 5;
    wheels.shaft(graphite, point(0.091, 0.047, angle), point(0.097, 0.047, angle), 0.008, 0.008, 6);
    for (const split of [-1, 1]) {
      const base = angle + split * 0.14;
      const tip = angle + split * 0.21;
      wheels.shaft(steel, point(0.064, 0.05, base), point(0.084, 0.232, tip), 0.022, 0.012, 6);
      wheels.shaft(alloy, point(0.078, 0.05, base), point(0.096, 0.232, tip), 0.014, 0.007, 6);
    }
  }

  const disc = z === frontZ ? 0.18 : 0.163;
  brakes.shaft(steel, point(-0.035), point(-0.001), disc, disc, 40);
  brakes.shaft(alloy, point(-0.001), point(0.004), disc * 0.96, disc * 0.96, 40);
  brakes.shaft(graphite, point(0.004), point(0.033), 0.092, 0.08, 22);
  for (let i = 0; i < 18; i++) {
    const angle = i * Math.PI / 9;
    const r = disc * (i % 2 ? 0.8 : 0.68);
    brakes.shaft(graphite, point(0.003, r, angle), point(0.005, r, angle), 0.006, 0.006, 6);
  }
  const caliperZ = z - Math.sign(z) * (disc - 0.014);
  brakes.box(copper, [wheelX, 0.355, caliperZ], [0.107, 0.154, 0.075], 0.026);
  brakes.box(graphite, [wheelX + side * 0.052, 0.356, caliperZ], [0.008, 0.071, 0.025]);
  brakes.pipe(steel, 0.009, [[side * 0.36, 0.31, z], [side * 0.61, 0.44, caliperZ], [wheelX, 0.41, caliperZ]]);
}

function suspension(z: number) {
  const axle = new Assembly();
  const direction = Math.sign(z);
  axle.box(steel, [0, 0.228, z], [0.84, 0.09, 0.143], 0.024);
  axle.shaft(graphite, [-0.48, 0.29, z + 0.14], [0.48, 0.29, z + 0.14], 0.038);
  for (const side of [-1, 1]) {
    const hub: Point = [side * 0.735, axleHeight, z];
    const top: Point = [side * 0.568, 0.721, z - 0.055 * direction];
    const foot: Point = [side * 0.655, 0.28, z];
    axle.shaft(graphite, foot, hub, 0.07, 0.058);
    axle.shaft(steel, [side * 0.447, 0.29, z + 0.14], hub, 0.021);
    for (const end of [-1, 1]) {
      const anchor: Point = [side * 0.344, 0.224, z + end * 0.237];
      axle.shaft(steel, [side * 0.32, 0.22, z], anchor, 0.042);
      axle.shaft(alloy, anchor, foot, 0.048, 0.027);
      const upper: Point = [side * 0.424, 0.48, z + end * 0.15];
      axle.shaft(graphite, upper, anchor, 0.032);
      axle.shaft(steel, upper, [side * 0.63, 0.437, z], 0.021);
    }
    const spring = (t: number, offset = 0): Point => [
      THREE.MathUtils.lerp(foot[0], top[0], t) + Math.cos(t * Math.PI * 22) * offset,
      THREE.MathUtils.lerp(foot[1], top[1], t),
      THREE.MathUtils.lerp(foot[2], top[2], t) + Math.sin(t * Math.PI * 22) * offset,
    ];
    axle.shaft(blue, foot, spring(0.54), 0.05);
    axle.shaft(alloy, spring(0.54), top, 0.029);
    axle.shaft(steel, spring(0.39), spring(0.44), 0.101, 0.098, 18);
    axle.shaft(alloy, spring(0.96), top, 0.106, 0.086, 18);
    axle.shaft(graphite, top, spring(1.05), 0.057, 0.043);
    const helix = Array.from({ length: 62 }, (_, i) => new THREE.Vector3(...spring(0.43 + i / 115, 0.078)));
    axle.add(blue, new THREE.TubeGeometry(new THREE.CatmullRomCurve3(helix), 64, 0.012, 6));
  }
  return axle.group();
}

function exhaust(motor: Assembly) {
  motor.pipe(steel, 0.04, [
    [-0.265, 0.353, 1.324], [-0.3, 0.257, 1.025], [-0.21, 0.202, 0.72],
    [-0.133, 0.202, 0.273], [-0.133, 0.202, -0.826], [-0.288, 0.322, -1.17],
    [-0.254, 0.277, -1.727], [-0.176, 0.212, -2.024],
  ]);
  motor.shaft(copper, [-0.22, 0.205, 0.735], [-0.149, 0.202, 0.421], 0.069, 0.061);
  motor.shaft(alloy, [-0.133, 0.202, 0.036], [-0.133, 0.202, -0.496], 0.072, 0.072, 16);
  motor.box(steel, [0, 0.222, -2.079], [0.9, 0.14, 0.3], 0.065);
  for (const side of [-1, 1]) {
    motor.box(alloy, [side * 0.313, 0.222, -2.079], [0.037, 0.151, 0.311], 0.018);
    motor.pipe(alloy, 0.044, [
      [side * 0.406, 0.24, -2.104], [side * 0.587, 0.244, -2.146], [side * 0.618, 0.244, -2.315],
    ]);
  }
}

function engine() {
  const motor = new Assembly();
  motor.box(steel, [0, 0.45, 1.383], [0.445, 0.435, 0.648], 0.052);
  motor.box(graphite, [0, 0.235, 1.327], [0.374, 0.105, 0.52], 0.026);
  motor.box(alloy, [0, 0.642, 1.383], [0.49, 0.085, 0.67], 0.026);
  motor.box(graphite, [0, 0.707, 1.366], [0.52, 0.098, 0.679], 0.041);
  motor.box(steel, [-0.065, 0.754, 1.337], [0.179, 0.039, 0.594], 0.019);
  motor.box(blue, [0.06, 0.756, 1.351], [0.035, 0.014, 0.59]);
  for (let i = 0; i < 4; i++) {
    const z = 1.17 + i * 0.128;
    motor.pipe(alloy, 0.043, [[0.182, 0.652, z], [0.327, 0.639, z], [0.36, 0.568, z], [0.331, 0.46, z]]);
    motor.pipe(copper, 0.029, [[-0.21, 0.55, z], [-0.298, 0.51, z], [-0.293, 0.377, z], [-0.265, 0.353, 1.324]]);
    motor.box(alloy, [-0.064, 0.774, z], [0.125, 0.008, 0.019]);
  }
  motor.shaft(steel, [0.34, 0.466, 1.075], [0.34, 0.466, 1.705], 0.084);
  motor.shaft(steel, [-0.34, 0.52, 1.44], [-0.34, 0.52, 1.682], 0.121, 0.095, 16);
  motor.shaft(graphite, [-0.34, 0.52, 1.684], [-0.34, 0.52, 1.719], 0.074);
  motor.box(graphite, [-0.41, 0.552, 1.811], [0.281, 0.228, 0.24], 0.025);
  motor.pipe(blue, 0.053, [[-0.345, 0.52, 1.706], [-0.351, 0.52, 1.828], [-0.391, 0.475, 1.864]]);
  motor.pipe(blue, 0.038, [[0.34, 0.466, 1.691], [0.407, 0.539, 1.839], [0.416, 0.54, 2.07]]);
  motor.box(steel, [0, 0.44, 2.073], [0.937, 0.417, 0.095], 0.015);
  for (let i = 0; i < 13; i++) {
    motor.box(alloy, [0, 0.267 + i * 0.029, 2.124], [0.85, 0.009, 0.012]);
  }
  for (const side of [-1, 1]) {
    const x = side * 0.213;
    motor.shaft(graphite, [x, 0.44, 2.03], [x, 0.44, 1.976], 0.18, 0.175, 24);
    motor.shaft(steel, [x, 0.44, 1.976], [x, 0.44, 1.955], 0.057);
    motor.box(graphite, [side * 0.456, 0.45, 2.072], [0.055, 0.417, 0.131]);
  }
  exhaust(motor);
  return motor.group();
}

function transmission() {
  const drive = new Assembly();
  drive.shaft(steel, [0, 0.456, 1.118], [0, 0.366, 0.783], 0.243, 0.17, 18);
  drive.shaft(alloy, [0, 0.366, 0.785], [0, 0.322, 0.213], 0.165, 0.089, 14);
  for (let i = 0; i < 7; i++) {
    const z = 0.332 + i * 0.062;
    const y = 0.331 + i * 0.0047;
    drive.shaft(steel, [0, y, z], [0, y, z + 0.021], 0.12 + i * 0.008, 0.12 + i * 0.008, 14);
  }
  drive.shaft(graphite, [0, 0.322, 0.27], [0, 0.322, -1.368], 0.05);
  for (const z of [0.156, -0.48, -1.227]) {
    drive.shaft(alloy, [0, 0.322, z], [0, 0.322, z - 0.088], 0.077);
  }
  drive.box(steel, [0, 0.342, rearZ], [0.337, 0.236, 0.312], 0.065);
  drive.shaft(alloy, [0, 0.322, -1.269], [0, 0.342, rearZ], 0.084, 0.129);
  for (const side of [-1, 1]) {
    drive.shaft(alloy, [0, 0.345, rearZ], [side * 0.745, 0.345, rearZ], 0.031);
    for (const x of [0.163, 0.614]) {
      drive.shaft(graphite, [side * x, 0.345, rearZ], [side * (x + 0.088), 0.345, rearZ], 0.063, 0.05);
    }
  }
  return drive.group();
}

function electrical() {
  const battery = new Assembly();
  battery.box(graphite, [-0.393, 0.429, -1.957], [0.435, 0.251, 0.314], 0.025);
  battery.box(steel, [-0.393, 0.566, -1.957], [0.452, 0.048, 0.321], 0.02);
  battery.box(blue, [-0.393, 0.593, -1.967], [0.221, 0.012, 0.176]);
  battery.box(alloy, [-0.441, 0.6, -1.967], [0.054, 0.012, 0.016]);
  battery.box(alloy, [-0.345, 0.6, -1.967], [0.054, 0.012, 0.016]);
  battery.box(alloy, [-0.345, 0.602, -1.967], [0.016, 0.012, 0.054]);
  for (const side of [-1, 1]) {
    const x = -0.393 + side * 0.166;
    const color = side > 0 ? copper : graphite;
    battery.shaft(color, [x, 0.588, -1.88], [x, 0.626, -1.88], 0.027);
    battery.pipe(color, 0.014, [[x, 0.612, -1.88], [x, 0.569, -1.77], [x, 0.32, -1.722]]);
  }
  battery.pipe(copper, 0.013, [
    [-0.227, 0.32, -1.722], [-0.276, 0.29, -1.4], [-0.395, 0.278, -1.124],
    [-0.399, 0.275, 0.837], [-0.464, 0.56, 1.022], [-0.311, 0.6, 1.17],
  ]);
  return battery.group();
}

export function createMechanics(): Record<Mechanism, THREE.Group> {
  const wheels = new Assembly();
  const brakes = new Assembly();
  for (const side of [-1, 1]) {
    wheelsAndBrakes(wheels, brakes, side, frontZ);
    wheelsAndBrakes(wheels, brakes, side, rearZ);
    const rail = side * 0.515;
    brakes.pipe(steel, 0.009, [
      [side * 0.36, 0.31, rearZ], [rail, 0.28, -1.09], [rail, 0.28, -0.75],
      [rail, 0.28, 0.79], [rail, 0.28, 1.13], [side * 0.36, 0.31, frontZ],
    ]);
    brakes.pipe(steel, 0.009, [[rail, 0.28, 0.927], [rail, 0.478, 0.91], [side * 0.41, 0.556, 0.932]]);
  }
  brakes.shaft(steel, [-0.41, 0.556, 0.932], [0.41, 0.556, 0.932], 0.009);
  brakes.shaft(graphite, [0.41, 0.45, 0.932], [0.41, 0.668, 0.932], 0.053);
  brakes.box(alloy, [0.41, 0.671, 0.932], [0.136, 0.065, 0.125], 0.017);
  return {
    engine: engine(),
    transmission: transmission(),
    front: suspension(frontZ),
    rear: suspension(rearZ),
    brakes: brakes.group(),
    wheels: wheels.group(),
    electrical: electrical(),
  };
}
