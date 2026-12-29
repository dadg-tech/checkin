import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { copyFileSync, existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";

function fixture(t: TestContext) {
  const cwd = mkdtempSync(join(tmpdir(), "checkin-preflight-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  mkdirSync(join(cwd, "scripts"));
  copyFileSync(new URL("install.sh", import.meta.url), join(cwd, "scripts/install.sh"));
  writeFileSync(join(cwd, "docker"), `#!/bin/sh
case "$*" in
  "compose version --short") echo "$COMPOSE" ;;
  "version --format {{.Server.Version}}") echo "$ENGINE" ;;
  *"config --format json") echo "$CONFIG" ;;
  *" up "*) echo "$*" > started; if [ "$4" = "-f" ]; then cat >> started; fi ;;
  *) exit 91 ;;
esac
`, { mode: 0o700 });
  const envFile = join(cwd, ".env");
  const started = join(cwd, "started");
  function run(environment: Record<string, string | undefined>, args: string[] = [], versions: Record<string, string> = {}) {
    const result = spawnSync("bash", ["scripts/install.sh", ...args], {
      cwd, encoding: "utf8", env: {
        PATH: cwd + ":" + (process.env.PATH ?? ""),
        ENGINE: "28.0.1", COMPOSE: "2.24.0", ...versions,
        CONFIG: JSON.stringify({ services: { app: { environment } }, volumes: { garage: { name: "original_garage" } } }),
      },
    });
    return { status: result.status, output: result.stdout + result.stderr };
  }
  return { envFile, started, run };
}

test("preflight never starts services or creates credentials", (t) => {
  const { run, envFile, started } = fixture(t);
  assert.notEqual(run({}, ["--check"]).status, 0);
  assert.equal(existsSync(envFile), false);
  writeFileSync(envFile, "# unchanged");
  const key = randomBytes(32).toString("hex");
  const result = run({ LOCAL_LOGIN_KEY: key }, ["--check"], { COMPOSE: "v5.6.1" });
  assert.equal(result.status, 0, result.output);
  assert.match(result.output, /original_garage.*personal key/);
  assert.ok(!result.output.includes(key));
  assert.equal(readFileSync(envFile, "utf8"), "# unchanged");
  assert.equal(existsSync(started), false);
});

test("unsupported platforms and unusable authentication fail before launch", (t) => {
  const { run, envFile, started } = fixture(t);
  writeFileSync(envFile, "");
  const local = { LOCAL_LOGIN_KEY: randomBytes(32).toString("hex") };
  for (const config of [{ ...local, COOKIE_SECURE: "TrUe" },
    { OWNER_TELEGRAM_ID: "1", TELEGRAM_BOT_TOKEN: "stub", COOKIE_SECURE: "TrUe" }, {}, { LOCAL_LOGIN_KEY: "short" }, { ...local, COOKIE_SECURE: "0" },
    { ...local, OWNER_TELEGRAM_ID: "1" }, { TELEGRAM_BOT_TOKEN: "stub" }]) {
    const result = run(config);
    assert.notEqual(result.status, 0);
    assert.ok(!result.output.includes(local.LOCAL_LOGIN_KEY));
  }
  assert.notEqual(run(local, [], { COMPOSE: "2.23.9" }).status, 0);
  assert.notEqual(run(local, ["--source"], { ENGINE: "27.5.0" }).status, 0);
  assert.equal(existsSync(started), false);
});

test("installer honors Telegram sign-in and the selected build mode", (t) => {
  const { run, envFile, started } = fixture(t);
  writeFileSync(envFile, "");
  assert.equal(run({ OWNER_TELEGRAM_ID: "1", TELEGRAM_BOT_TOKEN: "stub" }).status, 0);
  const version = run({}, ["--version"]).output.trim();
  assert.ok(readFileSync(started, "utf8").includes("ghcr.io/dadg-tech/checkin:" + version));
  assert.equal(run({ OWNER_TELEGRAM_ID: "1", TELEGRAM_OIDC_CLIENT_ID: "1", TELEGRAM_OIDC_CLIENT_SECRET: "stub",
    TELEGRAM_OIDC_REDIRECT_URL: "https://garage.example/callback" }, ["--source"]).status, 0);
  assert.match(readFileSync(started, "utf8"), /up --build --wait/);
});

test("installer accepts DADG ID sign-in alone and together with Telegram", (t) => {
  const { run, envFile, started } = fixture(t);
  writeFileSync(envFile, "");
  const dadg = {
    DADG_ID_ISSUER: "https://id.example",
    DADG_ID_CLIENT_ID: "checkin",
    DADG_ID_REDIRECT_URL: "https://garage.example/api/v1/auth/dadg/callback",
  };
  const alone = run(dadg, ["--check"]);
  assert.equal(alone.status, 0, alone.output);
  assert.match(alone.output, /original_garage.*Sign-in: DADG ID\./);
  const combined = run({ ...dadg, OWNER_TELEGRAM_ID: "1", TELEGRAM_BOT_TOKEN: "stub" }, ["--check"]);
  assert.equal(combined.status, 0, combined.output);
  assert.match(combined.output, /original_garage.*Sign-in: Telegram \+ DADG ID\./);
  assert.equal(existsSync(started), false);
});

test("installer requires OWNER_TELEGRAM_ID when DADG ID and Telegram credentials are configured", (t) => {
  const { run, envFile, started } = fixture(t);
  writeFileSync(envFile, "");
  const dadg = {
    DADG_ID_ISSUER: "https://id.example",
    DADG_ID_CLIENT_ID: "checkin",
    DADG_ID_REDIRECT_URL: "https://garage.example/api/v1/auth/dadg/callback",
  };
  const oidc = {
    TELEGRAM_OIDC_CLIENT_ID: "client",
    TELEGRAM_OIDC_CLIENT_SECRET: "secret",
    TELEGRAM_OIDC_REDIRECT_URL: "https://garage.example/callback",
  };
  const tokenWithoutOwner = run({ ...dadg, TELEGRAM_BOT_TOKEN: "stub" }, ["--check"]);
  assert.notEqual(tokenWithoutOwner.status, 0);
  assert.match(tokenWithoutOwner.output, /OWNER_TELEGRAM_ID is required/);
  const oidcWithoutOwner = run({ ...dadg, ...oidc }, ["--check"]);
  assert.notEqual(oidcWithoutOwner.status, 0);
  assert.match(oidcWithoutOwner.output, /OWNER_TELEGRAM_ID is required/);
  const alone = run(dadg, ["--check"]);
  assert.equal(alone.status, 0, alone.output);
  assert.match(alone.output, /original_garage.*Sign-in: DADG ID\./);
  const withOwner = run({ ...dadg, TELEGRAM_BOT_TOKEN: "stub", OWNER_TELEGRAM_ID: "12345" }, ["--check"]);
  assert.equal(withOwner.status, 0, withOwner.output);
  assert.match(withOwner.output, /original_garage.*Sign-in: Telegram \+ DADG ID\./);
  assert.equal(existsSync(started), false);
});

test("installer rejects partial and conflicting DADG ID configuration", (t) => {
  const { run, envFile, started } = fixture(t);
  writeFileSync(envFile, "");
  const key = randomBytes(32).toString("hex");
  const dadg = {
    DADG_ID_ISSUER: "https://id.example",
    DADG_ID_CLIENT_ID: "checkin",
    DADG_ID_REDIRECT_URL: "https://garage.example/api/v1/auth/dadg/callback",
  };
  const partial = [
    { DADG_ID_ISSUER: "https://id.example" },
    { DADG_ID_ISSUER: "https://id.example", DADG_ID_CLIENT_ID: "checkin" },
    { DADG_ID_CLIENT_ID: "checkin", DADG_ID_REDIRECT_URL: "https://garage.example/callback" },
    { DADG_ID_ISSUER: "   ", DADG_ID_CLIENT_ID: " \t ", DADG_ID_REDIRECT_URL: "" },
    { DADG_ID_ISSUER: "   ", DADG_ID_CLIENT_ID: "checkin", DADG_ID_REDIRECT_URL: dadg.DADG_ID_REDIRECT_URL },
  ];
  for (const config of partial) assert.notEqual(run(config, ["--check"]).status, 0);
  const conflict = run({ LOCAL_LOGIN_KEY: key, ...dadg }, ["--check"]);
  assert.notEqual(conflict.status, 0);
  for (const owner of ["abc", "0", "-1"]) {
    assert.notEqual(run({ ...dadg, OWNER_TELEGRAM_ID: owner }, ["--check"]).status, 0);
  }
  for (const oidc of [
    { TELEGRAM_OIDC_CLIENT_ID: "client" },
    { TELEGRAM_OIDC_CLIENT_SECRET: "secret", TELEGRAM_OIDC_REDIRECT_URL: "https://garage.example/callback" },
  ]) {
    assert.notEqual(run({ ...dadg, ...oidc }, ["--check"]).status, 0);
  }
  const trimmed = run({
    ...dadg, OWNER_TELEGRAM_ID: " 1 ",
    TELEGRAM_OIDC_CLIENT_ID: "  ", TELEGRAM_OIDC_CLIENT_SECRET: " ", TELEGRAM_OIDC_REDIRECT_URL: "",
  }, ["--check"]);
  assert.equal(trimmed.status, 0, trimmed.output);
  assert.equal(existsSync(started), false);
});
