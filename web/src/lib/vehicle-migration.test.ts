import assert from "node:assert/strict";
import test from "node:test";
import { currencies } from "./exchange.ts";
import { migrateVehicleCsv, migrateVehicleCsvAsync, type MigrationOptions } from "./vehicle-migration.ts";

const settings: MigrationOptions = {
  source: "lubelogger-fuel", dateOrder: "mdy", decimal: ".", delimiter: ",",
  distance: "mi", volume: "us-gal", currency: "USD",
};
const gas = "Date,Odometer,FuelConsumed,Cost,FuelEconomy,IsFillToFull,MissedFuelUp,Notes,Tags";
const service = "Date,Description,Cost,Notes,Odometer,Tags";
const vehicle = "## Vehicle\nName,ImportCSVDateFormat,TankCount\nSample,yyyy-MM-dd,1";
const log = "## Log\nData,Odo (mi),Fuel (us gallons),Full,Price (optional),Notes (optional),Missed,TankNumber";
const costs = "## CostCategories\nCostTypeID,Name\n2,Service\n## Costs\nCostTitle,Date,Odo,CostTypeID,Notes,Cost,isTemplate";
const fuelio: MigrationOptions = { ...settings, source: "fuelio", dateOrder: "ymd" };

test("five years of equivalent expense history from two independent export layouts", () => {
  const logs = [vehicle, log];
  const bills = [costs];
  const fills = [gas];
  const jobs = [service];
  for (let i = 0; i < 60; i++) {
    const year = 2021 + Math.floor(i / 12);
    const month = String(1 + i % 12).padStart(2, "0");
    const miles = 12000 + i * 500;
    for (const day of ["03", "17"]) {
      logs.push([year+"-"+month+"-"+day, miles, 10, 1, "31.25", "Fuel", 0, 1].join(","));
      fills.push([month+"/"+day+"/"+year+" 12:00:00 AM", miles, 10, "31.25", "", true, false, "Fuel", ""].join(","));
    }
    bills.push(["Oil change", year+"-"+month+"-25", miles, 2, "Oil", 70, 0].join(","));
    jobs.push([month+"/25/"+year, "Oil change", 70, "Oil", miles, ""].join(","));
  }
  const a = migrateVehicleCsv(logs.concat(bills).join("\n"), fuelio);
  const b = migrateVehicleCsv(fills.join("\n"), settings);
  const c = migrateVehicleCsv(jobs.join("\n"), { ...settings, source: "lubelogger-service" });
  assert.equal(a.count, 180);
  assert.equal(a.totalMinor, 795000);
  assert.equal(a.totalMinor, b.totalMinor+c.totalMinor);
  assert.ok(a.csv && b.csv && c.csv);
  assert.equal(a.csv,b.csv + c.csv.slice(c.csv.indexOf("\n") + 1));
  assert.match(a.csv, /2021-01-03,fuel,31.25,37.854,19312,"Fuel",1,0/);
  assert.match(a.csv, /2025-12-25,service,70.00,,66788,"Oil change — Oil",,/);
});

test("explicit date and decimal conventions, gallons, quoted multiline text and currency headers", () => {
  for (const currency of currencies) {
    const parsed = migrateVehicleCsv(gas.replaceAll(",", ";")+'\r\n29.02.2024;1000;1;1,01;;False;True;"a;""b""\nc";tag',
      { ...settings, currency, delimiter: ";", decimal: ",", dateOrder: "dmy", distance: "km", volume: "imp-gal" });
    assert.equal(parsed.totalMinor, 101);
    assert.ok(parsed.csv?.includes("amount_"+currency.toLowerCase()+","));
    assert.ok(parsed.csv?.includes('2024-02-29,fuel,1.01,4.546,1000,"a;""b""\nc",0,1'));
    assert.equal(parsed.diagnostics[0]?.code,"metadata-excluded");
  }
});

