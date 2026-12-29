import test from "node:test";
import assert from "node:assert/strict";
import { prepareReview, readBankFile, reconciliationForMonth, statementRange, summarizeSelection } from "./bank-review.ts";
import { parseBankCsv } from "./bank-csv.ts";
import type { BankStatement } from "./bank-types.ts";
import { parseGarageDeepLink } from "./garage-link.ts";
import type { BankEntry, BankHistory } from "@shared/types";

const noticeStatement = (date: string): BankStatement => ({
  bank: "notice",
  rows: [{ date, amountKopecks: 123456, merchant: "TATNEFT", direction: "debit" }],
  totalRows: 1,
  skipped: 0,
  warnings: [],
});

const fuel: BankEntry = {
  expenseId: 7, amountKopecks: 123456, category: "fuel", date: "2026-04-06", comment: "Татнефть",
};
const history: BankHistory = { entries: [fuel], rules: {}, last: null };

test("only selected debits reach the API, and linking a purchase does not increase the total", async () => {
  const statement = parseBankCsv(new TextEncoder().encode(`Дата операции;Валюта;Приход;Расход;Описание операции;Референс проводки
06.04.2026;RUR;;1234,56;TATNEFT;SECRET1
03.04.2026;RUR;;90,50;MOSPARKING;SECRET2
05.04.2026;RUR;10;;Возврат магазин;SECRET3
03.04.2026;RUR;;105,50;PERSONAL;SECRET4`));
  assert.deepEqual(statementRange(statement), { from: "2026-04-01", to: "2026-04-30" });
  const review = await prepareReview(statement, history);
  assert.deepEqual(review.rows.map((r) => r.selected), [false, true, false, false]);
  assert.deepEqual(review.remaining, []);
  const [match, parking, refund] = review.rows;
  match!.selected = true;
  refund!.selected = true;
  parking!.remember = true;
  const { amount, linked, items, error } = summarizeSelection(review.bank, review.rows);
  assert.equal(amount, 9050);
  assert.equal(error, "");
  assert.equal(linked, 1);
  assert.deepEqual(items.map((i) => [i.category, i.amountKopecks, i.linkExpenseId, i.remember]), [
    ["fuel", 123456, 7, undefined], ["parking", 9050, undefined, true],
  ]);
  assert.doesNotMatch(JSON.stringify(items), /PERSONAL|SECRET|Возврат/);
  match!.link = false;
  assert.equal(summarizeSelection(review.bank, review.rows).amount, 132506);
});

test("reconciliation counts a linked journal entry only once across sources", async () => {
  const statement = noticeStatement("2026-04-06");
  assert.deepEqual(statementRange(statement), { from: fuel.date, to: fuel.date });
  const fingerprint = (await prepareReview(statement, history)).rows[0]!.candidate.fingerprint;
  const other = { ...fuel, expenseId: 8, comment: "Другое" };
  const review = await prepareReview(statement, {
    ...history, entries: [{ ...fuel, fingerprint, bank: "notice" }, { ...fuel, bank: "tbank" }, other],
  });
  assert.equal(review.rows[0]!.candidate.state, "duplicate");
  assert.deepEqual(review.remaining, [other]);
  review.rows[0]!.selected = true;
  assert.deepEqual(summarizeSelection(review.bank, review.rows).items, []);
});

test("bank deep links require an explicit flag and keep the target garage", () => {
  assert.deepEqual(parseGarageDeepLink("?car=53&tab=expenses&bank=1"), { carId: 53, tab: "expenses", bank: true });
  assert.deepEqual(parseGarageDeepLink("?car=53&tab=expenses"), { carId: 53, tab: null });
  assert.equal(parseGarageDeepLink("?car=-1&tab=expenses&bank=1")?.carId, null);
  assert.deepEqual(parseGarageDeepLink("?car=53&tab=expenses&bank=1&month=2025-12"), {
    carId: 53, tab: "expenses", bank: true, month: "2025-12",
  });
  for (const month of ["", "2025-1", "2025-00", "2025-13", "2025-12-01"]) {
    assert.deepEqual(parseGarageDeepLink("?car=53&tab=expenses&bank=1&month=" + month), { carId: 53, tab: null });
  }
});

