import assert from "node:assert/strict";
import test from "node:test";
import { clubMap, mapHeight, mapWidth } from "./club-map.ts";

test("club map fits all locations, preserves orientation and focuses on the selected street", () => {
  const a = { latitude: 55.8, longitude: 49.1 };
  const b = { latitude: 55.77, longitude: 49.16 };
  const { pins, tiles } = clubMap([a, b]);
  assert.ok(pins[0]!.left < pins[1]!.left && pins[0]!.top < pins[1]!.top);
  assert.ok(pins.every(p => p.left >= 34 && p.left <= mapWidth - 34 && p.top >= 40 && p.top <= mapHeight - 40));
  assert.ok(tiles.length > 0 && tiles.length <= 6);
  assert.deepEqual(clubMap([a, b], b).pins[1], { left: mapWidth / 2, top: mapHeight / 2 });
  assert.deepEqual(clubMap([a, a]).pins[0], clubMap([a]).pins[0]);
});

test("world bounds never generate invalid tiles", () => {
  const { tiles } = clubMap([{ latitude: 85, longitude: -180 }, { latitude: -85, longitude: 180 }]);
  assert.deepEqual(tiles.map(t => t.url), ["https://tile.openstreetmap.org/0/0/0.png"]);
});
