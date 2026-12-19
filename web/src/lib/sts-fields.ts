import { normalizeVin } from "./vin.ts";

export interface StsFields {
  name: string;
  vin: string;
  plate: string;
}

const lookalikes = "АВЕКМНОРСТУХ";
const latin = "ABEKMHOPCTYX";

function toLatin(value: string): string {
  return value.toUpperCase().replace(/[АВЕКМНОРСТУХ]/g, (letter) => latin[lookalikes.indexOf(letter)]!);
}

export function normalizeStsLabel(value: string): string {
  return value.toUpperCase().replace(/[ABEKMHOPCTYX]/g, (letter) => lookalikes[latin.indexOf(letter)]!);
}

const documentLabel = /^(?:государственн|регистрационн|идентификационн|vin\b|марка(?=[\s,:/]|$)|модель|тип\s|категори|год\s|шасси|кузов|цвет|мощност|экологическ|паспорт|собственник|владелец|адрес|особые\s|кем\s|дата\s|масса|разрешенн)/i;
export const stsVinLabel = /^(?:идентификационный\s+(?:номер|№)\s*(?:\(?\s*[VУ][IІ1][NМ]\s*\)?)?|vin)(?=[:\s]|$)[\s:;–—.=-]*/i;

function readField(lines: string[], label: RegExp): string {
  for (const [index, line] of lines.entries()) {
    const marker = label.exec(normalizeStsLabel(line));
    if (!marker) continue;
    const inline = line.slice(marker[0].length).replace(/^[\s:;–—.=-]+/, "").trim();
    if (inline && !documentLabel.test(normalizeStsLabel(inline))) return inline;
    const next = lines[index + 1];
    if (!inline && next && !documentLabel.test(normalizeStsLabel(next))) return next;
  }
  return "";
}

export function extractStsFields(text: string): StsFields {
  // Owner information is on the other side of current forms. Stop at its labels
  // if the user provides a photo that contains both sides.
  const lines = text.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  const ownerIndex = lines.findIndex((line) => /^(?:собственник|владелец|адрес)(?=[\s:(]|$)/i.test(normalizeStsLabel(line)));
  const carLines = ownerIndex < 0 ? lines : lines.slice(0, ownerIndex);

  const combined = readField(carLines, /^марка(?:\s*[,/]\s*|\s+и\s+|\s+)модель(?:\s+тс(?=[:\s]|$))?(?=[:\s]|$)/i);
  const make = readField(carLines, /^марка(?:\s+тс(?=[:\s]|$))?(?=[:\s]|$)(?!\s+модель)/i);
  const model = readField(carLines, /^модель(?:\s+тс(?=[:\s]|$))?(?=[:\s]|$)/i);
  const name = (combined || [make, model].filter(Boolean).join(" ")).replace(/\s+/g, " ");

  const vinText = readField(carLines, stsVinLabel);
  const vin = normalizeVin(toLatin(vinText).replace(/[\s-]/g, "")) ?? "";

  const plateText = readField(carLines, /^(?:(?:государственный\s+)?регистрационный\s+(?:номер|знак|№)|госномер)(?=[:\s]|$)/i);
  const plate = toLatin(plateText).replace(/[\s-]/g, "").replace(/RUS$/, "");
  const passengerPlate = /^[ABEKMHOPCTYX]\d{3}[ABEKMHOPCTYX]{2}\d{2,3}$/.test(plate);

  return {
    name: name.length <= 80 && /[\p{L}]/u.test(name) ? name : "",
    vin,
    plate: passengerPlate ? normalizeStsLabel(plate) : "",
  };
}
