import {
  CanvasTexture, Color, DirectionalLight, DoubleSide, HemisphereLight, Mesh, MeshBasicMaterial,
  MeshStandardMaterial, PerspectiveCamera, PlaneGeometry, Quaternion, Raycaster, Scene,
  Vector2, Vector3, WebGLRenderer, type Group,
} from "three";
import type { ServiceZone } from "@shared/types";
import { zoneIds } from "../../lib/service-map.ts";
import { createExterior } from "./exterior.ts";
import { createMechanics } from "./mechanics.ts";
import type { StageEntrySource } from "../../lib/garage-motion.ts";

const initialYaw = 0.89;
const initialPitch = 0.35;
const minPitch = 0.04;
const maxPitch = 1.52;
const cameraStiffness = 210;
const cameraDamping = 27;
const coastFriction = 4.4;
const coastEpsilon = 0.02;
const coastMaxYaw = 12;
const coastMaxPitch = 6;
const transparencyStiffness = 180;
const transparencyDamping = 25;
const maxSubStep = 1 / 120;
const warmPoolTtlMs = 45_000;
const cameraFov = 22;
const halfView = Math.tan(cameraFov * Math.PI / 360);
const deferredCompileDelayMs = 600;
const cameraPoses = {
  overview: { yaw: 1.17, pitch: 0.18, transparency: 0 },
  // The overhead illustration points nose-up. Look down from behind the trunk.
  diagram: { yaw: Math.PI, pitch: maxPitch, transparency: 0.22 },
};

const profile = [
  [0.76, 2.45, 0.16], [0.92, 1.65, 0], [0.83, 2.25, 0.95], [0.64, 0.69, 1.47],
] as const;

type SpringAxis = {
  value: number;
  velocity: number;
  target: number;
  active: boolean;
};

function createAxis(initial: number): SpringAxis {
  return { value: initial, velocity: 0, target: initial, active: false };
}

function stepAxis(axis: SpringAxis, dt: number, stiffness: number, damping: number, epsilon: number): boolean {
  if (!axis.active) return false;
  let remaining = Math.min(dt, 0.05);
  while (remaining > 0) {
    const step = Math.min(remaining, maxSubStep);
    const accel = -stiffness * (axis.value - axis.target) - damping * axis.velocity;
    axis.velocity += accel * step;
    axis.value += axis.velocity * step;
    remaining -= step;
  }
  if (Math.abs(axis.value - axis.target) < epsilon && Math.abs(axis.velocity) < epsilon * 2.5) {
    axis.value = axis.target;
    axis.velocity = 0;
    axis.active = false;
    return false;
  }
  return true;
}

type CoastAxis = { value: number; velocity: number };

export function stepCoast(
  yaw: CoastAxis,
  pitch: CoastAxis,
  dt: number,
  friction = coastFriction,
  minPitchValue = minPitch,
  maxPitchValue = maxPitch,
): boolean {
  let remaining = Math.max(0, Math.min(dt, 0.05));
  if (remaining <= 0) return false;
  while (remaining > 0) {
    const step = Math.min(remaining, maxSubStep);
    const decay = Math.exp(-friction * step);
    yaw.value += yaw.velocity * step;
    yaw.velocity *= decay;
    pitch.value += pitch.velocity * step;
    pitch.velocity *= decay;
    if (pitch.value < minPitchValue) {
      pitch.value = minPitchValue;
      pitch.velocity = 0;
    } else if (pitch.value > maxPitchValue) {
      pitch.value = maxPitchValue;
      pitch.velocity = 0;
    }
    remaining -= step;
  }
  return Math.abs(yaw.velocity) > coastEpsilon || Math.abs(pitch.velocity) > coastEpsilon;
}

function shortestAngle(delta: number): number {
  return Math.atan2(Math.sin(delta), Math.cos(delta));
}

function studio(style: CSSStyleDeclaration) {
  const white = style.getPropertyValue("--n-0").trim();
  const scene = new Scene();
  const key = new DirectionalLight(white, 2.6);
  key.position.set(4, 6, 3);
  const rim = new DirectionalLight(style.getPropertyValue("--n-300").trim(), 2.8);
  rim.position.set(-5, 2, -4);
  const fill = new DirectionalLight(white, 1.2);
  fill.position.set(-3, 1, 6);
  scene.add(new HemisphereLight(white, style.getPropertyValue("--n-400").trim(), 1.3), key, rim, fill);
  return scene;
}

