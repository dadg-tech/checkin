import assert from "node:assert/strict";
import test from "node:test";
import { parseBankNotice } from "./bank-notice.ts";
import { prepareReview, summarizeSelection } from "./bank-review.ts";

const day = "2026-12-11";

test("pasted bank pushes produce only purchase fields in preview and save payload", async () => {
  let firstFingerprint: string | undefined;
  for (const raw of [
    "ВТБ Онлайн\nОплата 1 250,50 ₽\nАвтомойка\n4276 **** 1234\nДоступный остаток 50 000 ₽",
    "Сбербанк\nПокупка МИР-1234: 1 250,50 ₽ Автомойка\nОстаток 99 500 ₽",
    "Альфа-Банк\nСписано *9234: 1 250,50 ₽ Автомойка\nДоступно 80 000 ₽",
    "Т-Банк\nПокупка Black *9834: 1 250,50 ₽ Автомойка\nБаланс 30 000 ₽",
    "Покупка 4276 7856 3468 1234: 1 250,50 ₽ Автомойка",
  ]) {
    const statement = parseBankNotice(raw, day);
    assert.deepEqual(statement.rows, [{ date: day, time: undefined, amountKopecks: 125050, merchant: "Автомойка", direction: "debit" }]);
    const review = await prepareReview(statement, { rules: {}, entries: [], last: null });
    const { items } = summarizeSelection(review.bank, review.rows);
    assert.equal(items.length, 1);
    assert.equal(items[0]?.merchant, "Автомойка");
    assert.equal(items[0]?.bank, "notice");
    firstFingerprint ??= items[0]?.fingerprint;
    assert.equal(items[0]?.fingerprint, firstFingerprint);
    assert.doesNotMatch(JSON.stringify(items.map(({ merchant }) => merchant)), /1234|4276|50 000|Остаток/iu);
  }
});

test("preserves an explicit purchase timestamp and rejects unrelated or ambiguous text", () => {
  const [row] = parseBankNotice("MIR-9799 10.12.26 9:05 Покупка 350 ₽ Автомойка", day).rows;
  assert.equal(row?.date, "2026-12-10");
  assert.equal(row?.time, "09:05");
  for (const raw of [
    "Покупка 350 ₽ Автомойка. Код подтверждения 332211",
    "Покупка 350 ₽ Автомойка. Баланс 700 ₽. Покупка 800 ₽ Лукойл",
    "Покупка 350 USD Автомойка. Баланс 700 ₽",
    "Покупка 31.02.2026 350 ₽ Автомойка",
    "Отмена. Покупка 350 ₽ Автомойка",
    "Не удалось оплатить. Покупка 350 ₽ Автомойка",
    "Не хватает средств. Покупка 350 ₽ Автомойка",
    "Доступно 350 ₽",
  ]) assert.throws(() => parseBankNotice(raw, day), /одну покупку/u);
});
