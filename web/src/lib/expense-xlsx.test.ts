import assert from "node:assert/strict";
import test from "node:test";
import { strFromU8, unzipSync } from "fflate";
import { downloadExpenses, expenseWorkbook, expenseWorkbookAsync } from "./expense-xlsx.ts";

test("Excel keeps money numeric and comments literal, including quoted multiline text", () => {
  const data = expenseWorkbook('date,category,amount_rub,liters,odometer_km,comment\n2026-03-08,fuel,15.50,,81000,"=1+2, ""x""\n<fuel> & wash"\n');
  const files = unzipSync(data);
  const types = strFromU8(files["[Content_Types].xml"]!);
  assert.ok(types.includes('ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"'));
  const sheet = strFromU8(files["xl/worksheets/sheet1.xml"]!);
  assert.match(sheet, /<c r="C2"><v>15\.50<\/v>/);
  assert.match(sheet, /<c r="E2"><v>81000<\/v>/);
  assert.match(sheet, /<c r="F2" t="inlineStr">/);
  assert.ok(sheet.includes('=1+2, "x"\n&lt;fuel&gt; &amp; wash'));
  assert.doesNotMatch(sheet, /<f[ >]/);
});

test("async Excel workbook produces valid worksheet XML", async () => {
  const data = await expenseWorkbookAsync("date,category,amount_rub,liters,odometer_km,comment\n2026-03-08,fuel,15.50,,81000,ok\n");
  const files = unzipSync(data);
  const sheet = strFromU8(files["xl/worksheets/sheet1.xml"]!);
  assert.match(sheet, /<c r="C2"><v>15\.50<\/v>/);
  assert.match(sheet, /<c r="F2" t="inlineStr"><is><t xml:space="preserve">ok<\/t><\/is><\/c>/);
});

test("Excel rejects oversized tables rather than dropping late rows", () => {
  assert.throws(() => expenseWorkbook("date\n" + "2026-03-08\n".repeat(10001)), /CSV/);
});

test("Excel export explains an expired login", async (context) => {
  context.mock.method(globalThis, "fetch", async () => Response.json({ error: { code: "reauth_required" } }, { status: 403 }));
  await assert.rejects(downloadExpenses("/expenses.csv"), /Войдите заново/);
});