test("a monthly link limits both ledger and import but still detects later refunds", async () => {
  const statement = parseBankCsv(new TextEncoder().encode(`Дата операции;Валюта;Приход;Расход;Описание операции
01.05.2024;RUR;590;;Возврат Автомойка
17.04.2024;RUR;;590;Автомойка
14.04.2024;RUR;;99;MOSPARKING
31.03.2024;RUR;;1234,56;TATNEFT`));
  const month = "2024-04";
  assert.throws(() => statementRange(statement, "2023-04"), /апрель 2023/);
  assert.deepEqual(statementRange(statement, month), { from: "2024-04-01", to: "2024-04-30" });
  const review = await prepareReview(statement, { ...history, monthRevisions: { [month]: 12 } }, month);
  assert.deepEqual(review.months, [month]);
  assert.deepEqual(review.rows.map(({ index, candidate }) => [index, candidate.state]), [[0, "review"], [1, "new"]]);
  const { items } = summarizeSelection(review.bank, review.rows);
  assert.deepEqual(items.map((i) => i.date), ["2024-04-14"]);
  assert.deepEqual(reconciliationForMonth(review, month, items), { month, revision: 12 });
  assert.equal(reconciliationForMonth(review, "", items), undefined);
  assert.equal(reconciliationForMonth(review, month, []), undefined);
  assert.equal(reconciliationForMonth({ ...review, warnings: ["ошибка разбора"] }, month, items), undefined);
});

test("a reconciliation without new items requires a real, unchanged statement match", async () => {
  const statement = parseBankCsv(new TextEncoder().encode(`Дата операции;Валюта;Приход;Расход;Описание операции
06.04.2026;RUR;;1234,56;TATNEFT`));
  const month = "2026-04";
  const { fingerprint } = (await prepareReview(statement, history)).rows[0]!.candidate;
  const entry = { ...fuel, bank: statement.bank, fingerprint };
  const duplicate = await prepareReview(statement, { ...history, entries: [entry] });
  assert.deepEqual(reconciliationForMonth(duplicate, month, []), { month, revision: 0, existingFingerprint: fingerprint });
  for (const patch of [{ date: "2026-04-05" }, { amountKopecks: 1 }, { bank: "notice" as const }]) {
    const changed = await prepareReview(statement, { ...history, entries: [{ ...entry, ...patch }] });
    assert.equal(reconciliationForMonth(changed, month, []), undefined);
  }
  const notice = await prepareReview(noticeStatement(fuel.date), { ...history, entries: [] });
  assert.equal(reconciliationForMonth(notice, month, summarizeSelection(notice.bank, notice.rows).items), undefined);
});

test("a monthly comparison includes journal entries before and after the first and last purchases", async () => {
  const statement = parseBankCsv(new TextEncoder().encode(`Дата операции;Валюта;Приход;Расход;Описание операции
15.02.2024;RUR;;1234,56;TATNEFT`));
  assert.deepEqual(statementRange(statement), { from: "2024-02-01", to: "2024-02-29" });
  const review = await prepareReview(statement, {
    ...history,
    entries: ["2024-02-01", "2024-02-29"].map((date, i) => ({ ...fuel, date, expenseId: i + 1 })),
  });
  assert.deepEqual(review.remaining.map((r) => r.date), ["2024-02-01", "2024-02-29"]);
});

test("an edited bank amount stays visible for review and prevents a false mark even with other purchases", async () => {
  const statement = parseBankCsv(new TextEncoder().encode(`Дата операции;Валюта;Приход;Расход;Описание операции
06.04.2026;RUR;;1234,56;TATNEFT
07.04.2026;RUR;;500;MOSPARKING`));
  const { fingerprint } = (await prepareReview(statement, history)).rows[0]!.candidate;
  const changed = { ...fuel, bank: statement.bank, fingerprint, amountKopecks: 120000 };
  const review = await prepareReview(statement, { ...history, entries: [changed] });
  assert.equal(review.rows[0]!.candidate.state, "changed");
  assert.equal(review.rows[0]!.candidate.existing, changed);
  const { items } = summarizeSelection(review.bank, review.rows);
  assert.deepEqual(items.map((item) => item.amountKopecks), [50000]);
  assert.equal(reconciliationForMonth(review, "2026-04", items), undefined);
});

test("readBankFile auto-detects bank table format even without a file extension", async () => {
  const raw = "Дата операции;Валюта;Приход;Расход;Описание операции\n06.04.2026;RUR;;1234,56;TATNEFT";
  const statement = await readBankFile(new File([raw], "bank-export"));
  assert.equal(statement.bank, "alfa");
  assert.equal(statement.rows.length, 1);
  assert.equal(statement.rows[0]?.amountKopecks, 123456);
});

test("notification link keeps its destination and requires an explicit car", () => {
  const notification = "ABCDEFGHIJKLMNOPQRSTUVWXYZA";
  assert.deepEqual(parseGarageDeepLink(`?car=53&tab=expenses&bank=1&month=2026-11&notification=${notification}`), {
    carId: 53, tab: "expenses", bank: true, month: "2026-11", notification,
  });
  assert.deepEqual(parseGarageDeepLink(`?tab=expenses&bank=1&notification=${notification}`), {
    carId: undefined, tab: "expenses", bank: true,
  });
  assert.deepEqual(parseGarageDeepLink("?car=53&tab=expenses&bank=1&notification=unknown"), {
    carId: 53, tab: "expenses", bank: true,
  });
});

