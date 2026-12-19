import { BufferGeometry, DoubleSide, Float32BufferAttribute, Group, Mesh, MeshStandardMaterial, Vector3 } from "three";

type Point = [x: number, y: number, z: number, light?: number];
type Profile = [number, number][];

const { abs, sin, cos, sqrt, PI, exp, max, min } = Math;
const mix = (a: number, b: number, fraction: number) => a + (b - a) * fraction;
const clamp = (v: number) => min(1, max(0, v));
const bump = (v: number) => exp(-v * v);
const halfLength = 2.47;
const axles = [1.49, -1.485];
const archRadius = 0.379;
const sill = 0.158;

function finish(color: number, metalness: number, roughness: number, glow = 0) {
  const vertices: number[] = [];
  const colors: number[] = [];
  const indices: number[] = [];

  function surface(cols: number, rows: number, point: (u: number, v: number) => Point) {
    const first = vertices.length / 3;
    for (let j = 0; j <= rows; j++) {
      for (let i = 0; i <= cols; i++) {
        const [x, y, z, light = 1] = point(i / cols, j / rows);
        vertices.push(x, y, z);
        colors.push(light, light, light);
        if (i && j) {
          const end = first + j * (cols + 1) + i;
          const start = end - cols - 2;
          indices.push(start, start + 1, end, start, end, end - 1);
        }
      }
    }
  }

  function line(points: Point[], radius: number) {
    let axis = new Vector3(0, 1, 0);
    const rings = points.map(([x, y, z], i) => {
      const [a, b, c] = points[max(0, i - 1)]!;
      const [d, e, f] = points[min(points.length - 1, i + 1)]!;
      const tangent = new Vector3(d - a, e - b, f - c).normalize();
      if (abs(tangent.dot(axis)) > 0.999) axis.set(1, 0, 0);
      const right = tangent.clone().cross(axis).normalize();
      axis = right.clone().cross(tangent);
      return { x, y, z, right, up: axis };
    });
    surface(5, rings.length - 1, (u, v) => {
      const ring = rings[Math.round(v * (rings.length - 1))]!;
      const a = radius * sin(u * PI * 2), b = radius * cos(u * PI * 2);
      return [
        ring.x + a * ring.right.x + b * ring.up.x,
        ring.y + a * ring.right.y + b * ring.up.y,
        ring.z + a * ring.right.z + b * ring.up.z,
      ];
    });
  }

  function mesh() {
    const geometry = new BufferGeometry();
    geometry.setAttribute("position", new Float32BufferAttribute(vertices, 3));
    geometry.setAttribute("color", new Float32BufferAttribute(colors, 3));
    geometry.setIndex(indices);
    geometry.computeVertexNormals();
    const material = new MeshStandardMaterial({
      color, vertexColors: true, metalness, roughness, side: DoubleSide,
      emissive: color, emissiveIntensity: glow,
    });
    material.forceSinglePass = true;
    return new Mesh(geometry, material);
  }

  return { surface, line, mesh };
}

function sample(count: number, fn: (f: number) => Point): Point[] {
  return Array.from({ length: count + 1 }, (_, i) => fn(i / count));
}

function deck(z: number) {
  return 0.987 - 0.026 * z - 0.15 * (max(0, z) / halfLength) ** 4 - 0.047 * (max(0, -z) / halfLength) ** 8;
}

function width(z: number) {
  return 0.912 + 0.021 * bump((abs(z) - 1.49) / 0.42) - 0.058 * (z / halfLength) ** 12;
}

function corner(x: number, z: number, y: number) {
  const bumper = (z > 0 ? 0.022 * bump((y - 0.37) / 0.072) : 0.042 * bump((y - 0.49) / 0.105))
    - 0.03 * bump((y - 0.19) / 0.053);
  return z - (z / halfLength) ** 13 * (0.096 * x ** 2 + 0.39 * x ** 8 + 0.024 - bumper);
}

function ridge(u: number) {
  return -0.036 * u ** 2 - 0.066 * u ** 9 + 0.015 * bump((u - 0.66) / 0.095);
}

function windscreen(z: number) {
  const front = clamp((z + 0.035) / 1.22);
  const rear = clamp((-z - 0.29) / 1.59);
  return 1.47 - 0.04 * (z + 0.22) ** 2
    - 0.55 * front ** 1.56 - 0.407 * rear ** 1.85;
}

function pillars(z: number) {
  return 0.642 + 0.147 * ((1.47 - windscreen(z)) / 0.6) ** 0.82;
}

function finishes() {
  const blue = finish(0x516277, 0.46, 0.34);
  const smoke = finish(0x142132, 0.38, 0.285);
  const black = finish(0x070e1c, 0.24, 0.41);
  const alloy = finish(0xabc1d8, 0.53, 0.23);
  const led = finish(0xc5f6ff, 0, 0.18, 1);
  const red = finish(0xf41830, 0.17, 0.26, 0.44);
  return { blue, smoke, black, alloy, led, red };
}

