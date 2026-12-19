import assert from "node:assert/strict";
import test from "node:test";
import {
  buildMessengerShareText, buildParkingMapLinks, buildParkingSms, buildSmsHref, buildTelegramShareUrl,
  estimateParkingCostKopecks, formatParkingCountdown, formatParkingElapsed, normalizeParkingPlate,
} from "./parking-sms.ts";

test("city presets match payment commands and short numbers", () => {
  assert.equal(normalizeParkingPlate(" а 123\tвс\u00a0777 "), "А123ВС777");
  assert.deepEqual(buildParkingSms("msk", "start", " 1001 ", "а 123вс777", 2), { phone: "7757", body: "1001*А123ВС777*2" });
  assert.deepEqual(buildParkingSms("spb", "start", "1001", "А123ВС777", 3), { phone: "3065", body: "1001*А123ВС777*3*B" });
  assert.deepEqual(buildParkingSms("kzn", "start", "1001", "А123ВС777", 4), { phone: "3116", body: "Р16*1001*А123ВС777*4" });
  for (const [city, phone, extend, stop] of [
    ["msk", "7757", "Х2", "С"],
    ["spb", "3065", "X*2*0", "S"],
    ["kzn", "3116", "Р16*Х*2", "Р16*С"],
  ] as const) {
    assert.deepEqual(buildParkingSms(city, "extend", "", "", 2), { phone, body: extend });
    assert.deepEqual(buildParkingSms(city, "stop", "", "", 1), { phone, body: stop });
    assert.equal(buildParkingSms(city, "start", "", "А123ВС777", 1).body, "");
    assert.equal(buildParkingSms(city, "start", "1001", " ", 1).body, "");
  }
  assert.deepEqual(buildParkingSms("", "start", "", "", 1), { phone: "", body: "" });
});

test("SMS and Telegram URLs encode Unicode and preserve the command", () => {
  const body = "1001*А123ВС777*2 & +";
  const sms = buildSmsHref(" +7 (999) 123-45-67 ", body);
  assert.equal(sms, `sms:+79991234567?body=${encodeURIComponent(body)}`);
  assert.equal(buildSmsHref("7757", "С"), "sms:7757?body=%D0%A1");
  const target = new URL(buildTelegramShareUrl(body));
  assert.equal(target.origin + target.pathname, "https://t.me/share/url");
  assert.equal(target.searchParams.get("text"), body);
  assert.equal(target.searchParams.get("url"), "");
  const mapUrl = buildParkingMapLinks(55.75, 37.61).yandex;
  assert.equal(new URL(buildTelegramShareUrl(body, mapUrl)).searchParams.get("url"), mapUrl);
});

test("messenger text supports an SMS command alone and a complete parking summary", () => {
  const command = { phone: "7757", body: "1001*А123ВС777*2" };
  const { yandex, twoGis } = buildParkingMapLinks(55.75, 37.61);
  assert.equal(yandex, "https://yandex.ru/maps/?pt=37.61,55.75&z=17&l=map");
  assert.equal(twoGis, "https://2gis.ru/geo/37.61,55.75");
  assert.equal(buildMessengerShareText(command), "SMS на 7757: 1001*А123ВС777*2");
  assert.equal(buildMessengerShareText({ ...command, carName: "BMW", spot: "Место B-14", timer: "Осталось 25:00", mapUrl: yandex }),
    `Парковка · BMW\nМесто B-14\nОсталось 25:00\n${yandex}\nSMS на 7757: 1001*А123ВС777*2`);
  assert.equal(buildMessengerShareText({ carName: "BMW", phone: "7757" }), "Парковка · BMW");
});

test("charges elapsed time proportionally and rounds up to whole rubles", () => {
  const start = "2026-12-17T12:00:00Z";
  const now = Date.parse(start);
  assert.equal(estimateParkingCostKopecks(start, "2026-12-17T12:30:00Z", 15_000), 7_500);
  assert.equal(estimateParkingCostKopecks(start, now + 60_000, 6_000), 100);
  assert.equal(estimateParkingCostKopecks(start, now + 60_001, 6_000), 200);
  assert.equal(estimateParkingCostKopecks(start, now + 3_600_000, 6_050), 6_100);
  assert.equal(estimateParkingCostKopecks(start, now - 1, 6_000), 0);
  assert.equal(estimateParkingCostKopecks(start, now, 6_000), 0);
  assert.equal(estimateParkingCostKopecks(start, now + 60_000, 0), 0);
});

test("countdown enters warning at ten minutes, rounds display up and clamps at expiry", () => {
  const expiry = "2026-12-17T12:00:00Z";
  const end = Date.parse(expiry);
  assert.deepEqual(formatParkingCountdown(expiry, end - 600_001),
    { remainingMs: 600_001, label: "10:01", isWarning: false, isExpired: false });
  assert.deepEqual(formatParkingCountdown(expiry, end - 600_000),
    { remainingMs: 600_000, label: "10:00", isWarning: true, isExpired: false });
  assert.equal(formatParkingCountdown(expiry, end - 1).label, "00:01");
  for (const now of [end, end + 1_000]) {
    assert.deepEqual(formatParkingCountdown(expiry, now), { remainingMs: 0, label: "00:00", isWarning: true, isExpired: true });
  }
  assert.equal(formatParkingCountdown(expiry, end - 3_661_000).label, "1:01:01");
  assert.equal(formatParkingElapsed(expiry, end + 3_661_999), "1:01:01");
  assert.equal(formatParkingElapsed(expiry, end - 1_000), "00:00");
});
