import assert from "node:assert/strict";
import test from "node:test";
import {
  defaultPlaceMapCenter, mapHeight, mapWidth, movePlaceMapPoint, placeMapFrame, placeMapLocation, placeMapPixel,
  savedPlacesMap,
} from "./saved-place-map.ts";

test("saved places map fits pins, preserves orientation and handles empty lists", () => {
  const a = { latitude: 55.8, longitude: 49.1 };
  const b = { latitude: 55.77, longitude: 49.16 };
  const { pins, tiles } = savedPlacesMap([a, b]);
  assert.ok(pins[0]!.left < pins[1]!.left && pins[0]!.top < pins[1]!.top);
  assert.ok(pins.every(pin => pin.left >= 34 && pin.left <= mapWidth - 34 && pin.top >= 40 && pin.top <= mapHeight - 40));
  assert.ok(tiles.length > 0 && tiles.length <= 6);
  assert.deepEqual(savedPlacesMap([a], a).pins[0], { left: mapWidth / 2, top: mapHeight / 2 });
  assert.deepEqual(savedPlacesMap([]), { pins: [], tiles: [] });
});

test("the picker frame maps clicks back to coordinates and keeps world tiles valid", () => {
  const frame = placeMapFrame(defaultPlaceMapCenter, 14);
  const center = placeMapLocation(frame, frame.width / 2, frame.height / 2);
  assert.ok(Math.abs(center.latitude - defaultPlaceMapCenter.latitude) < 0.0001);
  assert.ok(Math.abs(center.longitude - defaultPlaceMapCenter.longitude) < 0.0001);
  const point = { latitude: 55.75123, longitude: 37.61857 };
  const pixel = placeMapPixel(frame, point);
  const roundTrip = placeMapLocation(frame, pixel.left, pixel.top);
  assert.ok(Math.abs(roundTrip.latitude - point.latitude) < 0.0001);
  assert.ok(Math.abs(roundTrip.longitude - point.longitude) < 0.0001);
  const world = placeMapFrame({ latitude: -85, longitude: 180 }, 9);
  assert.ok(world.tiles.every(tile => /^https:\/\/tile\.openstreetmap\.org\/9\/\d+\/\d+\.png$/.test(tile.url)));
});

test("arrow keys nudge the place point in the right geographic direction", () => {
  const frame = placeMapFrame(defaultPlaceMapCenter, 14);
  const fromCenter = placeMapLocation(frame, frame.width / 2, frame.height / 2);
  const right = movePlaceMapPoint(frame, null, "right");
  assert.ok(right.longitude > fromCenter.longitude);
  assert.ok(Math.abs(right.latitude - fromCenter.latitude) < 0.0001);
  const left = movePlaceMapPoint(frame, right, "left");
  assert.ok(left.longitude < right.longitude);
  const up = movePlaceMapPoint(frame, null, "up");
  assert.ok(up.latitude > fromCenter.latitude);
  const down = movePlaceMapPoint(frame, up, "down");
  assert.ok(down.latitude < up.latitude);
});