type Finishes = ReturnType<typeof finishes>;

function panels(side: number) {
  function flank(z: number, y: number, inset = 0): Point {
    const crease = deck(z) - y;
    const rocker = bump((y - 0.215) / 0.045);
    const belt = bump((crease - 0.175) / 0.023);
    const x = width(z) + clamp((crease + ridge(1)) * 60) * (-0.041 * bump((y - 0.3) / 0.17)
      + 0.022 * rocker - 0.024 * bump((crease - 0.247) / 0.065) + 0.008 * belt);
    return [side * (x + inset), y, corner(x, z, y),
      0.66 + rocker * 1.14 + belt * 2.1 - 0.46 * bump((crease - 0.235) / 0.044) + 0.19 * cos(4 * z + 1.5 * y)];
  }

  function bonnet(z: number, u: number, offset = 0): Point {
    const x = u * width(z);
    const y = deck(z) + ridge(u);
    return [side * x, y + offset, corner(x, z, y),
      0.65 + 1.12 * bump((u - 0.625) / 0.07) + 0.84 * bump((u - 0.89) / 0.072) + 0.45 * u];
  }

  const base = (z: number) => deck(z) - 0.06;
  const peak = (z: number) => windscreen(z) - 0.065;
  function pillar(z: number, y: number, offset = 0): Point {
    const fraction = clamp((y - base(z)) / max(0.01, peak(z) - base(z)));
    const x = mix(0.838, pillars(z), fraction) + 0.016 * sin(PI * fraction) + offset;
    return [side * x, y, z, 0.65 + 2.1 * bump((fraction - 0.54 + z * 0.082) / 0.13)];
  }

  return { side, flank, bonnet, pillar, base, peak };
}

type Panels = ReturnType<typeof panels>;

function bodywork({ side, flank, bonnet }: Panels, { blue, black }: Finishes, stations: number[]) {
  blue.surface(stations.length - 1, 22, (u, v) => {
    const z = stations[Math.round(u * (stations.length - 1))]!;
    const arch = axles.find(a => abs(z - a) <= archRadius + 1e-6);
    const low = arch === undefined ? sill : 0.345 + sqrt(max(0, archRadius ** 2 - (arch - z) ** 2));
    const top = deck(z) + ridge(1);
    const belt = max(low + 0.015, top - 0.17);
    const mid = v * 22 / 8;
    return flank(z, mid < 1 ? mix(top, belt, mid) : mix(belt, low, (v * 22 - 8) / 14));
  });
  blue.surface(38, 19, (u, v) => bonnet(mix(-halfLength, halfLength, u), v));
  black.line(sample(19, t => bonnet(mix(1.066, 2.46, t), mix(0.82, 0.437, t ** 1.4), 0.003)), 0.0045);
  blue.line(sample(21, t => bonnet(mix(1.073, 2.44, t), mix(0.57, 0.315, t), 0.004)), 0.009);

  for (const center of axles) {
    const lip = sample(24, t => flank(center + archRadius * cos(t * PI), 0.345 + archRadius * sin(t * PI), 0.002));
    lip.unshift(flank(center + archRadius + 0.04, sill));
    lip.push(flank(center - archRadius - 0.04, sill));
    blue.line(lip, 0.015);
    black.surface(lip.length - 1, 1, (t, v) => {
      const [x, y, z] = lip[Math.round(t * (lip.length - 1))]!;
      return [mix(x, side * 0.63, v), y, z];
    });
  }
}

function cabin({ side, pillar, base, peak }: Panels, { blue, smoke, black, alloy }: Finishes) {
  function crown(z: number, u: number, offset = 0): Point {
    const edge = 0.036 * u ** 2 + 0.029 * u ** 8;
    return [side * u * pillars(z), windscreen(z) - edge + offset, z,
      0.67 + 1.9 * bump((u + z * 0.31 - 0.64) / 0.14)];
  }
  blue.surface(38, 12, (u, v) => crown(mix(-1.84, 1.16, u), v));
  for (const [from, to] of [[0.25, 1.124], [-1.761, -0.858]] as const) {
    smoke.surface(14, 12, (u, v) => crown(mix(from, to, u) - Math.sign(from) * 0.091 * v * v, v * 0.925, 0.006));
  }
  smoke.surface(16, 9, (u, v) => crown(mix(-0.734, 0.151, u) - 0.024 * v * v, v * 0.74, 0.005));
  black.line(sample(10, t => crown(-0.364, 0.74 * t, 0.009)), 0.008);

  blue.surface(56, 9, (u, v) => {
    const z = mix(-1.838, 1.16, u);
    return pillar(z, mix(base(z), peak(z), v));
  });
  function windowEdge(u: number, v: number): Point {
    const z = mix(-1.373 + 0.095 * (1 - v) ** 4, 0.893, u);
    const bottom = base(z) + 0.046 + 0.016 * (1 - u) ** 20;
    const top = peak(z) - 0.041 - 0.022 * u ** 16;
    return pillar(z, mix(bottom, max(bottom, top), v), 0.007);
  }
  smoke.surface(38, 10, windowEdge);
  for (const edge of [0, 1]) {
    alloy.line(sample(28, t => windowEdge(t, edge)), 0.009);
    alloy.line(sample(8, t => windowEdge(edge, t)), 0.008);
  }
  for (const [z, size] of [[-0.19, 0.061], [-1.066, 0.018]] as const) {
    black.surface(3, 8, (u, v) => pillar(z + size * (2 * u - 1) - 0.046 * v, mix(base(z) + 0.047, peak(z) - 0.042, v), 0.013));
  }
}

