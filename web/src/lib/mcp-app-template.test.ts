import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

test("MCP Apps: шаблон автономен и не использует внешние ресурсы", () => {
  const html = readFileSync(new URL("../../../server/internal/garagemcp/garage.html", import.meta.url), "utf8");
  const attachmentPreview = "__ATTACHMENT_ORIGIN__/api/v1/mcp/attachments/preview/";
  for (const literal of [
    "ui/initialize",
    "ui/notifications/size-changed",
    "Content-Security-Policy",
    "connect-src 'none'",
    "img-src data:",
    attachmentPreview,
  ]) assert.ok(html.includes(literal), `Missing ${literal}`);

  assert.doesNotMatch(html.replaceAll(attachmentPreview, ""), /https?:\/\//);
  assert.doesNotMatch(html, /innerHTML|outerHTML|insertAdjacentHTML|document\.write/);
  assert.doesNotMatch(html, /\beval\s*\(|new Function\s*\(/);
  assert.doesNotMatch(html, /\bfetch\s*\(|XMLHttpRequest|WebSocket|EventSource/);
  assert.doesNotMatch(html, /<button[^>]*\sonclick=/);
});