function contactShadow(style: CSSStyleDeclaration) {
  const image = document.createElement("canvas");
  image.width = image.height = 128;
  const ctx = image.getContext("2d")!;
  const gradient = ctx.createRadialGradient(64, 64, 20, 64, 64, 64);
  gradient.addColorStop(0, style.getPropertyValue("--stage-shadow"));
  gradient.addColorStop(0.5, style.getPropertyValue("--stage-shadow-mid"));
  gradient.addColorStop(1, "transparent");
  ctx.fillStyle = gradient;
  ctx.fillRect(0, 0, 128, 128);
  const shadow = new Mesh(
    new PlaneGeometry(2.6, 5.5),
    new MeshBasicMaterial({ map: new CanvasTexture(image), transparent: true, depthWrite: false }),
  );
  shadow.rotation.x = -Math.PI / 2;
  shadow.position.y = -0.015;
  shadow.renderOrder = -1;
  return shadow;
}

function outerSurface(body: Group) {
  const mask = body.clone();
  const depth = new MeshBasicMaterial({ side: DoubleSide, transparent: true, colorWrite: false });
  depth.forceSinglePass = true;
  mask.traverse((object) => {
    if (object instanceof Mesh) object.material = depth;
  });
  mask.renderOrder = 1;
  body.renderOrder = 2;
  body.traverse((object) => {
    if (!(object instanceof Mesh) || !(object.material instanceof MeshStandardMaterial)) return;
    object.material.onBeforeCompile = (shader) => {
      shader.fragmentShader = shader.fragmentShader.replace("#include <opaque_fragment>", `
        vec3 viewDir = normalize(vViewPosition);
        float fresnel = pow(max(1.0 - abs(dot(normal, viewDir)), 0.0), 2.0);
        float edge = fresnel * 4.0 * opacity * (1.0 - opacity);
        // A strip softbox reflected across the panels without an environment texture.
        float strip = 1.0 - smoothstep(0.0, 0.13, abs(reflect(-viewDir, normal).y - 0.48));
        outgoingLight += vec3(0.49) * (1.45 * edge + 0.32 * strip);
        diffuseColor.a = min(1.0, diffuseColor.a + 0.78 * edge);
        #include <opaque_fragment>
      `);
    };
  });
  return { mask, depth };
}

interface ZonePart {
  zone: ServiceZone;
  group: Group;
  update(selected: ServiceZone, transparency: number): void;
}

function inspectZone(zone: ServiceZone, group: Group, highlight: Color): ZonePart {
  const materials = new Set<MeshStandardMaterial>();
  group.traverse((object) => {
    if (!(object instanceof Mesh)) return;
    for (const material of [object.material].flat()) {
      if (material instanceof MeshStandardMaterial) materials.add(material);
    }
  });
  const originals = Array.from(materials, (material) => ({
    material, color: material.color.clone(), emissive: material.emissive.clone(),
  }));
  return {
    zone,
    group,
    update(selected: ServiceZone, transparency: number) {
      const behindWheel = selected === "brakes" || selected === "front" || selected === "rear";
      let opacity = 1;
      if (zone === "body") opacity = 1 - transparency;
      if (zone === "wheels" && behindWheel) opacity = Math.max(0.2, 1 - transparency);
      group.visible = opacity > 0;
      for (const { material, color, emissive } of originals) {
        if (material.transparent !== (opacity < 1)) {
          material.transparent = opacity < 1;
          material.needsUpdate = true;
        }
        material.depthWrite = !material.transparent;
        material.forceSinglePass = true;
        material.opacity = zone === "body" && material.emissiveIntensity > 0 ? Math.sqrt(opacity) : opacity;
        if (zone === selected && zone !== "body") {
          material.color.copy(highlight);
          material.emissive.copy(highlight).multiplyScalar(0.35);
        } else {
          material.color.copy(color);
          material.emissive.copy(emissive);
        }
      }
    },
  };
}

export type StageController = ReturnType<typeof createStage>;

