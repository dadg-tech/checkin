import assert from "node:assert/strict";
import test from "node:test";
import {
  AUTODOC_VIN_CATALOG_URL, buildAutodocPartUrl, buildKolesaDaromServiceUrl,
  buildKolesaDaromTireUrl, buildPartsAppHref, parsePartsStartParam, parseTireSizes,
} from "./shop-links.ts";

const front = { width: 225, height: 45, diameter: 18, label: "225/45 R18" };
const rear = { width: 255, height: 40, diameter: 18, label: "255/40 R18" };

test("encodes Autodoc article and brand as independent query values", () => {
  const result = new URL(buildAutodocPartUrl({ sku: " A+B/ &=1 ", brand: "Марка & Co" })!);
  assert.equal(result.origin + result.pathname, "https://www.autodoc.ru/price");
  assert.deepEqual(Object.fromEntries(result.searchParams), { article: "A+B/ &=1", brand: "Марка & Co" });
  assert.equal(buildAutodocPartUrl({ sku: "007", brand: " " }), "https://www.autodoc.ru/price?article=007");
  assert.equal(buildAutodocPartUrl({ sku: " " }), undefined);
  assert.equal(AUTODOC_VIN_CATALOG_URL, "https://www.autodoc.ru/catalogs/original");
});

test("Autodoc links drop VIN-like brands and reject VIN-like articles", () => {
  for (const value of ["WBA12345678901234", "vin=WBA12345678901234", "WBA-12345678901234", "%57BA12345678901234"]) {
    assert.equal(buildAutodocPartUrl({ sku: value, brand: "BMW" }), undefined);
    assert.equal(buildAutodocPartUrl({ sku: "110071", brand: value }), "https://www.autodoc.ru/price?article=110071");
  }
});

test("normalizes single tire sizes and skips malformed values", () => {
  assert.deepEqual(parseTireSizes("225/55 R17"), [{ width: 225, height: 55, diameter: 17, label: "225/55 R17" }]);
  for (const value of ["225/45ZR18", "225 45 18", "225/45 r18 95Y", "225 / 45 Р18"]) {
    assert.deepEqual(parseTireSizes(value), [front]);
  }
  for (const value of ["", "нет размера", "225/45", "1225/45R18", "225/45R180", "225/00R18"]) {
    assert.deepEqual(parseTireSizes(value), []);
  }
});

test("assigns axles to staggered sets and honors explicit order", () => {
  for (const value of ["225/45 R18 / 255/40 R18", "225/45 R18 + 255/40 R18", "перед 225/45 R18, зад 255/40 R18",
    "225/45 R18 перед / 255/40 R18 зад", "225/45 R18 перед 255/40 R18 зад"]) {
    assert.deepEqual(parseTireSizes(value), [{ ...front, axle: "front" }, { ...rear, axle: "rear" }]);
  }
  assert.deepEqual(parseTireSizes("задние 255/40R18, передние 225/45R18"), [
    { ...rear, axle: "rear" }, { ...front, axle: "front" },
  ]);
});

test("builds catalog and fitting links and encodes the target once for CPA", () => {
  const target = "https://www.kolesa-darom.ru/catalog/avto/shiny/?width=225&height=45&diameter=18&season=winter";
  const fitting = "https://www.kolesa-darom.ru/service/shinomontazh/";
  const template = "https://cpa.example/go?source=car&destination={url}";
  assert.equal(buildKolesaDaromTireUrl(front, "winter"), target);
  assert.equal(buildKolesaDaromTireUrl(front, "summer"), target.replace("winter", "summer"));
  assert.equal(buildKolesaDaromServiceUrl(), fitting);
  assert.equal(buildKolesaDaromTireUrl(front, "winter", template), template.replace("{url}", encodeURIComponent(target)));
  assert.equal(new URL(buildKolesaDaromServiceUrl(template)).searchParams.get("destination"), fitting);
  for (const invalid of [
    "http://cpa.example/{url}", "https://{url}.example/", "https://cpa.example/go", "javascript:{url}",
    "https://user:secret@cpa.example/{url}", "https://cpa.example/{url}/{url}", "https://cpa.example:0/{url}",
    "https://cpa.example/go?vin=WBA12345678901234&target={url}", "https:///cpa.example/{url}",
  ]) {
    assert.equal(buildKolesaDaromServiceUrl(invalid), fitting, invalid);
  }
});

