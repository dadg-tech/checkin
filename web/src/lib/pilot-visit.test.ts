import assert from "node:assert/strict";
import test from "node:test";
import type { PilotOffer, PilotOption, PilotRequest } from "@shared/types";
import { visitCost, visitPayments } from "./pilot-visit.ts";

const service: PilotOffer = {
  id: 1, partner: { id: "s", kind: "service", name: "СТО", address: "Казань" },
  slot: "2030-01-02T11:00", laborKopecks: 800_000, turnkeyKopecks: 4_000_000,
};
const shop: PilotOffer = {
  id: 2, partner: { id: "p", kind: "shop", name: "Детали", address: "Казань" },
  slot: "2030-01-02T10:00", deliveryKopecks: 50_000,
};
const request: PilotRequest = {
  id: 1, title: "ТО", vehicle: "Авто", kind: "maintenance", state: "open", class: "", note: "",
  needs: [{ name: "Масло", unit: "ml", quantity: 4500, fromStock: 500, supplyId: 6 },
    { name: "Фильтр", unit: "pcs", quantity: 1 }],
  partners: ["s", "p"], offers: [service, shop], options: [],
};
const basket: PilotOption = {
  offerId: 1, mode: "basket", totalKopecks: 3_750_000,
  purchases: [
    { index: 0, offerId: 2, original: true, compatible: true, sku: "A", priceKopecks: 2_500_000 },
    { index: 1, offerId: 2, original: true, compatible: true, sku: "B", priceKopecks: 400_000 },
  ],
};

test("доставка включена один раз, а под ключ нет дополнительных расходов", () => {
  assert.deepEqual(visitCost(request, basket), { service: 800_000, shops: new Map([[2, 2_950_000]]), external: 2_950_000 });
  assert.deepEqual(visitCost(request, { offerId: 1, mode: "turnkey", totalKopecks: 4_000_000 }),
    { service: 4_000_000, shops: new Map(), external: 0 });
});

test("сравниваем только полные варианты с известной ценой и доступным окном", () => {
  assert.equal(visitCost(request, { ...basket, purchases: [], totalKopecks: 800_000 }), null);
  assert.equal(visitCost({ ...request, offers: [{ ...service, unavailable: "busy" }, shop] }, basket), null);
  assert.equal(visitCost({ ...request, offers: [service, { ...shop, unavailable: "expired" }] }, basket), null);
  const noDeliveryFee = { ...basket, totalKopecks: 3_700_000 };
  assert.equal(visitCost({ ...request, offers: [service, { ...shop, deliveryKopecks: undefined }] }, noDeliveryFee), null);
  assert.equal(visitCost({ ...request, offers: [service, { ...shop, deliveryKopecks: 0 }] }, noDeliveryFee)?.external, 2_900_000);
});

test("нулевой итог допустим для оплаченного абонемента", () => {
  const wash: PilotRequest = {
    ...request, kind: "wash", needs: [], passId: 7,
    offers: [{ id: 1, partner: { ...service.partner, kind: "care" }, slot: service.slot }],
  };
  const option: PilotOption = { offerId: 1, mode: "pass", totalKopecks: 0 };
  assert.equal(visitCost(wash, option)?.service, 0);
  assert.equal(visitCost({ ...wash, passId: undefined }, option), null);
  assert.equal(visitCost(wash, { ...option, mode: "turnkey" }), null);
});

test("разделяем новые расходы и платежи из журнала, не принимаем повторы или изменённые суммы", () => {
  const date = "2030-01-02";
  const available = [{ id: 7, amountKopecks: 800_005, date }];
  const linked = { expenseId: 7, amount: "8 000,05" };
  assert.deepEqual(visitPayments([linked, { amount: "29500" }], available, date), {
    payments: [{ expenseId: 7, amountKopecks: 800_005 }, { amountKopecks: 2_950_000 }],
    linked: 800_005, created: 2_950_000,
  });
  assert.equal(visitPayments([linked, linked], available, date), null);
  assert.equal(visitPayments([linked], [], date), null);
  assert.equal(visitPayments([linked], [{ id: 7, amountKopecks: 800_001, date }], date), null);
  assert.equal(visitPayments([{ amount: "" }], available, date), null);
  assert.equal(visitPayments([{ amount: linked.amount }], available, date)?.payments[0]?.expectedMatches, 1);
  assert.equal(visitPayments([{ amount: linked.amount }], available, "2030-01-03")?.payments[0]?.expectedMatches, undefined);
});
