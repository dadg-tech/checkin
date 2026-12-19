import assert from "node:assert/strict";
import test from "node:test";
import type { PilotBoard, PilotPartner, PilotRequest, Supply } from "@shared/types";
import { buildNeed, distanceKm, partnerLines, previousParts, suggestParts, washPasses } from "./pilot.ts";

test("заявка предлагает фильтр, требует уточнить объём и учитывает только выбранный запас", () => {
  const [oil, filter] = suggestParts("Замена масла");
  const stock: Supply = { id: 10, name: "Масло 5W-30", unit: "ml", quantity: 1200, location: "trunk", purchaseDate: "2026-02-05", expenseId: null };
  assert.equal(buildNeed(oil!, [stock]), null);
  assert.deepEqual(buildNeed({ ...oil!, amount: "4,5" }, [stock]), { name: "Моторное масло", unit: "ml", quantity: 4500 });
  assert.deepEqual(buildNeed({ ...oil!, amount: "4,5", supplyId: 10 }, [stock]), {
    name: "Моторное масло", unit: "ml", quantity: 4500, supplyId: 10, fromStock: 1200,
  });
  assert.equal(buildNeed({ ...oil!, amount: "1", supplyId: 10 }, [stock])?.fromStock, 1000);
  assert.equal(buildNeed({ ...filter!, supplyId: 10 }, [stock]), null);
  assert.deepEqual(suggestParts("Замена масла в АКПП"), []);
  assert.deepEqual(suggestParts("Замена масла и фильтров"), [oil, filter]);
});

test("предпросмотр повторяет позиции бота без данных о партиях, магазину передаём только дефицит", () => {
  const needs = [
    { name: "Фильтр", unit: "pcs" as const, quantity: 1, supplyId: 55, fromStock: 1 },
    { name: "Масло", unit: "ml" as const, quantity: 4500, supplyId: 66, fromStock: 1250 },
    { name: "Свечи", unit: "pcs" as const, quantity: 4 },
  ];
  assert.deepEqual(partnerLines(needs, "service"), ["1. Фильтр · 1 шт.", "2. Масло · 4500 мл", "3. Свечи · 4 шт."]);
  assert.deepEqual(partnerLines(needs, "shop"), ["2. Масло · 3250 мл", "3. Свечи · 4 шт."]);
});

test("абонемент учитывает брони, отмены и последний день короткого месяца", () => {
  const partner: PilotPartner = { id: "wash", kind: "care", name: "Мойка", address: "Казань" };
  const pass: PilotRequest = {
    id: 12, kind: "wash", title: "Мойка", state: "confirmed", class: "Седан", vehicle: "Авто",
    booking: { offerId: 20, mode: "turnkey", totalKopecks: 500000 },
    report: { date: "2026-01-31", details: "Абонемент", warrantyMonths: 0, amountKopecks: 500000 },
    offers: [{ id: 20, partner, visits: 4, slot: "2026-01-31T10:00" }],
    partners: [partner.id], options: [], note: "", needs: [],
  };
  const board: PilotBoard = { partners: [partner], requests: [pass, { ...pass, id: 13, passId: 12, state: "booked" },
    { ...pass, id: 14, passId: 12, state: "cancelled" }] };
  assert.equal(washPasses(board, "2026-02-27")[0]?.remaining, 2);
  assert.deepEqual(washPasses(board, "2026-02-28"), []);
  board.requests.push({ ...pass, id: 15, passId: 12, state: "open" }, { ...pass, id: 16, passId: 12 });
  assert.deepEqual(washPasses(board, "2026-02-27"), []);
});

test("расстояние до партнёра считают на устройстве в километрах", () => {
  const here = { latitude: 55.79, longitude: 49.12 };
  assert.equal(distanceKm(here, here), 0);
  const north = distanceKm(here, { ...here, latitude: 55.80 });
  assert.ok(north > 1.1 && north < 1.2);
});

test("повторное ТО использует прошлые объёмы без списания старой партии", () => {
  const job: PilotRequest = {
    id: 17, sourceId: 23, kind: "maintenance", state: "confirmed", title: "ТО", vehicle: "Авто",
    note: "", class: "", partners: ["svc"], offers: [], options: [],
    needs: [{ name: "Масло", unit: "ml", quantity: 4500, supplyId: 91, fromStock: 1200 }],
  };
  assert.deepEqual(previousParts([job], 23), [{ name: "Масло", unit: "ml", amount: "4,5" }]);
  assert.deepEqual(previousParts([{ ...job, state: "cancelled" }, { ...job, sourceId: 24 }], 23), []);
});