function doors({ side, flank, bonnet, pillar, base }: Panels, { blue, smoke, black, alloy }: Finishes) {
  for (const [a, b] of [[0.912, 0.964], [-0.212, -0.233], [-1.263, -0.972]] as const) {
    const door = sample(24, t => {
      const z = mix(a, b, t ** 1.9);
      const y = mix(deck(z) + ridge(1), 0.224, t);
      return flank(z, y, 0.003);
    });
    black.line([pillar(a, base(a) + 0.046, 0.005), bonnet(a, 0.92, 0.004), ...door], 0.004);
  }
  black.line(sample(16, t => flank(mix(-1.02, 0.99, t), 0.224, 0.003)), 0.005);
  for (const z of [-1.057, -0.048]) {
    black.line(sample(5, t => flank(z + t * 0.163, deck(z) - 0.214, 0.01)), 0.021);
    blue.line(sample(5, t => flank(z + t * 0.163, deck(z) - 0.2, 0.017)), 0.016);
  }

  black.line([[side * 0.806, 0.984, 0.771], [side * 0.975, 1.017, 0.718]], 0.033);
  blue.surface(14, 10, (u, v) => [
    side * (0.972 + 0.119 * sin(PI * v) * cos(2 * PI * u)),
    1.046 + 0.057 * cos(PI * v),
    0.735 + 0.086 * sin(PI * v) * sin(2 * PI * u),
  ]);
  smoke.surface(12, 3, (u, v) => [
    side * (0.975 + 0.101 * v * cos(2 * PI * u)),
    1.046 + 0.044 * v * sin(2 * PI * u), 0.646 + v * v * 0.03,
  ]);
  alloy.line([[side * 0.903, 1.04, 0.804], [side * 0.995, 1.04, 0.823], [side * 1.074, 1.04, 0.778]], 0.008);
}

