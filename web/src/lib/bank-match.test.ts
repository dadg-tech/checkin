import assert from "node:assert/strict";
import test from "node:test";
import type { BankEntry, BankHistory, BankSource } from "@shared/types";
import { matchBankStatement } from "./bank-match.ts";
import { parseBankCsv } from "./bank-csv.ts";
import type { BankRow } from "./bank-types.ts";

const date = "2026-11-30";
const amountKopecks = 285050;
const receipt: BankEntry = { expenseId: 1, date, amountKopecks, category: "fuel", comment: "Татнефть" };

function match(rows: Partial<BankRow>[], history: Partial<BankHistory> = {}, bank: BankSource = "tbank") {
  return matchBankStatement({
    bank, totalRows: rows.length, skipped: 0, warnings: [],
    rows: rows.map((row) => ({ date, amountKopecks, merchant: "TATNEFT AZS 147", direction: "debit", ...row })),
  }, { entries: [], rules: {}, last: null, ...history });
}

test("bank review retains only purchase fields, recognizes aliases, MCC and conflicting hints", async () => {
  const rows = await match([
    { merchant: "TATNEFT AZS 147 *4512 Баланс: 6210 руб.", reference: "private-id", categoryHint: "личная метка" },
    { merchant: "Станция", mcc: "5552" }, { merchant: "Сервис", mcc: "7538" },
    { merchant: "Город", categoryHint: "Парковки" }, { merchant: "Магазин", mcc: "5411" },
    { merchant: "Fit-Service", mcc: "7542" }, { merchant: "Ингосстрах" },
    { merchant: "Ингосстрах ОСАГО", mcc: "6300" },
  ]);
  assert.equal(rows[0]?.merchant, "Татнефть");
  assert.doesNotMatch(JSON.stringify(rows), /4512 Баланс|6210 руб|private-id|личная метка|AZS 147/);
  assert.deepEqual(rows.map((c) => [c.state, c.category]), [
    ["new", "fuel"], ["new", "fuel"], ["new", "service"], ["new", "parking"],
    ["other", undefined], ["review", "wash"], ["review", "insurance"], ["new", "insurance"],
  ]);
});

test("recognizes toll roads, parking and traffic fines by MCC and hints", async () => {
  const sources: Partial<BankRow>[] = [
    { merchant: "Toll Road", categoryHint: "ЦКАД" },
    { merchant: "Toll Road", categoryHint: "Транспондер" },
    { merchant: "Toll Road", categoryHint: "TOLL" },
    { merchant: "Toll Road", categoryHint: "TSKAD" },
    { merchant: "Toll Road", categoryHint: "WHSD" },
    { merchant: "Unknown Shop", mcc: "9222" },
    { merchant: "Fine Service" },
    { merchant: "Unknown Shop", categoryHint: "Штрафы ГИБДД" },
    { merchant: "Unknown Shop", categoryHint: "ГИС ГМП" },
    { merchant: "Unknown Shop", categoryHint: "МАДИ" },
    { merchant: "Unknown Shop", categoryHint: "FINE" },
    { merchant: "Unknown Shop", categoryHint: "Штраф" },
  ];
  const rows = await match(sources.map((row, index) => ({ ...row, reference: `op-${index}` })));
  assert.deepEqual(rows.map((c) => [c.state, c.category]), [
    ["new", "parking"], ["new", "parking"], ["new", "parking"], ["new", "parking"],
    ["new", "parking"], ["new", "other"], ["new", "other"], ["new", "other"],
    ["new", "other"], ["new", "other"], ["new", "other"], ["new", "other"],
  ]);
});

test("merchant rules and linked operations belong only to the supplied car", async () => {
  const [first] = await match([{}], { rules: { "ТАТНЕФТЬ": "wash" } });
  assert.equal(first?.category, "wash");
  const linked = { ...receipt, bank: "tbank" as const, fingerprint: first!.fingerprint };
  assert.equal((await match([{}], { entries: [linked] }))[0]?.state, "duplicate");
  const [otherCar] = await match([{}]);
  assert.equal(otherCar?.state, "new");
  assert.equal(otherCar?.category, "fuel");
  assert.equal((await match([{ merchant: "Магазин" }], {}, "notice"))[0]?.state, "review");
});