test("never returns a partial file for ambiguity or unsupported records", () => {
  for (const [row, expected] of [
    ["2/29/2025,99,1,2,,true,true,,","invalid-date"],
    ["2/28/2025,99,1,2.555,,true,true,,","invalid-total-cost"],
    ["2/28/2025,99,1,,,true,true,,","invalid-total-cost"],
    ["2/28/2025,99,1,2,,maybe,true,,","invalid-fuel-flags"],
    ['2/28/2025,99,1,2,,true,true,"unfinished,',"invalid-csv"],
  ] as const) {
    const r = migrateVehicleCsv(gas+"\n2/1/2025,50,1,2,,true,false,,\n"+row,settings);
    assert.equal(r.csv,null);
    assert.equal(r.diagnostics.at(-1)?.code,expected);
  }
  assert.equal(migrateVehicleCsv(gas+",StartingSoc",settings).diagnostics[0]?.code,"electric-vehicle");
  assert.equal(migrateVehicleCsv(gas,{...settings,currency:"JPY"}).csv,null);
});

test("Fuelio validates declared units, dates and categories and rejects recurring templates", () => {
  const src = [vehicle,log,"2021-01-01,100,10,0,55,Test,1,1",costs,"Work,2021-01-02,105,2,Test,60,0"].join("\n");
  const custom = src.replace("2,Service","2,Custom");
  for (const [input, code] of [
    [src.replace("(mi)","(km)"),"unit-mismatch"],
    [src.replace("yyyy-MM-dd","dd.MM.yyyy"),"date-order-mismatch"],
    [custom,"unmapped-category"],
    [src.slice(0,-1)+"1","recurring-template"],
    [src+"\n"+vehicle,"unsupported-or-repeated-section"],
  ] as const) {
    const r = migrateVehicleCsv(input,fuelio);
    assert.equal(r.csv,null);
    assert.ok(r.diagnostics.some(d=>d.code===code));
  }
  assert.equal(migrateVehicleCsv(custom,{...fuelio,categoryMap:{Custom:"other"}}).count,2);
});

test("unmapped category names remain available locally without silently falling back", () => {
  const input = [vehicle, costs.replace("2,Service", "2,__proto__"), "Oil,2023-07-25,1234,2,,7,0"].join("\n");
  const review = migrateVehicleCsv(input, fuelio);
  assert.equal(review.csv, null);
  assert.equal(review.diagnostics.find(d => d.code === "unmapped-category")?.categoryName, "__proto__");
  assert.match(migrateVehicleCsv(input, { ...fuelio, categoryMap: { ["__proto__"]: "service" } }).csv!, /2023-07-25,service,7.00/);
});

test("a missing fill-to-full flag stays unknown instead of creating a fictitious full tank", () => {
  const input = "Date,Odometer,FuelConsumed,Cost\n12/31/2025,10000,20,57.00";
  const result = migrateVehicleCsv(input, settings);
  assert.match(result.csv!, /missed_previous,tank_status\r\n/);
  assert.match(result.csv!, /,,unknown\r\n$/);
});

test("a declared currency cannot be silently relabeled as the destination ledger", () => {
  for (const column of ["Currency Code", "CURRENCY-CODE", "Currency_Code", "CCY", "ISO Currency", "код валюты", "Валюта", "Код_валюты"]) {
    const input = gas + "," + column + "\n01/01/2025,1000,10,25,0,true,false,,,USD";
    assert.equal(migrateVehicleCsv(input, { ...settings, currency: "EUR" }).csv, null, column);
  }
});

test("LubeLogger service rejects a Russian currency-code header before conversion", () => {
  const result = migrateVehicleCsv("Date,Description,Cost,код валюты\n12/31/2025,Oil change,25,USD",
    { ...settings, source: "lubelogger-service", currency: "EUR" });
  assert.equal(result.csv, null);
  assert.ok(result.diagnostics.some(item => item.code === "explicit-source-currency"));
});

test("migrateVehicleCsvAsync matches sync output across chunks and honors AbortSignal", async () => {
  const rows = [gas];
  for (let i = 0; i < 900; i++) {
    const month = String(1 + (i % 12)).padStart(2, "0");
    const day = String(1 + (i % 28)).padStart(2, "0");
    rows.push(`${month}/${day}/2024,${10000 + i * 10},10,30.50,,true,false,Fill ${i},`);
  }
  const input = rows.join("\n");
  const syncResult = migrateVehicleCsv(input, settings);
  const asyncResult = await migrateVehicleCsvAsync(input, settings);
  assert.deepEqual(asyncResult, syncResult);

  const controller = new AbortController();
  const pending = migrateVehicleCsvAsync(input, settings, controller.signal);
  controller.abort();
  assert.equal(await pending, null);
});
