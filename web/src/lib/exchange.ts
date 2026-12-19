import { parseRublesToKopecks } from "./money.ts";

// Both currencies use two decimal places. Round once, to the nearest kopeck.
export function exchangeToKopecks(amount: string, rate: string): number | null {
  const cents = parseRublesToKopecks(amount);
  const normalized = rate.trim().replace(",", ".");
  if (!cents || !/^\d{1,8}(\.\d{1,6})?$/.test(normalized)) return null;
  const [whole, fraction = ""] = normalized.split(".");
  const micros = BigInt(whole + fraction.padEnd(6, "0"));
  const result = (BigInt(cents) * micros + 500000n) / 1000000n;
  return result > 0n && result <= 10000000000n ? Number(result) : null;
}