// Yield to a macrotask after the next paint so renderer setup, geometry building
// and shader compilation never run in one blocking task on iOS WebKit.
function yieldToMain(): Promise<void> {
  return new Promise<void>((resolve) => {
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      window.clearTimeout(fallback);
      resolve();
    };
    const fallback = window.setTimeout(finish, 60);
    if (document.visibilityState === "visible") {
      window.requestAnimationFrame(() => window.setTimeout(finish, 0));
    } else {
      window.setTimeout(finish, 0);
    }
  });
}

function yieldTask(): Promise<void> {
  return new Promise<void>((resolve) => {
    window.setTimeout(resolve, 0);
  });
}

export function createStage(canvas: HTMLCanvasElement, initialOnUnavailable: () => void) {
  let onUnavailableHandler = initialOnUnavailable;
  const reduced = window.matchMedia("(prefers-reduced-motion: reduce)");
  const yawSpring = createAxis(initialYaw);
  const pitchSpring = createAxis(initialPitch);
  const transparencySpring = createAxis(0);
  const target = new Vector3(0, 0.51, 0);
  const raycaster = new Raycaster();
  const rotation = new Quaternion();
  const point = new Vector3();
  const corners = profile.flatMap(([width, length, height]) =>
    [-1, 1].flatMap(side => [-1, 1].map(end =>
      new Vector3(side * width, height, end * length).sub(target))));

  let renderer: WebGLRenderer | null = null;
  let scene: Scene | null = null;
  let camera: PerspectiveCamera | null = null;
  let shadow: Mesh<PlaneGeometry, MeshBasicMaterial> | null = null;
  let mask: Group | null = null;
  let depth: MeshBasicMaterial | null = null;
  let groups: Record<ServiceZone, Group> | null = null;
  let parts: ZonePart[] | null = null;

  let frame = 0;
  let lastFrameTime: number | null = null;
  let coasting = false;
  let rendered = false;
  let currentZone: ServiceZone = "engine";
  let lastAppliedZone: ServiceZone | null = null;
  let lastAppliedTransparency = -1;
  let failed = false;
  let disposed = false;
  let paused = false;
  let contextLost = false;
  let contextLostTimer: number | null = null;
  let compiling = false;
  let ready = false;
  let pausedAt = -Infinity;
  let deferredTimer: number | null = null;
  let backgroundToken = 0;
  let backgroundActive = false;

  function clearContextLostTimer() {
    if (contextLostTimer !== null) {
      window.clearTimeout(contextLostTimer);
      contextLostTimer = null;
    }
  }

  function armContextLostFallback() {
    if (!contextLost || disposed || failed || paused || document.hidden || contextLostTimer !== null) return;
    contextLostTimer = window.setTimeout(() => {
      contextLostTimer = null;
      if (contextLost && !disposed && !failed && !paused && !document.hidden) unavailable();
    }, 5000);
  }

  function unavailable() {
    if (failed) return;
    failed = true;
    contextLost = false;
    clearContextLostTimer();
    cancelAnimationFrame(frame);
    frame = 0;
    backgroundToken += 1;
    backgroundActive = false;
    compiling = false;
    if (deferredTimer !== null) {
      window.clearTimeout(deferredTimer);
      deferredTimer = null;
    }
    onUnavailableHandler();
  }

  function cancelBackgroundCompile() {
    backgroundToken += 1;
    if (deferredTimer !== null) {
      window.clearTimeout(deferredTimer);
      deferredTimer = null;
    }
    if (!backgroundActive) return;
    backgroundActive = false;
    compiling = false;
    if (!disposed && !failed && ready) {
      lastAppliedZone = null;
      lastAppliedTransparency = -1;
      applyZoneMaterials();
    }
  }

  function compileTargets(): Array<Group | Mesh> {
    const targets: Array<Group | Mesh> = [];
    if (parts) targets.push(...parts.map((part) => part.group));
    if (mask) targets.push(mask);
    if (shadow) targets.push(shadow);
    return targets;
  }

  function warmupTargets(): Array<Group | Mesh> {
    const targets: Array<Group | Mesh> = [];
    if (groups) targets.push(groups.body, groups.wheels);
    if (mask) targets.push(mask);
    return targets;
  }

  async function compileTarget(target: Group | Mesh): Promise<boolean> {
    if (!renderer || !camera || !scene || contextLost) return false;
    try {
      if (renderer.extensions.has("KHR_parallel_shader_compile")) {
        await renderer.compileAsync(target as unknown as Scene, camera, scene);
      } else {
        renderer.compile(target as unknown as Scene, camera, scene);
      }
      return !failed && !disposed && !contextLost;
    } catch {
      if (!contextLost) unavailable();
      return false;
    }
  }

  function applyZoneMaterials() {
    if (!mask || !parts) return;
    const t = Math.max(0, Math.min(1, transparencySpring.value));
    if (lastAppliedZone === currentZone && Math.abs(lastAppliedTransparency - t) < 0.0005) return;
    mask.visible = t > 0 && t < 1;
    for (const part of parts) part.update(currentZone, t);
    lastAppliedZone = currentZone;
    lastAppliedTransparency = t;
  }

  function stepSprings(now: number): boolean {
    if (reduced.matches) {
      coasting = false;
      yawSpring.value = yawSpring.target;
      yawSpring.velocity = 0;
      yawSpring.active = false;
      pitchSpring.value = pitchSpring.target;
      pitchSpring.velocity = 0;
      pitchSpring.active = false;
      transparencySpring.value = transparencySpring.target;
      transparencySpring.velocity = 0;
      transparencySpring.active = false;
      lastFrameTime = null;
      return false;
    }

    if (lastFrameTime === null) {
      lastFrameTime = now;
      return yawSpring.active || pitchSpring.active || transparencySpring.active || coasting;
    }
    const dt = Math.max(0.001, (now - lastFrameTime) / 1000);
    lastFrameTime = now;
    let coastMoving = false;
    if (coasting) {
      coastMoving = stepCoast(yawSpring, pitchSpring, dt);
      yawSpring.target = yawSpring.value;
      pitchSpring.target = pitchSpring.value;
      if (!coastMoving) {
        coasting = false;
        yawSpring.velocity = 0;
        pitchSpring.velocity = 0;
      }
    }
    const yawMoving = stepAxis(yawSpring, dt, cameraStiffness, cameraDamping, 0.0015);
    const pitchMoving = stepAxis(pitchSpring, dt, cameraStiffness, cameraDamping, 0.0015);
    pitchSpring.value = Math.max(minPitch, Math.min(maxPitch, pitchSpring.value));
    const transMoving = stepAxis(transparencySpring, dt, transparencyStiffness, transparencyDamping, 0.002);
    transparencySpring.value = Math.max(0, Math.min(1, transparencySpring.value));
    if (!yawMoving && !pitchMoving && !transMoving && !coastMoving) {
      lastFrameTime = null;
      return false;
    }
    return true;
  }

  function render(now: number) {
    frame = 0;
    if (!ready || failed || paused || contextLost || compiling || disposed || !renderer || !scene || !camera) return;
    const keepAnimating = stepSprings(now);
    applyZoneMaterials();
    const yaw = yawSpring.value;
    const pitch = pitchSpring.value;
    camera.position.setFromSphericalCoords(1, Math.PI / 2 - pitch, yaw);
    camera.position.add(target);
    camera.lookAt(target);
    rotation.copy(camera.quaternion).invert();
    let distance = 0;
    for (const corner of corners) {
      point.copy(corner).applyQuaternion(rotation);
      const size = Math.max(Math.abs(point.x) / camera.aspect, Math.abs(point.y));
      distance = Math.max(distance, point.z + 1.07 * size / halfView);
    }
    camera.position.setFromSphericalCoords(distance, Math.PI / 2 - pitch, yaw).add(target);
    try {
      renderer.render(scene, camera);
      rendered = true;
    } catch {
      unavailable();
      return;
    }
    if (keepAnimating) redraw();
    else scheduleDeferredCompile();
  }

  function redraw() {
    if (ready && !frame && !failed && !paused && !contextLost && !compiling && !disposed && !document.hidden) {
      frame = requestAnimationFrame(render);
    }
  }

  let warmupDone = false;

  function scheduleDeferredCompile() {
    if (!ready || disposed || failed || paused || contextLost || document.hidden || backgroundActive || warmupDone) return;
    if (deferredTimer !== null) window.clearTimeout(deferredTimer);
    deferredTimer = window.setTimeout(() => {
      deferredTimer = null;
      if (disposed || failed || paused || contextLost || document.hidden || !ready || warmupDone) return;
      void runBackgroundCompile();
    }, deferredCompileDelayMs);
  }

  // Warm the alternate opaque/transparent shader variants after the first frame
  // settles, one transparency-toggling group per task, without blocking the open transition.
  async function runBackgroundCompile() {
    if (disposed || failed || paused || contextLost || document.hidden || !ready || backgroundActive || warmupDone || !renderer || !camera || !scene || !parts || !mask) return;
    const token = ++backgroundToken;
    backgroundActive = true;
    compiling = true;
    try {
      const dynamicParts = parts.filter((part) => part.zone === "body" || part.zone === "wheels");
      for (const amount of [0, 0.76]) {
        if (token !== backgroundToken || disposed || failed || paused || contextLost || document.hidden) return;
        mask.visible = amount > 0 && amount < 1;
        for (const part of dynamicParts) part.update("brakes", amount);
        lastAppliedZone = "brakes";
        lastAppliedTransparency = amount;
        await yieldToMain();
        for (const target of warmupTargets()) {
          if (token !== backgroundToken || disposed || failed || paused || contextLost || document.hidden) return;
          if (!await compileTarget(target)) return;
          if (token !== backgroundToken || disposed || failed || paused || contextLost || document.hidden) return;
          await yieldTask();
        }
      }
      if (token !== backgroundToken || disposed || failed || paused || contextLost || document.hidden) return;
      warmupDone = true;
    } finally {
      if (token === backgroundToken) {
        backgroundActive = false;
        compiling = false;
        if (!disposed && !failed && ready) {
          lastAppliedZone = null;
          lastAppliedTransparency = -1;
          applyZoneMaterials();
          if (!paused && !contextLost && !document.hidden) redraw();
        }
      }
    }
  }

  let bufferWidth = 0;
  let bufferHeight = 0;
  function resize() {
    if (!ready || failed || paused || contextLost || disposed || !renderer || !camera) return;
    const { clientWidth: width, clientHeight: height } = canvas;
    if (!width || !height || (width === bufferWidth && height === bufferHeight)) return;
    cancelBackgroundCompile();
    bufferWidth = width;
    bufferHeight = height;
    camera.aspect = width / height;
    camera.updateProjectionMatrix();
    // Bound fill rate on high-DPI screens even when the garage spans two columns.
    const ratio = Math.min(window.devicePixelRatio, 2, Math.sqrt(460_000 / (width * height)));
    renderer.setDrawingBufferSize(width, height, ratio);
    redraw();
  }

  function handleContextLost(event: Event) {
    event.preventDefault();
    if (disposed || failed) return;
    contextLost = true;
    cancelBackgroundCompile();
    if (frame) {
      cancelAnimationFrame(frame);
      frame = 0;
    }
    lastFrameTime = null;
    armContextLostFallback();
  }

  function handleContextRestored() {
    if (disposed || failed || !contextLost) return;
    contextLost = false;
    clearContextLostTimer();
    warmupDone = false;
    lastAppliedZone = null;
    lastAppliedTransparency = -1;
    bufferWidth = 0;
    bufferHeight = 0;
    if (shadow?.material.map) shadow.material.map.needsUpdate = true;
    if (ready && !paused) {
      syncTheme();
      resize();
      redraw();
    }
  }

  function handleVisibilityChange() {
    if (disposed || failed) return;
    if (document.hidden) {
      cancelBackgroundCompile();
      clearContextLostTimer();
      if (frame) {
        cancelAnimationFrame(frame);
        frame = 0;
      }
      lastFrameTime = null;
    } else if (contextLost) {
      armContextLostFallback();
    } else if (ready && !paused) {
      redraw();
    }
  }

  canvas.addEventListener("webglcontextlost", handleContextLost);
  canvas.addEventListener("webglcontextrestored", handleContextRestored);
  document.addEventListener("visibilitychange", handleVisibilityChange);
  const highlight = new Color();
  function syncTheme() {
    const style = getComputedStyle(document.documentElement);
    renderer?.setClearColor(style.getPropertyValue("--bg").trim(), 0);
    highlight.setStyle(style.getPropertyValue("--ink-1").trim());
    lastAppliedZone = null;
    redraw();
  }

  const themeObserver = new MutationObserver(syncTheme);
  const observer = new ResizeObserver(resize);
  observer.observe(canvas);

  async function initialize() {
    await yieldToMain();
    if (disposed || failed) return;

    let nextRenderer: WebGLRenderer;
    try {
      nextRenderer = new WebGLRenderer({ canvas, alpha: true, antialias: true });
    } catch {
      unavailable();
      return;
    }
    renderer = nextRenderer;
    renderer.debug.onShaderError = () => {
      if (!contextLost) unavailable();
    };
    await yieldToMain();
    if (disposed || failed) return;

    syncTheme();
    themeObserver.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
    const style = getComputedStyle(document.documentElement);
    scene = studio(style);
    shadow = contactShadow(style);
    scene.add(shadow);
    camera = new PerspectiveCamera(cameraFov, 1, 0.1, 40);
    await yieldToMain();
    if (disposed || failed) return;

    const mechanics = createMechanics();
    for (const group of Object.values(mechanics)) scene.add(group);
    await yieldToMain();
    if (disposed || failed) return;

    const body = createExterior();
    const outer = outerSurface(body);
    mask = outer.mask;
    depth = outer.depth;
    scene.add(mask);
    groups = { ...mechanics, body };
    parts = zoneIds.map((zone) => inspectZone(zone, groups![zone], highlight));
    scene.add(...Object.values(groups));
    await yieldToMain();
    if (disposed || failed) return;

    applyZoneMaterials();
    for (const target of compileTargets()) {
      if (disposed || failed) return;
      if (contextLost) {
        ready = true;
        return;
      }
      if (!await compileTarget(target)) {
        if (contextLost && !disposed && !failed) ready = true;
        return;
      }
      if (disposed || failed) return;
      await yieldTask();
    }
    if (disposed || failed) return;

    ready = true;
    if (!paused && !contextLost) {
      resize();
      if (frame) {
        cancelAnimationFrame(frame);
        frame = 0;
      }
      render(performance.now());
    }
  }

  const initTask = initialize().catch(() => {
    unavailable();
  });

  return {
    setOnUnavailable(handler: () => void) {
      onUnavailableHandler = handler;
    },
    isFailed() {
      return failed;
    },
    enter(fromView: StageEntrySource, selected: ServiceZone, amount: number) {
      cancelBackgroundCompile();
      coasting = false;
      currentZone = selected;
      const targetTransparency = Math.max(0, Math.min(1, amount / 100));
      lastFrameTime = null;

      const immediate = reduced.matches || fromView === "custom";
      const redirect = !immediate && performance.now() - pausedAt < 320 &&
        (yawSpring.active || pitchSpring.active || transparencySpring.active);
      const pose = fromView === "overview" ? cameraPoses.overview :
        fromView === "diagram" ? cameraPoses.diagram :
        { yaw: initialYaw, pitch: initialPitch, transparency: 0.32 };
      const axes: [SpringAxis, number, number][] = [
        [yawSpring, initialYaw, initialYaw + shortestAngle(pose.yaw - initialYaw)],
        [pitchSpring, initialPitch, pose.pitch],
        [transparencySpring, targetTransparency, Math.min(pose.transparency, targetTransparency)],
      ];

      for (const [axis, target, source] of axes) {
        if (!redirect) {
          axis.value = immediate ? target : source;
          axis.velocity = 0;
        }
        axis.target = target;
        axis.active = Math.abs(axis.value - target) > 0.0015 || Math.abs(axis.velocity) > 0.003;
      }
      redraw();
    },
    update(selected: ServiceZone, amount: number, immediate = false) {
      cancelBackgroundCompile();
      currentZone = selected;
      const nextTransparency = Math.max(0, Math.min(1, amount / 100));
      if (immediate || reduced.matches) {
        transparencySpring.value = nextTransparency;
        transparencySpring.target = nextTransparency;
        transparencySpring.velocity = 0;
        transparencySpring.active = false;
      } else {
        transparencySpring.target = nextTransparency;
        transparencySpring.active = Math.abs(transparencySpring.value - nextTransparency) > 0.002 ||
          Math.abs(transparencySpring.velocity) > 0.005;
        if (transparencySpring.active && lastFrameTime === null) {
          lastFrameTime = performance.now();
        }
      }
      redraw();
    },
    rotate(dx: number, dy: number) {
      cancelBackgroundCompile();
      coasting = false;
      yawSpring.active = false;
      yawSpring.velocity = 0;
      yawSpring.value -= dx;
      yawSpring.target = yawSpring.value;
      pitchSpring.active = false;
      pitchSpring.velocity = 0;
      pitchSpring.value = Math.max(minPitch, Math.min(maxPitch, pitchSpring.value + dy));
      pitchSpring.target = pitchSpring.value;
      redraw();
    },
    coast(vx: number, vy: number) {
      if (reduced.matches || !Number.isFinite(vx) || !Number.isFinite(vy)) return;
      cancelBackgroundCompile();
      const yawVelocity = Math.max(-coastMaxYaw, Math.min(coastMaxYaw, vx));
      const pitchVelocity = Math.max(-coastMaxPitch, Math.min(coastMaxPitch, vy));
      yawSpring.active = false;
      yawSpring.velocity = yawVelocity;
      yawSpring.target = yawSpring.value;
      pitchSpring.active = false;
      pitchSpring.velocity = pitchVelocity;
      pitchSpring.target = pitchSpring.value;
      coasting = Math.abs(yawVelocity) > coastEpsilon || Math.abs(pitchVelocity) > coastEpsilon;
      if (!coasting) {
        yawSpring.velocity = 0;
        pitchSpring.velocity = 0;
        return;
      }
      lastFrameTime = null;
      redraw();
    },
    reset() {
      cancelBackgroundCompile();
      coasting = false;
      yawSpring.velocity = 0;
      pitchSpring.velocity = 0;
      const delta = shortestAngle(yawSpring.value - initialYaw);
      if (Math.abs(delta) < 0.001 && Math.abs(pitchSpring.value - initialPitch) < 0.001) {
        yawSpring.active = false;
        pitchSpring.active = false;
        return;
      }
      if (reduced.matches) {
        yawSpring.value = yawSpring.target = initialYaw;
        yawSpring.velocity = 0;
        yawSpring.active = false;
        pitchSpring.value = pitchSpring.target = initialPitch;
        pitchSpring.velocity = 0;
        pitchSpring.active = false;
      } else {
        yawSpring.value = initialYaw + delta;
        yawSpring.target = initialYaw;
        yawSpring.active = true;
        pitchSpring.target = initialPitch;
        pitchSpring.active = true;
        if (lastFrameTime === null) lastFrameTime = performance.now();
      }
      redraw();
    },
    pause() {
      cancelBackgroundCompile();
      coasting = false;
      clearContextLostTimer();
      if (!paused) pausedAt = performance.now();
      paused = true;
      lastFrameTime = null;
      if (frame) {
        cancelAnimationFrame(frame);
        frame = 0;
      }
    },
    resume() {
      cancelBackgroundCompile();
      if (paused) {
        paused = false;
        lastFrameTime = null;
      }
      if (contextLost) {
        armContextLostFallback();
        return;
      }
      resize();
      redraw();
    },
    renderNow() {
      if (failed || paused || contextLost || disposed) return;
      if (!ready) return;
      cancelBackgroundCompile();
      resize();
      if (frame) {
        cancelAnimationFrame(frame);
        frame = 0;
      }
      render(performance.now());
    },
    async prewarm() {
      await initTask;
    },
    pick(x: number, y: number) {
      if (!ready || failed || contextLost || !camera || !parts) return;
      // The first tap can precede the initial RAF on a busy mobile device.
      if (frame && !rendered) {
        cancelAnimationFrame(frame);
        frame = 0;
        render(performance.now());
      }
      const bounds = canvas.getBoundingClientRect();
      if (failed || !bounds.width || !bounds.height) return;
      const pointer = new Vector2(
        ((x - bounds.left) / bounds.width) * 2 - 1,
        1 - ((y - bounds.top) / bounds.height) * 2,
      );
      raycaster.setFromCamera(pointer, camera);
      const hits = parts.flatMap(({ zone, group }) => {
        const hit = group.visible && raycaster.intersectObject(group)[0];
        return hit ? [{ zone, distance: hit.distance }] : [];
      }).sort((a, b) => a.distance - b.distance);
      if (transparencySpring.target <= 0.45) return hits[0]?.zone;
      const part = hits.find((hit) => hit.zone !== "body");
      if (part?.zone === "wheels" && hits.some((hit) =>
        hit.zone === "brakes" && hit.distance - part.distance < 0.4)) return "brakes";
      return part?.zone ?? hits[0]?.zone;
    },
    dispose() {
      disposed = true;
      failed = true;
      paused = true;
      clearContextLostTimer();
      backgroundToken += 1;
      backgroundActive = false;
      compiling = false;
      if (deferredTimer !== null) {
        window.clearTimeout(deferredTimer);
        deferredTimer = null;
      }
      cancelAnimationFrame(frame);
      frame = 0;
      themeObserver.disconnect();
      observer.disconnect();
      canvas.removeEventListener("webglcontextlost", handleContextLost);
      canvas.removeEventListener("webglcontextrestored", handleContextRestored);
      document.removeEventListener("visibilitychange", handleVisibilityChange);
      if (scene) {
        shadow?.material.map?.dispose();
        // The depth mask shares the body geometries. Dispose them only once.
        mask?.removeFromParent();
        depth?.dispose();
        scene.traverse((object) => {
          if (!(object instanceof Mesh)) return;
          object.geometry.dispose();
          for (const material of [object.material].flat()) material.dispose();
        });
      }
      if (renderer) {
        renderer.dispose();
        if (!contextLost && !canvas.isConnected && !renderer.getContext().isContextLost()) renderer.forceContextLoss();
      }
      renderer = null;
      scene = null;
      camera = null;
      shadow = null;
      mask = null;
      depth = null;
      groups = null;
      parts = null;
    },
  };
}

