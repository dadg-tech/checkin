import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const repo = fileURLToPath(new URL("..", import.meta.url));

const required = [
  "README.md",
  "README.en.md",
  "AGENTS.md",
  "REVIEW.md",
  "CODE_OF_CONDUCT.md",
  "CONTRIBUTING.md",
  "SECURITY.md",
  "CHANGELOG.md",
  "deploy/selfhost/README.md",
  ".kb/card.md",
];

function markdownFiles(): string[] {
  const output = execFileSync("git", ["ls-files", "--cached", "--others", "--exclude-standard", "*.md"], {
    cwd: repo, encoding: "utf8",
  });
  return output.split("\n").filter((file) => file && existsSync(resolve(repo, file))).sort();
}

function brokenLinks(file: string): string[] {
  const lines = readFileSync(resolve(repo, file), "utf8").split("\n");
  const broken: string[] = [];
  let fenced = false;
  lines.forEach((raw, index) => {
    if (/^\s*(```|~~~)/.test(raw)) {
      fenced = !fenced;
      return;
    }
    if (fenced) return;
    const line = raw.replace(/`+[^`]*`+/g, "");
    const targets: string[] = [];
    for (const match of line.matchAll(/!?\[[^\]]*\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g)) targets.push(match[1]);
    for (const match of line.matchAll(/^\s*\[[^\]]+\]:\s*<?([^>\s]+)>?/g)) targets.push(match[1]);
    for (const match of line.matchAll(/(?:src|href)="([^"]+)"/g)) targets.push(match[1]);
    for (const rawTarget of targets) {
      if (/^(?:https?:|mailto:|tel:|data:|#)/i.test(rawTarget)) continue;
      let target = rawTarget.split("#")[0].split("?")[0];
      if (!target) continue;
      try {
        target = decodeURIComponent(target);
      } catch {
        // Keep the literal target when it is not valid percent-encoding.
      }
      if (!existsSync(resolve(repo, dirname(file), target))) {
        broken.push(`${file}:${index + 1}: ${rawTarget}`);
      }
    }
  });
  return broken;
}

test("required repository docs exist", () => {
  for (const file of required) assert.ok(existsSync(resolve(repo, file)), `missing ${file}`);
});

test("relative Markdown links resolve", () => {
  const files = markdownFiles();
  assert.ok(files.includes("README.md"));
  assert.ok(files.includes("README.en.md"));
  const broken = files.flatMap(brokenLinks);
  assert.deepEqual(broken, []);
});

test("README images point to published image tags matching the installer version", () => {
  const result = spawnSync("bash", ["scripts/install.sh", "--version"], { cwd: repo, encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr);
  const version = result.stdout.trim();
  for (const file of ["README.md", "README.en.md"]) {
    const text = readFileSync(resolve(repo, file), "utf8");
    assert.ok(text.includes(`ghcr.io/dadg-tech/checkin:${version}`), `${file} missing ghcr.io/dadg-tech/checkin:${version}`);
  }
});
