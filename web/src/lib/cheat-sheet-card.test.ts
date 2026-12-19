import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import type { CheatSheetContext } from "./cheat-sheet-cache.ts";
import { buildCheatSheetCardModel, exportCheatSheetCard } from "./cheat-sheet-card.ts";
import { emptyCarCheatSheet } from "./cheat-sheet.ts";

const emptyContext: CheatSheetContext = {
  vin: "", engine: "", plate: "", activeTireSize: "", activeTireSeason: "",
};

test("card model omits blank groups and metadata", () => {
  const model = buildCheatSheetCardModel({
    carName: "Машина",
    sheet: emptyCarCheatSheet(),
    context: { ...emptyContext, plate: "  " },
  });
  assert.deepEqual(model.groups, []);
  assert.deepEqual(model.meta, []);
});

test("card model includes the active tire size and season even with a blank sheet", () => {
  const model = buildCheatSheetCardModel({
    carName: "Машина",
    sheet: emptyCarCheatSheet(),
    context: { ...emptyContext, activeTireSize: " 225/45 R17 ", activeTireSeason: "winter" },
  });
  assert.deepEqual(model.groups.map(({ id }) => id), ["wheels"]);
  assert.deepEqual(model.groups[0]?.entries, [{ label: "Размер шин", value: "225/45 R17 (зимние)" }]);
});

test("card model orders the populated groups and formats car details", () => {
  const sheet = emptyCarCheatSheet();
  sheet.fluids = { engineOil: " 5W-30 ", transmission: "ATF", coolant: "G12++", brakeFluid: " " };
  sheet.wheels = {
    pressureFront: " 2,4 бар ", pressureRear: "2,6 бар", pressureLoaded: "2,8 бар",
    lugTorqueNm: "140", fasteners: "M14×1,5",
  };
  sheet.wipers = { driver: "600 мм", passenger: "450 мм", rear: "300 мм", mount: "Hook" };
  sheet.battery = { capacityAh: "92", cca: "680", type: "standard", polarity: "Обратная", dimensions: "353×175×190 мм" };
  sheet.bulbs = { lowBeam: "H7", highBeam: "H1", fog: "H11", turnSignal: "W5W / PY21W" };
  const input = {
    carName: " Škoda / Октавия № 3! ",
    sheet,
    context: {
      vin: "WVGZZZ5NZKW123456", engine: " B48B20 ", plate: "А 418 МР 777",
      activeTireSize: "225/45 R17", activeTireSeason: "summer",
    } satisfies CheatSheetContext,
    now: new Date(2026, 0, 9),
  };

  const model = buildCheatSheetCardModel(input);
  assert.equal(model.title, "Škoda / Октавия № 3!");
  assert.equal(model.generatedDate, "09.01.2026");
  assert.equal(model.filename, "checkin-cheatsheet-skoda-октавия-3.png");
  assert.deepEqual(model.meta, [
    { label: "Госномер", value: "А 418 МР 777" },
    { label: "Двигатель", value: "B48B20" },
    { label: "VIN", value: "WVGZZZ5NZKW123456" },
  ]);
  assert.deepEqual(model.groups.map(({ id }) => id), ["fluids", "wheels", "wipers", "battery", "bulbs"]);
  assert.deepEqual(model.groups[0]?.entries.map(({ value }) => value), ["5W-30", "ATF", "G12++"]);
  assert.deepEqual(model.groups[1]?.entries.map(({ value }) => value), [
    "225/45 R17 (летние)", "2,4 бар", "2,6 бар", "2,8 бар", "140 Н·м", "M14×1,5",
  ]);
  assert.deepEqual(model.groups[3]?.entries.map(({ value }) => value), ["92", "680", "Обычный", "Обратная", "353×175×190 мм"]);

  for (const [type, value] of [["agm", "AGM"], ["efb", "EFB"]] as const) {
    sheet.battery.type = type;
    sheet.wheels.lugTorqueNm = "140 N m";
    const updated = buildCheatSheetCardModel(input);
    assert.equal(updated.groups[3]?.entries.find(({ label }) => label === "Тип")?.value, value);
    assert.equal(updated.groups[1]?.entries.find(({ label }) => label === "Момент затяжки")?.value, "140 N m");
  }
});