type StageEntry = { canvas: HTMLCanvasElement; stage: StageController };
let pooled: (StageEntry & { evictTimer: number }) | null = null;
let checkedOut = 0;
let warming: Promise<void> | undefined;
let pageHideBound = false;

function clearPool() {
  if (!pooled) return;
  const entry = pooled;
  pooled = null;
  window.clearTimeout(entry.evictTimer);
  entry.stage.dispose();
}

function bindPageHide() {
  if (pageHideBound) return;
  pageHideBound = true;
  window.addEventListener("pagehide", clearPool);
}

function newStage(onUnavailable: () => void): StageEntry {
  const canvas = document.createElement("canvas");
  canvas.tabIndex = 0;
  canvas.setAttribute("role", "group");
  canvas.setAttribute("aria-label", "Модель BMW. Вращайте жестом или стрелками. Нажмите Home для сброса.");
  return { canvas, stage: createStage(canvas, onUnavailable) };
}

function park(entry: StageEntry) {
  clearPool();
  entry.stage.pause();
  const evict = () => {
    if (pooled?.stage === entry.stage) clearPool();
  };
  entry.stage.setOnUnavailable(evict);
  pooled = { ...entry, evictTimer: window.setTimeout(evict, warmPoolTtlMs) };
}

export function prewarmStage() {
  if (warming) return warming;
  if (pooled || checkedOut || document.visibilityState === "hidden") return;
  bindPageHide();
  try {
    const entry = newStage(() => {});
    park(entry);
    warming = entry.stage.prewarm().finally(() => { warming = undefined; });
    return warming;
  } catch {
    // Mounting the live stage handles unavailable WebGL.
  }
}

export function acquireStage(onUnavailable: () => void): StageEntry {
  bindPageHide();
  if (pooled && !pooled.stage.isFailed()) {
    const entry = pooled;
    pooled = null;
    window.clearTimeout(entry.evictTimer);
    entry.stage.setOnUnavailable(onUnavailable);
    checkedOut += 1;
    return entry;
  }
  clearPool();
  const entry = newStage(onUnavailable);
  checkedOut += 1;
  return entry;
}

export function releaseStage(entry: StageEntry): void {
  checkedOut -= 1;
  entry.canvas.remove();
  if (entry.stage.isFailed()) entry.stage.dispose();
  else park(entry);
}