test("a posting date across a month boundary preselects the receipt link and reimports by fingerprint", async () => {
  const statement = { ...noticeStatement("2026-05-01"), bank: "sber" as const };
  const receipt = { ...fuel, date: "2026-04-29", receipt: true };
  assert.deepEqual(statementRange(statement, "2026-05"), { from: "2026-04-29", to: "2026-05-31" });
  const review = await prepareReview(statement, { ...history, entries: [receipt] }, "2026-05");
  const selection = summarizeSelection(review.bank, review.rows);
  assert.equal(selection.linked, 1);
  assert.equal(selection.amount, 0);
  assert.equal(selection.items[0]?.date, "2026-05-01");
  assert.equal(selection.items[0]?.linkExpenseId, receipt.expenseId);

  const fingerprint = selection.items[0]!.fingerprint;
  const repeated = await prepareReview(statement, {
    ...history, entries: [{ ...receipt, bank: "sber", fingerprint }],
  });
  assert.equal(repeated.rows[0]?.candidate.state, "duplicate");
  assert.deepEqual(reconciliationForMonth(repeated, "2026-05", []), {
    month: "2026-05", revision: 0, existingFingerprint: fingerprint,
  });
});

test("nearby receipt matching requires an exact total and a unique compatible receipt and charge", async () => {
  const statement = { ...noticeStatement("2026-05-01"), bank: "sber" as const };
  const receipt = { ...fuel, date: "2026-05-03", receipt: true };
  for (const entries of [
    [{ ...receipt, category: "wash" as const }],
    [{ ...receipt, comment: "Лукойл" }],
    [{ ...receipt, date: "2026-05-04" }],
    [{ ...receipt, amountKopecks: receipt.amountKopecks + 1 }],
    [receipt, { ...receipt, expenseId: 80 }],
  ]) {
    const { rows } = await prepareReview(statement, { ...history, entries });
    assert.equal(rows[0]?.candidate.existing, undefined);
  }
  for (const row of [
    { ...statement.rows[0]!, date: "2026-05-02" },
    { ...statement.rows[0]!, direction: "refund" as const, date: "2026-05-02" },
  ]) {
    const review = await prepareReview({ ...statement, rows: [...statement.rows, row] }, { ...history, entries: [receipt] });
    assert.ok(review.rows.every((r) => !r.selected));
  }
});

test("a charge outside the selected month still makes a nearby receipt link ambiguous", async () => {
  const statement = { ...noticeStatement("2026-05-01"), bank: "sber" as const };
  statement.rows.push({ ...statement.rows[0]!, date: "2026-04-30" });
  const review = await prepareReview(statement, {
    ...history, entries: [{ ...fuel, date: "2026-04-30", receipt: true }],
  }, "2026-05");
  assert.equal(review.rows.length, 1);
  assert.equal(review.rows[0]?.candidate.state, "review");
  assert.equal(review.rows[0]?.selected, false);
});

test("an email receipt backs a next-day statement link and reconciliation", async () => {
  const statement = parseBankCsv(new TextEncoder().encode(`Дата операции;Валюта;Приход;Расход;Описание операции
07.04.2026;RUR;;1234,56;TATNEFT`));
  // Bank history marks confirmed email receipts with receipt; confirmed notices lack it.
  const receipt = { ...fuel, comment: "ОФД · Татнефть", receipt: true };
  const notice = { ...fuel, expenseId: 8, comment: "Уведомление банка · Татнефть" };
  const review = await prepareReview(statement, { ...history, entries: [notice, receipt] });
  const row = review.rows[0]!;
  assert.equal(row.candidate.state, "matched");
  assert.equal(row.selected, true);
  assert.equal(row.link, true);
  const selection = summarizeSelection(review.bank, review.rows);
  assert.equal(selection.amount, 0);
  assert.equal(selection.items[0]!.linkExpenseId, receipt.expenseId);
  assert.deepEqual(review.remaining, [notice]);

  const fingerprint = row.candidate.fingerprint;
  const posted = await prepareReview(statement, {
    ...history, entries: [{ ...receipt, bank: statement.bank, fingerprint }],
  });
  assert.equal(posted.rows[0]!.candidate.state, "duplicate");
  assert.equal(posted.existing.get("2026-04"), fingerprint);

  const noticeOnly = await prepareReview(statement, { ...history, entries: [notice] });
  assert.equal(noticeOnly.rows[0]!.candidate.state, "new");
  assert.equal(noticeOnly.rows[0]!.link, false);
});