test("card filenames allow Latin and Cyrillic with a bounded length and a safe fallback", () => {
  const input = { sheet: emptyCarCheatSheet(), context: emptyContext };
  const longName = buildCheatSheetCardModel({ ...input, carName: "../🚙 БМВ—ЁЖ & X5 ".repeat(20) });
  assert.match(longName.filename, /^checkin-cheatsheet-бмв-ёж-x5[a-zа-яё0-9-]{0,54}\.png$/);
  assert.equal(buildCheatSheetCardModel({ ...input, carName: "/:*? 🚙" }).filename, "checkin-cheatsheet.png");
});

function mockGlobal(t: TestContext, name: "navigator" | "document", value: object) {
  const original = Object.getOwnPropertyDescriptor(globalThis, name);
  Object.defineProperty(globalThis, name, { configurable: true, value });
  t.after(() => {
    if (original) Object.defineProperty(globalThis, name, original);
    else Reflect.deleteProperty(globalThis, name);
  });
}

const file = new File(["png"], "checkin-cheatsheet.png", { type: "image/png" });
const shareTitle = "Шпаргалка";

test("export shares a PNG when the browser accepts the file", async (t) => {
  const canShare = t.mock.fn(() => true);
  const share = t.mock.fn(async () => {});
  mockGlobal(t, "navigator", { canShare, share });

  assert.deepEqual(await exportCheatSheetCard(file, shareTitle), { status: "shared" });
  assert.deepEqual(canShare.mock.calls[0]?.arguments, [{ files: [file] }]);
  assert.deepEqual(share.mock.calls[0]?.arguments, [{ files: [file], title: shareTitle }]);
});

test("cancelling the share dialog does not start a download", async (t) => {
  mockGlobal(t, "navigator", {
    canShare: () => true,
    share: async () => { throw new DOMException("Cancelled", "AbortError"); },
  });
  const createObjectURL = t.mock.method(URL, "createObjectURL");
  assert.deepEqual(await exportCheatSheetCard(file, shareTitle), { status: "cancelled" });
  assert.equal(createObjectURL.mock.callCount(), 0);
});

for (const shareable of [false, true]) {
  test(`export downloads a PNG when sharing is ${shareable ? "rejected" : "unavailable"}`, async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const share = t.mock.fn(async () => { throw new DOMException("Failed", "NotAllowedError"); });
    mockGlobal(t, "navigator", { canShare: () => shareable, share });
    const link = { href: "", download: "", click: t.mock.fn(), remove: t.mock.fn() };
    const append = t.mock.fn();
    const createElement = t.mock.fn(() => link);
    mockGlobal(t, "document", { createElement, body: { append } });
    const href = "blob:cheat-sheet-card";
    const createObjectURL = t.mock.method(URL, "createObjectURL", () => href);
    const revokeObjectURL = t.mock.method(URL, "revokeObjectURL", () => {});

    assert.deepEqual(await exportCheatSheetCard(file, shareTitle), { status: "downloaded" });
    assert.equal(share.mock.callCount(), Number(shareable));
    assert.deepEqual(createObjectURL.mock.calls[0]?.arguments, [file]);
    assert.deepEqual(createElement.mock.calls[0]?.arguments, ["a"]);
    assert.deepEqual(append.mock.calls[0]?.arguments, [link]);
    assert.equal(link.href, href);
    assert.equal(link.download, file.name);
    assert.equal(link.click.mock.callCount(), 1);
    assert.equal(link.remove.mock.callCount(), 1);
    assert.equal(revokeObjectURL.mock.callCount(), 0);
    t.mock.timers.tick(1000);
    assert.deepEqual(revokeObjectURL.mock.calls[0]?.arguments, [href]);
  });
}

test("aborting during a failed share prevents the fallback download", async (t) => {
  const controller = new AbortController();
  mockGlobal(t, "navigator", {
    canShare: () => true,
    share: async () => {
      controller.abort();
      throw new DOMException("Failed", "DataError");
    },
  });
  const createObjectURL = t.mock.method(URL, "createObjectURL");
  assert.deepEqual(await exportCheatSheetCard(file, shareTitle, controller.signal), { status: "cancelled" });
  assert.equal(createObjectURL.mock.callCount(), 0);
});
