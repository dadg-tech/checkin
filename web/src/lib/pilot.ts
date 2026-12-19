import type { PilotBoard, PilotNeed, PilotPartner, PilotRequest, Supply, SupplyUnit } from "@shared/types";
import { nextMaintenanceDate } from "./maintenance-format.ts";
import { parseSupplyQuantity, supplyQuantityInput } from "./supplies.ts";

export type PartDraft = {
  name: string;
  unit: SupplyUnit;
  amount: string;
  supplyId?: number;
};

export const presets: PartDraft[] = [
  { name: "Моторное масло", unit: "ml", amount: "" },
  { name: "Масляный фильтр", unit: "pcs", amount: "1" },
  { name: "Воздушный фильтр", unit: "pcs", amount: "1" },
  { name: "Салонный фильтр", unit: "pcs", amount: "1" },
];

export function suggestParts(title: string): PartDraft[] {
  if (/акпп|мкпп|раздатк|редуктор|коробк|вариатор/i.test(title)) return [];
  const oil = /моторн\S* масл|масл\S* (двигател|в двигател|двс)|^(замена )?масл[оа]($| и фильтр)/i.test(title);
  const matches = [oil, oil || /маслян\S* фильтр/i.test(title), /воздушн\S* фильтр/i.test(title), /салонн\S* фильтр|фильтр\S* салона/i.test(title)];
  return presets.filter((_, i) => matches[i]);
}

export function previousParts(requests: PilotRequest[], sourceId: number): PartDraft[] {
  const last = requests.find((r) => r.state === "confirmed" && r.kind === "maintenance" && r.sourceId === sourceId);
  return last?.needs.map(({ name, unit, quantity }) => ({
    name, unit, amount: supplyQuantityInput({ unit, quantity }),
  })) ?? [];
}

export function buildNeed(row: PartDraft, supplies: Supply[]): PilotNeed | null {
  const quantity = parseSupplyQuantity(row.amount, row.unit);
  if (!quantity || !row.name.trim()) return null;
  const need: PilotNeed = { name: row.name.trim(), unit: row.unit, quantity };
  if (!row.supplyId) return need;
  const stock = supplies.find((s) => s.id === row.supplyId && s.unit === row.unit && s.quantity > 0);
  if (!stock) return null;
  return { ...need, supplyId: stock.id, fromStock: Math.min(quantity, stock.quantity) };
}

// Keep the original line numbers for /parts even when the shop sees only a subset.
export function partnerLines(needs: PilotNeed[], kind: PilotPartner["kind"]): string[] {
  return needs.flatMap((need, index) => {
    const quantity = need.quantity - (kind === "shop" ? need.fromStock ?? 0 : 0);
    if (quantity <= 0) return [];
    return [`${index + 1}. ${need.name} · ${quantity} ${need.unit === "ml" ? "мл" : "шт."}`];
  });
}

export function isActive(request: PilotRequest) {
  return request.state !== "cancelled" && request.state !== "confirmed";
}

export function washPasses(board: PilotBoard, today: string) {
  return board.requests.flatMap((request) => {
    if (request.kind !== "wash" || request.state !== "confirmed" || !request.report || request.passId) return [];
    const offer = request.offers.find((o) => o.id === request.booking?.offerId);
    if (!offer || offer.visits !== 4 || !board.partners.some((p) => p.id === offer.partner.id)) return [];
    const until = nextMaintenanceDate(request.report.date, 1);
    if (!until || today >= until) return [];
    const remaining = offer.visits - 1 - board.requests.filter((r) => r.passId === request.id && r.state !== "cancelled").length;
    return remaining > 0 ? [{ request, partner: offer.partner, remaining, until }] : [];
  });
}


type Point = NonNullable<PilotPartner["location"]>;

export function distanceKm(a: Point, b: Point) {
  const rad = Math.PI / 180;
  const h = Math.sin((a.latitude - b.latitude) * rad / 2) ** 2
    + Math.cos(a.latitude * rad) * Math.cos(b.latitude * rad) * Math.sin((a.longitude - b.longitude) * rad / 2) ** 2;
  return 12_742 * Math.asin(Math.sqrt(Math.min(1, h)));
}
