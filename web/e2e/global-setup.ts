import { execFileSync } from "node:child_process";
import { accessSync, constants, mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const webDir = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const serverDir = resolve(webDir, "../server");
const binDir = resolve(webDir, ".e2e-bin");
const binaryPath = resolve(binDir, "server");

export default function globalSetup() {
  const prebuilt = process.env.CHECKIN_E2E_BINARY;
  if (prebuilt) {
    accessSync(prebuilt, constants.X_OK);
    return;
  }
  mkdirSync(binDir, { recursive: true });
  execFileSync("go", ["build", "-o", binaryPath, "./cmd/server"], {
    cwd: serverDir,
    env: { ...process.env, CGO_ENABLED: "0" },
    stdio: "inherit",
  });
}
