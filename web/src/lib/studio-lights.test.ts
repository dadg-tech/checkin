import assert from "node:assert/strict";
import test from "node:test";
import { createCarApi } from "./api.ts";
import { clampStudioPoint, studioPointFromClient, STUDIO_STAGE_HEIGHT, STUDIO_STAGE_WIDTH } from "./studio-lights.ts";

test("pointer coordinates scale with the stage and clamp to its padded edge", () => {
  const width = STUDIO_STAGE_WIDTH / 2;
  const height = STUDIO_STAGE_HEIGHT / 2;
  const rect = { left: 100, top: 50, width, height };
  const center = { x: width, y: Math.round(height) };
  const bottomRight = { x: STUDIO_STAGE_WIDTH - 16, y: STUDIO_STAGE_HEIGHT - 16 };
  assert.deepEqual(studioPointFromClient(rect.left, rect.top, rect), { x: 16, y: 16 });
  assert.deepEqual(studioPointFromClient(rect.left + width, rect.top + height, rect), bottomRight);
  assert.deepEqual(studioPointFromClient(rect.left + width / 2, rect.top + height / 2, rect), center);
  assert.deepEqual(studioPointFromClient(-500, 9999, rect), { x: 16, y: bottomRight.y });
  assert.deepEqual(clampStudioPoint(260.4, 294.6), { x: 260, y: 295 });
  assert.deepEqual(clampStudioPoint(9999, -4), { x: bottomRight.x, y: 16 });
});

test("zero-sized stage falls back to whole-stage coordinates", () => {
  const point = { x: 260, y: 295 };
  assert.deepEqual(studioPointFromClient(point.x, point.y, { left: 0, top: 0, width: 0, height: 0 }), point);
});

test("applyStudioCover sends studioLights only when provided", async (t) => {
  const bodies: unknown[] = [];
  t.mock.method(globalThis, "fetch", (_url: string, init: RequestInit) => {
    bodies.push(JSON.parse(String(init.body)));
    return Promise.resolve(Response.json({ id: 1 }));
  });
  const carApi = createCarApi(7);
  await carApi.applyStudioCover("p1");
  await carApi.applyStudioCover("p2", []);
  await carApi.applyStudioCover("p3", [{ x: 260, y: 295, rx: 64, ry: 54 }]);
  assert.deepEqual(bodies, [
    { previewId: "p1" },
    { previewId: "p2", studioLights: [] },
    { previewId: "p3", studioLights: [{ x: 260, y: 295, rx: 64, ry: 54 }] },
  ]);
});