test("overlapping files identify repeated transactions independently of row order and labels", async () => {
  const [first, second] = await match([{ time: "08:00" }, { reference: "tx-1" }]);
  const repeated = await match([
    { date: "2026-12-01" }, { reference: "tx-1", merchant: "АЗС" },
    { time: "08:00:00", merchant: "tatneft azs-147" }, { reference: "tx-1" },
  ]);
  assert.match(first!.fingerprint, /^[0-9a-f]{64}$/);
  assert.equal(first!.fingerprint, repeated[2]?.fingerprint);
  assert.equal(second!.fingerprint, repeated[1]?.fingerprint);
  assert.notEqual(first!.fingerprint, repeated[0]?.fingerprint);
  assert.equal(repeated[3]?.state, "duplicate");
  assert.notEqual(second!.fingerprint, (await match([{ reference: "tx-1" }], {}, "alfa"))[0]?.fingerprint);
});

test("identical parking charges remain selectable, with a warning only for indistinguishable rows", async () => {
  const parking = { merchant: "MOSPARKING", time: "14:00" };
  const rows = await match([parking, { ...parking, time: "14:30" }, parking]);
  assert.deepEqual(rows.map((c) => c.state), ["new", "new", "review"]);
  assert.equal(new Set(rows.map((c) => c.fingerprint)).size, 3);
  const linked = { ...receipt, comment: "", category: "parking" as const, bank: "tbank" as const,
    time: "14:00", fingerprint: rows[0]!.fingerprint };
  const next = await match([parking, parking, { ...parking, time: "14:30" }], { entries: [linked] });
  assert.deepEqual(next.map((c) => c.state), ["duplicate", "review", "new"]);
  assert.equal(next[1]?.fingerprint, rows[2]?.fingerprint);
  const withPlaceholder = await match([{ ...parking, reference: "-" }, { ...parking, reference: "-" }]);
  assert.equal(withPlaceholder[1]?.state, "review");
});

test("link only one same-date and same-amount receipt, never a partial or ambiguous one", async () => {
  const [matched, repeated, nextDay] = await match([{}, { time: "12:00" }, { date: "2026-12-01" }], { entries: [receipt] });
  assert.equal(matched?.existing?.expenseId, receipt.expenseId);
  assert.equal(matched?.state, "matched");
  assert.equal(repeated?.state, "review");
  assert.equal(nextDay?.state, "new");
  for (const entries of [[{ ...receipt, amountKopecks: 200000 }], [receipt, { ...receipt, expenseId: 2 }]]) {
    const [candidate] = await match([{}], { entries });
    assert.equal(candidate?.state, "review");
    assert.equal(candidate?.existing, undefined);
  }
});

test("a statement and a notice can share one expense, with neither fingerprint lost", async () => {
  const [statement] = await match([{}]);
  const [notice] = await match([{}], {}, "notice");
  const a = { ...receipt, bank: "tbank" as const, fingerprint: statement!.fingerprint };
  const b = { ...receipt, bank: "notice" as const, fingerprint: notice!.fingerprint };
  assert.equal((await match([{}], { entries: [b] }))[0]?.state, "matched");
  assert.equal((await match([{}], { entries: [a] }, "notice"))[0]?.state, "matched");
  const history = { entries: [a, b] };
  assert.equal((await match([{}], history))[0]?.state, "duplicate");
  assert.equal((await match([{}], history, "notice"))[0]?.state, "duplicate");
  assert.equal((await match([{ reference: "different" }], history))[0]?.existing, undefined);
});

test("unknown notice can be linked to a unique unnamed receipt, without taking a match from a statement", async () => {
  const rows = [{ merchant: "SELENA" }];
  const history = { entries: [{ ...receipt, comment: "" }] };
  const [notice] = await match(rows, history, "notice");
  assert.equal(notice?.state, "matched");
  assert.equal(notice?.existing?.expenseId, receipt.expenseId);
  assert.equal(notice?.category, "fuel");
  const statement = await match([...rows, {}], history);
  assert.deepEqual(statement.map((c) => c.state), ["review", "matched"]);
});

