import { useEffect, useId, useMemo, useState } from "react";
import { formatFullDateRu } from "../lib/date.ts";
import { formatWrappableKopecks as money } from "../lib/money.ts";
import {
  calculateTransportTax,
  findTransportTaxRegion,
  parseHorsepower,
  TRANSPORT_TAX_MAX_HP,
  TRANSPORT_TAX_MIN_HP,
  transportTaxRegions,
  type TransportTaxResult,
} from "../lib/transport-tax.ts";
import "./TransportTaxCard.css";

export interface TransportTaxCardProps {
  carId?: number;
  carSpec?: string;
  engineSpec?: string;
  cityCode?: string;
  onTaxChange?: (tax: TransportTaxResult | null) => void;
}

const STORAGE_PREFIX = "checkin.transportTax.hp.";

function readStoredHp(carId?: number): number | null {
  if (carId == null || typeof window === "undefined") return null;
  try {
    const raw = window.localStorage.getItem(STORAGE_PREFIX + carId);
    if (!raw) return null;
    const value = Number(raw);
    return Number.isFinite(value) && value >= TRANSPORT_TAX_MIN_HP && value <= TRANSPORT_TAX_MAX_HP
      ? Math.round(value)
      : null;
  } catch {
    return null;
  }
}

function writeStoredHp(carId: number | undefined, horsepower: number | null) {
  if (carId == null || typeof window === "undefined") return;
  try {
    if (horsepower == null) window.localStorage.removeItem(STORAGE_PREFIX + carId);
    else window.localStorage.setItem(STORAGE_PREFIX + carId, String(horsepower));
  } catch {
    // Storage can be unavailable in private or embedded webviews.
  }
}

function formatRatePerHp(rate: number): string {
  return Number.isInteger(rate) ? String(rate) : String(rate).replace(".", ",");
}

export function TransportTaxCard({
  carId,
  carSpec,
  engineSpec,
  cityCode,
  onTaxChange,
}: TransportTaxCardProps) {
  const headingId = useId();
  const hintId = useId();
  const parsedHp = useMemo(
    () => parseHorsepower(engineSpec) ?? parseHorsepower(carSpec),
    [engineSpec, carSpec],
  );
  const [regionCode, setRegionCode] = useState(() => findTransportTaxRegion(cityCode).code);
  const [hpInput, setHpInput] = useState(() => String(readStoredHp(carId) ?? parsedHp ?? ""));

  useEffect(() => {
    setRegionCode(findTransportTaxRegion(cityCode).code);
  }, [cityCode]);

  useEffect(() => {
    setHpInput(String(readStoredHp(carId) ?? parsedHp ?? ""));
  }, [carId, parsedHp]);

  const numericHp = hpInput === "" ? null : Number(hpInput);
  const validHp = numericHp != null && Number.isFinite(numericHp) &&
      numericHp >= TRANSPORT_TAX_MIN_HP && numericHp <= TRANSPORT_TAX_MAX_HP
    ? Math.round(numericHp)
    : null;
  const tax = useMemo(
    () => validHp == null ? null : calculateTransportTax({ horsepower: validHp, cityCode: regionCode }),
    [validHp, regionCode],
  );
  useEffect(() => {
    onTaxChange?.(tax);
  }, [onTaxChange, tax]);
  const isOverride = parsedHp != null && validHp != null && validHp !== parsedHp;

  function handleHpChange(raw: string) {
    const cleaned = raw.replace(/[^\d]/g, "").slice(0, 4);
    setHpInput(cleaned);
    const next = cleaned === "" ? null : Number(cleaned);
    const isValid = next != null && Number.isFinite(next) &&
      next >= TRANSPORT_TAX_MIN_HP && next <= TRANSPORT_TAX_MAX_HP;
    if (!isValid) {
      if (cleaned === "") writeStoredHp(carId, null);
      return;
    }
    const rounded = Math.round(next);
    writeStoredHp(carId, parsedHp != null && rounded === parsedHp ? null : rounded);
  }

  const hint = parsedHp != null
    ? isOverride
      ? `Из характеристик: ${parsedHp} л.с. · ручное значение сохранено для авто.`
      : `Из характеристик авто: ${parsedHp} л.с.`
    : validHp != null && carId != null
      ? "Ручное значение сохранено для этого авто."
      : "";

  let statusText = "";
  if (validHp == null) {
    statusText = hpInput === ""
      ? "Укажите мощность двигателя, чтобы рассчитать налог."
      : `Укажите мощность от ${TRANSPORT_TAX_MIN_HP} до ${TRANSPORT_TAX_MAX_HP} л.с.`;
  }

  return (
    <section className="cost-surface transport-tax-card" aria-labelledby={headingId}>
      <header className="cost-surface-head">
        <div className="cost-surface-title-group">
          <p className="cost-surface-kicker">Налог · региональная ставка</p>
          <h4 id={headingId} className="cost-surface-title">Транспортный налог</h4>
        </div>
        <span className="cost-surface-tag">Расчёт</span>
      </header>
      <div className="transport-tax-controls">
        <label className="transport-tax-field">
          <span>Мощность, л.с.</span>
          <input
            type="text"
            inputMode="numeric"
            pattern="[0-9]*"
            autoComplete="off"
            value={hpInput}
            placeholder="например, 184"
            aria-describedby={hint ? hintId : undefined}
            onChange={event => handleHpChange(event.target.value)}
          />
        </label>
        <label className="transport-tax-field">
          <span>Регион</span>
          <select
            value={regionCode}
            onChange={event => setRegionCode(event.target.value)}
          >
            {transportTaxRegions.map(region => (
              <option key={region.code} value={region.code}>{region.label}</option>
            ))}
          </select>
        </label>
      </div>
      {hint && <p id={hintId} className="expenses-meta transport-tax-hint">{hint}</p>}
      {tax ? (
        <>
          <dl className="transport-tax-metrics tnum" aria-live="polite">
            <div>
              <dt>За год</dt>
              <dd>{money(tax.annualTaxKopecks)}</dd>
            </div>
            <div>
              <dt>В месяц</dt>
              <dd>{money(tax.monthlyTaxKopecks)}</dd>
            </div>
          </dl>
          <p className="expenses-meta transport-tax-detail">
            {tax.regionLabel} · налог за {tax.taxYear} год · ставка {formatRatePerHp(tax.ratePerHpRub)} ₽/л.с. · срок уплаты до{" "}
            {formatFullDateRu(tax.nextDeadlineDate)}
          </p>
        </>
      ) : (
        <p role="status" className="expenses-meta transport-tax-status">{statusText}</p>
      )}
    </section>
  );
}