function bumper({ side, flank, bonnet }: Panels, { blue, smoke, black, alloy, led, red }: Finishes, end: number) {
  const z = end * halfLength;
  function face(x: number, y: number, offset = 0): Point {
    return [side * x, y, corner(x, z, y) + end * offset, 0.51 + 0.49 * bump((x - 0.66) / 0.13)
      + 0.57 * bump((y - 0.48) / 0.07)];
  }
  blue.surface(25, 19, (u, v) => {
    const y = mix(sill, deck(z) + ridge(u), v);
    const x = abs(flank(z, y)[0]) * u;
    return face(x, y);
  });
  function trace(points: Profile, offset: number): Point[] {
    return points.flatMap(([x, y], i) => {
      if (!i) return [face(x, y, offset)];
      const [a, b] = points[i - 1]!;
      return sample(3, t => face(mix(a, x, t), mix(b, y, t), offset)).slice(1);
    });
  }
  function insert(points: Profile) {
    const centerX = points.reduce((sum, [x]) => sum + x, 0) / points.length;
    const centerY = points.reduce((sum, [, y]) => sum + y, 0) / points.length;
    black.surface(points.length * 2, 6, (u, v) => {
      const k = u * points.length;
      const [x, y] = points[Math.floor(k) % points.length]!;
      const [nextX, nextY] = points[(Math.floor(k) + 1) % points.length]!;
      return face(mix(centerX, mix(x, nextX, k % 1), v), mix(centerY, mix(y, nextY, k % 1), v), 0.014);
    });
  }

  function roundel(r: number, angle: number, offset: number): Point {
    const x = r * cos(angle);
    if (end < 0) return face(x, 0.835 + r * sin(angle), offset);
    return bonnet(2.388 + r * sin(angle), x / width(2.388), offset);
  }
  black.surface(16, 1, (u, v) => roundel(0.046 * v, (u - 0.5) * PI, 0.008));
  alloy.line(sample(12, t => roundel(0.046, (t - 0.5) * PI, 0.011)), 0.003);
  for (const quarter of [-1, 1]) {
    const paint = quarter === side ? led : blue;
    paint.surface(8, 1, (u, v) => roundel(0.032 * v, quarter * u * PI / 2, 0.013));
  }
  if (end === 1) {
    const kidney: Profile = [[0.025, 0.682], [0.042, 0.709], [0.282, 0.706],
      [0.342, 0.693], [0.367, 0.657], [0.356, 0.608], [0.323, 0.526],
      [0.282, 0.496], [0.069, 0.491], [0.029, 0.527], [0.02, 0.612]];
    insert(kidney);
    alloy.line(trace([...kidney, kidney[0]!], 0.02), 0.014);
    for (let i = 0; i < 8; i++) {
      const x = 0.057 + i * 0.035;
      smoke.line([face(x, 0.506 + 0.034 * (i / 7) ** 7, 0.021), face(x + 0.019, 0.694, 0.021)], 0.011);
    }

    insert([[0.353, 0.672], [0.793, 0.69], [0.85, 0.667], [0.843, 0.584],
      [0.63, 0.536], [0.349, 0.537]]);
    black.surface(12, 4, (u, v) => flank(mix(halfLength, 2.122, u),
      mix(mix(0.584, 0.678, u), mix(0.664, 0.72, u), v), 0.008));
    alloy.line([...trace([[0.369, 0.661], [0.594, 0.67], [0.79, 0.679], [0.84, 0.659]], 0.022),
      ...sample(10, t => flank(mix(halfLength, 2.122, t), mix(0.655, 0.709, t), 0.011))], 0.007);
    const runningLights: Profile = [[0.402, 0.601], [0.427, 0.559], [0.511, 0.559],
      [0.542, 0.59], [0.563, 0.59], [0.594, 0.565], [0.665, 0.574], [0.758, 0.632]];
    led.line(trace(runningLights, 0.024), 0.012);
    for (const x of [0.468, 0.629]) {
      smoke.line([face(x - 0.029, 0.617, 0.02), face(x + 0.026, 0.617, 0.02)], 0.026);
    }
    insert([[0, 0.373], [0.447, 0.371], [0.399, 0.214], [0, 0.206]]);
    insert([[0.491, 0.215], [0.561, 0.376], [0.764, 0.425], [0.812, 0.246], [0.757, 0.221]]);
    smoke.line(trace([[0.541, 0.305], [0.751, 0.321]], 0.022), 0.01);
    black.line(trace([[0, 0.164], [0.412, 0.168], [0.812, 0.183]], 0.013), 0.021);
  } else {
    insert([[0.307, 0.906], [0.803, 0.894], [0.852, 0.884], [0.848, 0.757],
      [0.608, 0.727], [0.339, 0.78]]);
    red.line([...trace([[0.332, 0.866], [0.682, 0.85], [0.847, 0.848]], 0.024),
      ...sample(9, t => flank(mix(-halfLength, -2.12, t), mix(0.847, 0.875, t), 0.016))], 0.019);
    red.line(trace([[0.847, 0.848], [0.802, 0.802], [0.677, 0.771], [0.37, 0.803]], 0.024), 0.021);
    black.surface(10, 6, (u, v) => flank(mix(-halfLength, -2.082, u),
      mix(mix(0.754, 0.868, u), 0.894, v), 0.01));
    insert([[0, 0.668], [0.23, 0.668], [0.245, 0.557], [0, 0.557]]);
    black.line(trace([[0.059, 0.744], [0.26, 0.744], [0.362, 0.635], [0.804, 0.655]], 0.007), 0.005);
    insert([[0, 0.334], [0.73, 0.334], [0.828, 0.219], [0.783, 0.177], [0, 0.169]]);
    alloy.line(trace([[0.518, 0.279], [0.718, 0.278], [0.691, 0.215], [0.549, 0.215], [0.518, 0.279]], 0.026), 0.011);
    red.line(trace([[0.603, 0.4], [0.787, 0.403]], 0.018), 0.009);
  }
}

export function createExterior(): Group {
  const materials = finishes();
  const stations = Array.from({ length: 63 }, (_, i) => mix(-halfLength, halfLength, i / 62))
    .filter(z => !axles.some(center => abs(z - center) < archRadius));
  for (const center of axles) {
    for (let i = 0; i <= 24; i++) stations.push(center + archRadius * cos(PI * i / 24));
  }
  stations.sort((a, b) => a - b);

  for (const side of [-1, 1]) {
    const panel = panels(side);
    bodywork(panel, materials, stations);
    cabin(panel, materials);
    doors(panel, materials);
    bumper(panel, materials, 1);
    bumper(panel, materials, -1);
  }
  const exterior = new Group();
  for (const layer of Object.values(materials)) exterior.add(layer.mesh());
  return exterior;
}