test("parts app links merge car, tab and zone into validated configured URLs", () => {
  const selection = { carId: 42, tab: "tires", zone: "wheels" } as const;
  assert.equal(buildPartsAppHref({}), "/parts/");
  assert.equal(buildPartsAppHref(selection), "/parts/?car=42&tab=tires&zone=wheels");
  assert.equal(buildPartsAppHref(selection, "https://parts.example/shop?lang=ru&car=9"),
    "https://parts.example/shop?lang=ru&car=42&tab=tires&zone=wheels");
  for (const invalid of ["//parts.example", "javascript:alert(1)", "https://parts.example/?x=WBA12345678901234"]) {
    assert.equal(buildPartsAppHref(selection, invalid), buildPartsAppHref(selection));
  }
});

test("restock links carry just the car and supply IDs on the web and in Telegram", () => {
  const selection = { carId: 42, tab: "parts", supplyId: 7 } as const;
  assert.equal(buildPartsAppHref(selection), "/parts/?car=42&tab=parts&supply=7");
  const telegram = buildPartsAppHref(selection, "https://t.me/garage_bot/parts");
  assert.equal(telegram, "https://t.me/garage_bot/parts?startapp=c42-parts-s7");
  assert.deepEqual(parsePartsStartParam("c42-parts-s7"), { ...selection, zone: undefined });
  assert.equal(buildPartsAppHref({ ...selection, supplyId: -1 }), "/parts/?car=42&tab=parts");
  assert.equal(buildPartsAppHref({ ...selection, tab: "tires" }), "/parts/?car=42&tab=tires");
  assert.equal(buildPartsAppHref({ supplyId: 7 }), "/parts/");
  for (const invalid of ["c42-tires-s7", "c42-parts-s0", "c42-parts-s9007199254740992"]) {
    assert.equal(parsePartsStartParam(invalid), undefined);
  }
});

test("rejects embedded, nested and repeatedly encoded VINs and broken escapes", () => {
  const vin = "WBA12345678901234";
  for (const sku of [`prefix${vin}suffix`, "%252557BA12345678901234", "%25ZZ", "SKU%5"]) {
    assert.equal(buildAutodocPartUrl({ sku }), undefined, sku);
  }
  const fitting = buildKolesaDaromServiceUrl();
  for (const value of [`https%3A%2F%2Fother.example%2Fsku${vin}suffix`, "%0a", "%0D", "%250a", "%GG", "\r", "\n"]) {
    assert.equal(buildKolesaDaromServiceUrl(`https://cpa.example/offer?meta=${value}&next={url}`), fitting, value);
  }
  assert.equal(buildKolesaDaromServiceUrl("https://[bad]/{url}"), fitting);
});

test("round-trips direct Telegram launch selection through startapp", () => {
  const href = buildPartsAppHref({ carId: 42, tab: "tires", zone: "wheels" },
    "https://t.me/garage_bot/parts?car=5&startapp=old&zone=engine");
  assert.equal(href, "https://t.me/garage_bot/parts?startapp=c42-tires-wheels");
  assert.deepEqual(parsePartsStartParam(new URL(href).searchParams.get("startapp")), { carId: 42, tab: "tires", zone: "wheels" });
  assert.deepEqual(parsePartsStartParam("c42-parts"), { carId: 42, tab: "parts", zone: undefined });
  for (const invalid of ["c0-parts", "c42-parts-unknown", "c9007199254740992-tires", "c42-tires-body?"]) {
    assert.equal(parsePartsStartParam(invalid), undefined);
  }
});
