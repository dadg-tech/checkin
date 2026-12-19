const bmwManufacturers = new Set([
  "WBA", "WBS", "WBX", "WBY", "WB5", "X4X", "3MW", "4US", "5UM", "5UX", "5YM",
]);

export function normalizeVin(value: string): string | null {
  const trimmed = value.trim();
  // Check ASCII before case conversion, just like the passport endpoint.
  return /^[A-HJ-NPR-Z0-9]{17}$/i.test(trimmed) ? trimmed.toUpperCase() : null;
}

export function bmwTypeCode(vin: string): string | null {
  const normalized = normalizeVin(vin);
  if (!normalized || !bmwManufacturers.has(normalized.slice(0, 3))) return null;
  return normalized.slice(3, 7);
}
