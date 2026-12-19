import assert from "node:assert/strict";
import test from "node:test";
import { strFromU8, unzipSync } from "fflate";
import { expenseWorkbook } from "./expense-xlsx.ts";

test("Excel keeps money numeric and comments literal, including quoted multiline text", () => {
  const data = expenseWorkbook('date,category,amount_rub,liters,odometer_km,comment\n2026-03-08,fuel,15.50,,81000,"=1+2, ""x""\n<fuel> & wash"\n');
  const sheet = strFromU8(unzipSync(data)["xl/worksheets/sheet1.xml"]!);
  assert.match(sheet, /<c r="C2"><v>15\.50<\/v>/);
  assert.match(sheet, /<c r="E2"><v>81000<\/v>/);
  assert.match(sheet, /<c r="F2" t="inlineStr">/);
  assert.ok(sheet.includes('=1+2, "x"\n&lt;fuel&gt; &amp; wash'));
  assert.doesNotMatch(sheet, /<f[ >]/);
});

test("Excel rejects oversized tables rather than dropping late rows", () => {
  assert.throws(() => expenseWorkbook("date\n" + "2026-03-08\n".repeat(10001)), /CSV/);
});
