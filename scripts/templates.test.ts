import { strict as assert } from "node:assert";
import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const cwd = fileURLToPath(new URL("../deploy/templates/", import.meta.url));
const values = {
  CHECKIN_VERSION: "1.2.3",
  LOCAL_LOGIN_KEY: randomBytes(32).toString("hex"),
  CHECKIN_DOMAIN: "garage.example.org",
  CHECKIN_STATE: "/var/lib/checkin-template-test",
};

interface ComposePort {
  host_ip: string;
  published: string;
  protocol: string;
}

interface ComposeServiceVolume {
  type: string;
  source: string;
  target: string;
  read_only?: boolean;
  bind?: { create_host_path?: boolean };
}

interface ComposeNamedVolume {
  name: string;
}

interface ComposeService {
  image: string;
  user: string;
  cap_drop: string[];
  environment: Record<string, string | undefined>;
  volumes: ComposeServiceVolume[];
  ports: ComposePort[];
  healthcheck: { test: string[] };
  network_mode: string;
}

interface ComposeConfig {
  name: string;
  volumes: Record<string, ComposeNamedVolume>;
  services: Record<string, ComposeService>;
}

function config(name: string): ComposeConfig;
function config(name: string, missing: string): undefined;
function config(name: string, missing = ""): ComposeConfig | undefined {
  const env: Record<string, string | undefined> = {
    PATH: process.env.PATH, HOME: process.env.HOME, COMPOSE_ANSI: "never", ...values,
  };
  if (missing) delete env[missing];
  const result = spawnSync("docker", [
    "compose", "--env-file", "/dev/null", "-f", name + ".yaml", "config", "--format", "json",
  ], {
    cwd, encoding: "utf8", env,
  });
  assert.ifError(result.error);
  if (missing) {
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, new RegExp(missing));
    return;
  }
  assert.equal(result.status, 0, result.stderr);
  return JSON.parse(result.stdout) as ComposeConfig;
}

test("upgrades reuse the original Compose project and data volumes", (t) => {
  const parent = mkdtempSync(join(tmpdir(), "checkin-upgrade-"));
  t.after(() => rmSync(parent, { recursive: true, force: true }));
  const root = join(parent, "garage-home");
  mkdirSync(join(root, "deploy"), { recursive: true });
  writeFileSync(join(root, ".env"), "CHECKIN_TEST_MARKER=from-root\n");
  for (const file of ["docker-compose.yml", "deploy/compose.postgres.yaml", "deploy/compose.split.yaml"]) {
    copyFileSync(new URL("../" + file, import.meta.url), join(root, file));
  }
  for (const overlay of ["postgres", "split"]) {
    const result = spawnSync("docker", [
      "compose", "-f", "docker-compose.yml", "-f", `deploy/compose.${overlay}.yaml`, "config", "--format", "json",
    ], { cwd: root, encoding: "utf8", env: { PATH: process.env.PATH, HOME: process.env.HOME, POSTGRES_PASSWORD: "fixture" } });
    assert.equal(result.status, 0, result.stderr);
    const { name, volumes, services } = JSON.parse(result.stdout) as ComposeConfig;
    assert.equal(name, "garage-home");
    assert.equal(volumes.garage.name, "garage-home_garage");
    if (overlay === "postgres") assert.equal(volumes.postgres_data.name, "garage-home_postgres_data");
    for (const role of overlay === "split" ? ["app", "worker", "bot", "migrate"] : ["app"]) {
      assert.equal(services[role].environment.CHECKIN_TEST_MARKER, "from-root");
    }
  }
});

for (const name of ["nas", "https"]) {
  test(`${name} template requires a personal key, a pinned version and deployment settings`, () => {
    const { services: { app } } = config(name);
    assert.equal(app.image, "ghcr.io/dadg-tech/checkin:1.2.3");
    assert.equal(app.user, "10001:10001");
    assert.deepEqual(app.cap_drop, ["ALL"]);
    assert.ok(app.environment.LOCAL_LOGIN_KEY === values.LOCAL_LOGIN_KEY);
    assert.equal(app.environment.COOKIE_SECURE, "1");
    assert.equal(app.environment.DEV_ALLOW_BYPASS, "0");
    assert.equal(app.environment.DATA_DIR, "/state/garage");
    assert.equal(app.volumes[0].target, "/state");
    assert.equal(app.healthcheck.test.at(-1), "http://127.0.0.1:8080/api/v1/health");
    for (const field of ["LOCAL_LOGIN_KEY", "CHECKIN_VERSION", name === "nas" ? "CHECKIN_STATE" : "CHECKIN_DOMAIN"]) {
      config(name, field);
    }
  });
}

test("NAS keeps state on a pre-existing local disk and listens only on loopback", () => {
  const { services: { app } } = config("nas");
  assert.equal(app.ports.length, 1);
  assert.equal(app.ports[0].host_ip, "127.0.0.1");
  assert.equal(app.ports[0].published, "8080");
  assert.equal(app.volumes[0].type, "bind");
  assert.equal(app.volumes[0].source, values.CHECKIN_STATE);
  assert.ok(!app.volumes[0].bind?.create_host_path);
});

test("only Caddy publishes ports and it never receives the sign-in key", () => {
  const { services: { app, caddy }, volumes } = config("https");
  assert.equal(app.ports, undefined);
  assert.equal(app.network_mode, "service:caddy");
  assert.equal(app.environment.ADDR, "127.0.0.1:8080");
  assert.equal(app.environment.APP_PUBLIC_URL, "https://" + values.CHECKIN_DOMAIN);
  assert.equal(app.volumes[0].source, "garage");
  assert.ok(volumes.garage && volumes.certificates);
  assert.deepEqual(caddy.environment, { CHECKIN_DOMAIN: values.CHECKIN_DOMAIN });
  assert.deepEqual(caddy.ports.map(p => p.published + "/" + p.protocol).sort(), ["443/tcp", "443/udp", "80/tcp"]);
  const file = caddy.volumes.find(v => v.target === "/etc/caddy/Caddyfile");
  assert.ok(file);
  assert.ok(file.read_only);
  const proxy = readFileSync(file.source, "utf8");
  assert.match(proxy, /reverse_proxy 127\.0\.0\.1:8080/);
  assert.match(proxy, /respond @internal 404/);
  assert.ok(readFileSync(new URL("../deploy/selfhost/compose.yaml", import.meta.url), "utf8").includes("image: " + caddy.image));
});