test("T-Bank keeps the legacy reference columns and fingerprint for old CSV imports", async () => {
  const statement = parseBankCsv(new TextEncoder().encode(`Дата операции;Дата платежа;Номер карты;Статус;Сумма операции;Валюта операции;Сумма платежа;Валюта платежа;Кэшбэк;Категория;MCC;Описание;Номер операции
03.11.2026 9:42:13;04.11.2026;*0000;OK;-150,00;RUB;-150,00;RUB;10;Парковки;7523;Паркинг;999999`));
  assert.equal(statement.bank, "tbank");
  assert.equal(statement.rows[0]?.reference, undefined);
  const [candidate] = await matchBankStatement(statement, { entries: [], rules: {}, last: null });
  const legacyFingerprint = "2a329a15a8ae41a0a77e288843507039e8a6c0212dfcd679085214a1558e8440";
  assert.equal(candidate?.fingerprint, legacyFingerprint);
  const linked = {
    ...receipt, date: "2026-11-03", amountKopecks: 15000, category: "parking" as const,
    bank: "tbank" as const, fingerprint: legacyFingerprint,
  };
  assert.equal((await matchBankStatement(statement, { entries: [linked], rules: {}, last: null }))[0]?.state, "duplicate");
});

test("new bank sources keep their own fingerprints and detect reimports", async () => {
  const fingerprints = new Set<string>();
  for (const bank of ["vtb", "ozon", "yandex_pay", "raiffeisen"] as const) {
    const [candidate] = await match([{}], {}, bank);
    assert.match(candidate!.fingerprint, /^[0-9a-f]{64}$/);
    fingerprints.add(candidate!.fingerprint);
    const linked = { ...receipt, bank, fingerprint: candidate!.fingerprint };
    assert.equal((await match([{}], { entries: [linked] }, bank))[0]?.state, "duplicate");
  }
  assert.equal(fingerprints.size, 4);
});

test("full and partial refunds across a month boundary require review without changing the charge", async () => {
  for (const refund of [amountKopecks, 5050]) {
    const [credit, debit] = await match([{ date: "2026-12-01", amountKopecks: refund, direction: "refund" }, {}]);
    assert.equal(credit?.state, "refund");
    assert.equal(debit?.state, "review");
    assert.match(debit!.reason!, /возврат/);
    assert.equal(debit?.row.amountKopecks, amountKopecks);
  }
  const unrelated = await match([{ date: "2026-11-29", direction: "refund" }, {}, { merchant: "Другой", direction: "refund" }]);
  assert.equal(unrelated[1]?.state, "new");
  const repeated = await match([
    { time: "10:01", direction: "refund" }, { time: "10:01" },
    { time: "10:02", direction: "refund" }, { time: "09:51" },
  ]);
  assert.deepEqual(repeated.map((c) => c.state), ["refund", "review", "refund", "review"]);
});

test("toll, parking, and fine matching avoids false positives and flags conflicting fine hints for review", async () => {
  const [cafe, coffee, fee, parkingFine] = await match([
    { merchant: "CAFE M-4", mcc: "5812" },
    { merchant: "REFINED COFFEE", mcc: "5814" },
    { merchant: "ГОСПОШЛИНА ГИБДД", mcc: "9399" },
    { merchant: "ПАРКОВКИ РОССИИ ШТРАФ", mcc: "" },
  ]);
  assert.equal(cafe?.state, "other");
  assert.equal(coffee?.state, "other");
  assert.equal(fee?.state, "other");
  assert.equal(parkingFine?.state, "review");

  const [szkk] = await match(
    [{ merchant: "SZKK 12", mcc: "4784", amountKopecks: 50000 }],
    { entries: [{ expenseId: 77, date: "2026-11-30", amountKopecks: 50000, category: "parking", comment: "Автодор", merchant: "Автодор" }] },
  );
  assert.equal(szkk?.merchant, "СЗКК");
  assert.equal(szkk?.autoLink, undefined);
});
