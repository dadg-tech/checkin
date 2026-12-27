import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";

// The BMW outline with a checkmark below is the approved Check-in icon.
// Changing these pins requires explicit approval of the replacement artwork.
const approved = {
  "favicon.ico": "cec4cbebd62bd4168b745791779dd46e7326d1aeec903f0881d524464c5e4aa0",
  "favicon.svg": "b3f0c02c3d9e69d37dd5ebe46f7faed6033aae16bcdb91eded61e15a74db6096",
  "icons/apple-touch-icon-180.png": "532934270500cb1de18a7b7da402b06d1b4eae52a97a2ae604756f64848540b1",
  "icons/icon-192.png": "e9f5228327e797a8d141619e4cd1f9ce40be13f14559e1ae1582e5fd53aa67ad",
  "icons/icon-512.png": "de03a95adf3ed8c0ab653db7ee431ed94ce080a0276294b91bef4915918b31ab",
  "icons/icon-maskable-512.png": "9f9ba0df340be9ab6110e89d2cb5132c14581b65e18a76ef7f07f1ed5feb8432",
};

test("Check-in keeps the approved BMW and checkmark artwork", () => {
  const assets = new URL("../web/public/", import.meta.url);
  for (const [name, hash] of Object.entries(approved)) {
    const bytes = readFileSync(new URL(name, assets));
    assert.equal(createHash("sha256").update(bytes).digest("hex"), hash, name);
  }
  assert.deepEqual(
    readFileSync(new URL("../integrations/checkin/grok-bot/assets/checkin.svg", import.meta.url)),
    readFileSync(new URL("favicon.svg", assets)),
  );
});
