import type { ServiceZone } from "@shared/types";
import { containsVin, parseShopUrl, parseTireSizes } from "./shop-links.ts";

export type PartsStoreKind = "exist" | "autodoc" | "emex" | "ozon" | "wildberries" | "kolesa-darom" | "generic";

export interface ParsedCartPart {
  id: string;
  store: PartsStoreKind;
  manufacturer: string;
  sku: string;
  name: string;
  quantity: number;
  amountKopecks: number | null;
  priceIsTotal?: boolean;
  zone: ServiceZone;
  purchaseUrl: string;
}

export interface PartsCartResult {
  store: PartsStoreKind;
  items: ParsedCartPart[];
  skippedLines: number;
}

type Draft = Omit<ParsedCartPart, "id" | "store" | "zone"> & { size?: string };

const stores: [PartsStoreKind, RegExp][] = [
  ["kolesa-darom", /(?:^|[\s./])kolesa-darom\.ru\b|кол[её]са даром/i],
  ["exist", /(?:^|[\s./])exist(?:\.ru|(?=\s|$))/i],
  ["autodoc", /(?:^|[\s./])autodoc(?:\.ru|(?=\s|$))|автодок/i],
  ["emex", /(?:^|[\s./])emex(?:\.ru|(?=\s|$))|эмекс/i],
  ["ozon", /(?:^|[\s./])ozon(?:\.ru|(?=\s|$))|озон/i],
  ["wildberries", /(?:^|[\s./])(?:wildberries(?:\.ru|(?=\s|$))|wb(?:\.ru|(?=\s|$)))|вайлдберриз/i],
];
const zones: [ServiceZone, RegExp][] = [
  ["brakes", /тормоз|колодк|суппорт|brake/],
  ["wheels", /шин[аы]|покрыш|кол[её]с|шиномонтаж|tyre|tire|wheel/],
  ["transmission", /кпп|коробк|трансмис|сцеплен|раздат|вариатор|atf|clutch/],
  ["electrical", /аккумулятор|генератор|стартер|предохранител|ламп|катушк|battery/],
  ["body", /бампер|кузов|крыл|крыш[аиу]|двер|капот|стекло|дворник|стеклоочистител|зеркало/],
  ["rear", /задн|rear/],
  ["front", /передн|подвеск|амортизатор|стойк|сайлентблок|рычаг|шаров|рулев|front/],
];
const urlPattern = /https?:\/\/[^\s<>|"]+/i;
const labelPattern = /^(артикул(?: товара| ozon| wb)?|код товара|sku|производитель|бренд|марка|наименование|название|товар|количество|кол-во|цена(?: за шт\.)?|стоимость|сумма|ссылка|url)\s*:\s*(.*)$/;
const metadata = /^(?:итого|всего|доставка|самовывоз|к оплате|скидка|промокод|оплачено|оформить заказ|статус|продавец|покупатель|адрес|дата|заказ|корзина|чек|электронный чек|кассовый чек|инн|ндс|фн|фд|фп|vin|вин)(?:$|[\s:№#|])|^(?:артикул|производитель|бренд|наименование|товар|название)[\s|]+.*(?:артикул|производитель|наименование|цена|количество|кол-во)/;
const orderSummary = /^(?:сумма (?:заказа|покупки|корзины|товаров|к оплате|со скидкой)|общая (?:сумма|стоимость)|(?:стоимость|цена|сумма) доставки|подытог|промежуточный итог)(?:$|[\s:])/;
const quantityPattern = /(?:^|\s)[×xх]?\s*(\d+)\s*(?:шт\.?|ед\.?)(?:\s+|$)/i;
const timesPattern = /(?:^|\s)(\d+)\s*[×xх]\s*/gi;
const quantityAtEnd = /\s+[×xх]\s*(\d+)$/i;
const priceSuffix = /(?:^|\s)((?:\d{1,3}(?: \d{3})+|\d+)(?:[,.]\d{1,2})?)\s*(?:₽|руб(?:\.|лей)?|rub)?$/i;
const currencySuffix = /(?:₽|руб(?:\.|лей)?|rub)$/i;
const siteHeading = /^(?:(?:интернет-магазин|магазин)\s+)?(?:exist(?:\.ru)?|autodoc(?:\.ru)?|автодок|emex(?:\.ru)?|эмекс|ozon(?:\.ru)?|озон|wildberries(?:\.ru)?|wb(?:\.ru)?|вайлдберриз|kolesa-darom(?:\.ru)?|кол[её]са даром)(?:\s*[-–—:]\s*|\s+)?(?:корзина|заказ|чек)?$/i;

const clean = (value: string) => value.replace(/[\x00-\x1f\x7f-\x9f]/g, " ").replace(/\s+/g, " ").trim();
const limit = (value: string, size: number) => Array.from(clean(value)).slice(0, size).join("").trim();

function safeSku(value: string): string {
  const sku = clean(value);
  return containsVin(sku) ? "" : limit(sku, 80);
}

function safeUrl(value: string): string {
  if (/[<>]/.test(value) || new TextEncoder().encode(value).length > 2048
    || /^https:\/\/[^/?#]*(?:@|:(?=[/?#]|$))/i.test(value) || !parseShopUrl(value)) return "";
  return value.replace(/^https:/i, "https:");
}

function readQuantity(value: string): number {
  const quantity = Number(value);
  return Number.isSafeInteger(quantity) && quantity > 0 && quantity <= 1_000_000 ? quantity : 1;
}

function readPrice(value: string): number | null {
  const match = value.match(priceSuffix);
  if (!match || match.index !== 0) return null;
  const [rubles, fraction = ""] = match[1]!.replaceAll(" ", "").split(/[,.]/);
  const amount = Number(rubles) * 100 + Number(fraction.padEnd(2, "0"));
  return Number.isSafeInteger(amount) ? amount : null;
}

function draft(name = ""): Draft {
  return { name, manufacturer: "", sku: "", quantity: 1, amountKopecks: null, purchaseUrl: "" };
}

function splitName(value: string, tire: boolean): Draft {
  if (tire || parseTireSizes(value).length) return draft(value);
  const words = value.split(" ");
  // A numeric or mixed article before the description can span several words.
  const cyrillic = words.findIndex(word => /[а-яё]/i.test(word));
  let skuStart = words.findIndex((word, i) => i > 0 && (cyrillic < 0 || i < cyrillic)
    && /^[a-z0-9._/-]+$/i.test(word) && /\d/.test(word));
  if (skuStart < 0) return draft(value);
  if (cyrillic > skuStart && skuStart > 1 && /^\d+$/.test(words[skuStart]!)
    && /^[A-Z]{1,3}$/.test(words[skuStart - 1]!)) skuStart--;
  const skuEnd = cyrillic > skuStart ? cyrillic : skuStart + 1;
  const sku = words.slice(skuStart, skuEnd).join(" ");
  const part = draft(words.slice(skuEnd).join(" "));
  if (!part.name) return draft(value);
  part.sku = safeSku(sku);
  part.manufacturer = words.slice(0, skuStart).join(" ");
  return part;
}

type CartColumns = { name: number; brand: number; sku: number; quantity: number; price: number; priceIsTotal?: boolean };

const defaultColumns: CartColumns = { name: 2, brand: 0, sku: 1, quantity: 3, price: 4 };
const cells = (raw: string) => raw.split(/\t|\|/).map(clean);

function tableHeader(fields: string[]): CartColumns | null {
  const columns: CartColumns = { name: -1, brand: -1, sku: -1, quantity: -1, price: -1 };
  for (const [index, field] of fields.entries()) {
    const match = (field.toLowerCase() + ":").match(labelPattern);
    if (!match || match[2]) continue;
    const label = match[1]!;
    if (/^(наименование|название|товар)$/.test(label)) columns.name = index;
    else if (/^(артикул|код|sku)/.test(label)) columns.sku = index;
    else if (/^(производитель|бренд|марка)$/.test(label)) columns.brand = index;
    else if (label.startsWith("кол")) columns.quantity = index;
    else if (/^(цена|стоимость|сумма)/.test(label)) {
      columns.price = index;
      columns.priceIsTotal = /^(стоимость|сумма)/.test(label);
    }
  }
  return columns.name >= 0 && (columns.brand >= 0 || columns.sku >= 0 || columns.quantity >= 0 || columns.price >= 0)
    ? columns : null;
}

function parseRow(raw: string, header: CartColumns | null, tire: boolean): Draft | null {
  const fields = cells(raw);
  const columns = header ?? defaultColumns;
  const name = fields[columns.name] ?? "";
  const manufacturer = fields[columns.brand] ?? "";
  const sku = fields[columns.sku] ?? "";
  if (fields.length > 1 && (header || manufacturer || sku) && /\p{L}/u.test(name)) {
    const part = draft(name);
    part.manufacturer = manufacturer;
    part.sku = safeSku(sku);
    part.quantity = readQuantity(fields[columns.quantity]?.match(/^\d+(?=\s*(?:шт\.?|ед\.?)?$)/i)?.[0] ?? "");
    part.amountKopecks = readPrice(fields[columns.price] ?? "");
    if (columns.priceIsTotal) part.priceIsTotal = true;
    return part;
  }

  const line = clean(fields.join(" "));
  for (const times of line.matchAll(timesPattern)) {
    const amount = readPrice(line.slice(times.index + times[0].length).trim());
    if (amount !== null) {
      const part = splitName(line.slice(0, times.index).trim(), tire);
      part.quantity = readQuantity(times[1]!);
      part.amountKopecks = amount;
      return part;
    }
  }
  const quantity = line.match(quantityPattern);
  const price = line.match(priceSuffix);
  if (quantity?.index !== undefined) {
    const part = splitName(line.slice(0, quantity.index).trim(), tire);
    part.quantity = readQuantity(quantity[1]!);
    part.amountKopecks = readPrice(line.slice(quantity.index + quantity[0].length).trim());
    return part;
  }
  if (price?.index !== undefined && (currencySuffix.test(line) || fields.length > 1)) {
    const title = line.slice(0, price.index).trim();
    const ending = title.match(quantityAtEnd);
    const part = splitName(ending ? title.slice(0, ending.index).trim() : title, tire);
    part.quantity = readQuantity(ending?.[1] ?? "");
    part.amountKopecks = readPrice(price[0].trim());
    return part;
  }
  const ending = line.match(quantityAtEnd);
  if (ending) {
    const part = splitName(line.slice(0, ending.index).trim(), tire);
    part.quantity = readQuantity(ending[1]!);
    return part;
  }
  if (fields.length === 1) {
    const part = splitName(line, tire);
    if (part.sku || parseTireSizes(line).length) return part;
  }
  return null;
}

export function parsePartsCart(input: string, fallbackStore: PartsStoreKind = "generic"): PartsCartResult {
  const store = stores.find(([, pattern]) => pattern.test(input))?.[0] ?? fallbackStore;
  const result: PartsCartResult = { store, items: [], skippedLines: 0 };
  let current = draft();
  let lines = 0;
  let evidence = false;
  let header: CartColumns | null = null;

  function flush() {
    if (current.name && evidence && /\p{L}/u.test(current.name)) {
      const { size, ...part } = current;
      const nameHasSize = parseTireSizes(part.name).length > 0;
      const name = limit(size && !nameHasSize ? `${part.name} ${size}` : part.name, 120);
      const isTire = store === "kolesa-darom" || Boolean(size) || nameHasSize;
      const zone = isTire ? "wheels" : zones.find(([, pattern]) => pattern.test(name.toLowerCase()))?.[0] ?? "engine";
      result.items.push({ ...part, name, manufacturer: limit(current.manufacturer, 80), zone,
        id: String(result.items.length + 1), store });
    } else {
      result.skippedLines += lines;
    }
    current = draft();
    lines = 0;
    evidence = false;
  }

  for (const raw of input.split(/\r\n?|\n/)) {
    const line = clean(raw);
    if (!line) {
      if (!current.name && !current.size) flush();
      continue;
    }
    const mapped = tableHeader(cells(raw));
    if (mapped) {
      flush();
      header = mapped;
      result.skippedLines++;
      continue;
    }
    const lower = line.toLowerCase();
    const labeled = lower.match(labelPattern);
    if (orderSummary.test(lower) || (!labeled && (metadata.test(lower) || siteHeading.test(line)))) {
      flush();
      result.skippedLines++;
      continue;
    }

    const url = raw.match(urlPattern)?.[0] ?? "";
    const purchaseUrl = safeUrl(url.replace(/[),.;]+$/, ""));
    const withoutUrl = url ? raw.replace(url, "") : raw;
    const value = clean(withoutUrl);
    if (labeled) {
      const label = labeled[1]!;
      const body = value.slice(value.indexOf(":") + 1).trim();
      if (/^(наименование|название|товар)$/.test(label)) {
        if (current.name) flush();
        current.name = body;
      } else if (/^(артикул|код|sku)/.test(label)) {
        if (current.sku) flush();
        current.sku = safeSku(body);
      } else if (/^(производитель|бренд|марка)$/.test(label)) {
        if (current.manufacturer) flush();
        current.manufacturer = body;
      } else if (label.startsWith("кол")) {
        current.quantity = readQuantity(body.match(/^\d+/)?.[0] ?? "");
      } else if (/^(цена|стоимость|сумма)/.test(label)) {
        current.amountKopecks = readPrice(body);
        if (/^(стоимость|сумма)/.test(label)) current.priceIsTotal = true;
        else delete current.priceIsTotal;
      }
      evidence = true;
    } else if (/^размер\s*:/i.test(value)) {
      const size = value.slice(value.indexOf(":") + 1).trim();
      if (parseTireSizes(size).length) {
        if (current.name && (current.size || parseTireSizes(current.name).length)) flush();
        current.size = size;
        evidence = true;
      }
    } else if (value) {
      const row = parseRow(withoutUrl, header, !!current.size && !current.name);
      if (row?.name) {
        if (current.name) flush();
        current = { ...row, sku: row.sku || current.sku, manufacturer: row.manufacturer || current.manufacturer,
          purchaseUrl: current.purchaseUrl, size: current.size };
        evidence = true;
      } else if (row && current.name) {
        if (row.amountKopecks !== null) current.amountKopecks = row.amountKopecks;
        if (quantityPattern.test(value) || value.match(timesPattern) || quantityAtEnd.test(value)) current.quantity = row.quantity;
        evidence = true;
      } else if (!row) {
        if (current.name) flush();
        current.name = value;
      }
    }
    if (purchaseUrl) {
      current.purchaseUrl = purchaseUrl;
      evidence = true;
    }
    lines++;
  }
  flush();
  return result;
}
