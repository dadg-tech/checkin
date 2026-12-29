import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { privateFile, privateText } from "./privacy.ts";

test("public website links are limited to the published docs and exact routes", () => {
  const readme = readFileSync(new URL("../README.md", import.meta.url), "utf8");
  const siteMatch = readme.match(/\[Сайт\]\((https:\/\/[^/]+\/)\)/);
  assert.ok(siteMatch);
  const site = siteMatch[1];
  const link = (url: string) => Buffer.from("[Check-in](" + url + ")");
  for (const path of ["README.md", "README.en.md", "CHANGELOG.md"]) {
    assert.equal(privateFile(path, link(site)), undefined);
    assert.equal(privateFile(path, link(site + "demo")), undefined);
  }
  assert.equal(privateFile("other.md", link(site)), "private identifier");
  for (const url of [site + "admin", site + "demo?key=x", site.replace("://", "://internal.")]) {
    assert.equal(privateFile("README.md", link(url)), "private identifier");
  }
  for (const url of [site + "docs", site + "admin"]) {
    assert.equal(privateFile("README.en.md", link(url)), "private identifier");
  }
  assert.ok(privateFile("README.md", Buffer.from(link(site) + " " + site)));
});

test("local data stays private even when force-added", () => {
  const empty = Buffer.alloc(0);
  for (const path of ["nested/.t3/session.json", ".env", "server/.env.test", ".env.example.bak",
    "server/data/file", "keys/id_ed25519", "backup.sqlite3-wal", "nested/backup.key"]) {
    assert.ok(privateFile(path, empty), path);
  }
  assert.equal(privateFile("server/.env.example", empty), undefined);
  assert.equal(privateFile("docs/upload.bin", Buffer.from([0x50, 0x4b, 3, 4])), "unreviewed archive");
  assert.equal(privateFile("web/public/checkin-grok-bot.zip", empty), "unreviewed archive");
});

test("private paths and hosted deployments are distinct from examples", () => {
  for (const text of [
    "/Users/" + "operator/test", "C:\\Users\\" + "operator\\photo",
    "https://app." + "chatgpt.site", "worker@" + "gmail.com",
    ["..", "integrations", "example-site", "tools.json"].join("/"),
  ]) assert.ok(privateText(text), text);
  for (const text of ["https://garage.example", "/admin/users/123/", "https://chatgpt.com/"]) {
    assert.equal(privateText(text), undefined);
  }
});

test("private fingerprints match nested hosts, handles and identifiers without echoing them", () => {
  const names = ["corp.example", "sampleuser", "private_worker"];
  const fingerprints = new Set(names.map(value => createHash("sha256").update(value).digest("hex")));
  for (const text of ["https://ci.corp.example/", "@SampleUser", "PRIVATE_WORKER=1"]) {
    assert.equal(privateText(text, fingerprints), "private identifier");
  }
  assert.equal(privateText("sampleuser2", fingerprints), undefined);
});
