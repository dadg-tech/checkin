import assert from "node:assert/strict";
import { test } from "node:test";
import { extractStsFields } from "./sts-fields.ts";

test("reads an STS with values beside or below printed labels", () => {
  assert.deepEqual(extractStsFields([
    "Государственный регистрационный номер",
    "A 123 BC 777 RUS",
    "Идентификационный номер (VIN): WBА5R11000А123456",
    "Mapka: BMW",
    "Модель: 320Li",
    "Тип ТС: легковой",
  ].join("\n")), { name: "BMW 320Li", vin: "WBA5R11000A123456", plate: "А123ВС777" });
});

test("returns partial fields instead of inventing a VIN or plate", () => {
  assert.deepEqual(extractStsFields([
    "Марка, модель: LADA VESTA",
    "VIN: WBA5R11000A12345I",
    "Госномер: А1234ВС77",
  ].join("\n")), { name: "LADA VESTA", vin: "", plate: "" });
});

test("does not copy text from the owner side into car fields", () => {
  assert.deepEqual(extractStsFields([
    "Марка, модель",
    "Собственник (владелец)",
    "Иванов Иван Иванович",
    "Адрес: VIN 17",
  ].join("\n")), { name: "", vin: "", plate: "" });
});
