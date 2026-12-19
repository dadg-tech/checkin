import assert from "node:assert/strict";
import test from "node:test";
import { moduleAvailability } from "./module-features.ts";

test("sessions from older servers keep BMW, Check-in Club, and car-gated Pilot enabled by default", () => {
  assert.deepEqual(moduleAvailability(), { bmw: true, club: true, bmwClub: true, pilot: true });
});

test("disabled module entry points are hidden independently", () => {
  assert.deepEqual(moduleAvailability({ bmw: false, club: true, pilot: true }),
    { bmw: false, club: true, bmwClub: false, pilot: true });
  assert.deepEqual(moduleAvailability({ bmw: true, club: false, pilot: false }),
    { bmw: true, club: false, bmwClub: false, pilot: false });
});
