import { locale, t } from '../../lib/i18n.ts';
import { useId, useMemo, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import type { ServiceZone, TireSeason } from "@shared/types";
import { useCarScope } from "../../lib/car-scope.ts";
import { CartImportAttempts, identifyCartItems, prepareTireCartImport, tireCartDetails, TireCartImportAttempt } from "../../lib/parts-cart-import.ts";
import { useGarageAccess } from "../../lib/garage-access.tsx";
import { parsePartsCart } from "../../lib/parts-cart-parser.ts";
import { queryKeys, useCreateExpenseMutation, useSaveTiresMutation } from "../../lib/queries.ts";
import { zoneNames } from "../../lib/service-map.ts";

type Destination = "plan" | "supplies" | "tires";

const destinationLabels: Record<Destination, string> = {
  plan: t("PartsCartImport.saveToPurchasePlan"),
  supplies: t("PartsCartImport.addToSuppliesInventory"),
  tires: t("PartsCartImport.saveAsATyreSet"),
};

const priceFormat = new Intl.NumberFormat(locale, { style: "currency", currency: "RUB" });

export function PartsCartImport({ busy, tires = false }: { busy: boolean; tires?: boolean }) {
  const { api, key, currency } = useCarScope();
  const { manageCar } = useGarageAccess();
  const client = useQueryClient();
  const [text, setText] = useState("");
  const { items, skippedLines, store } = useMemo(() => {
    const cart = parsePartsCart(text, tires ? "kolesa-darom" : undefined);
    return { items: identifyCartItems(cart.items), skippedLines: cart.skippedLines, store: cart.store };
  }, [text, tires]);
  const [chosenDestination, setDestination] = useState<Destination>();
  const [tireId, selectTire] = useState<string>();
  const [season, setSeason] = useState<TireSeason>("summer");
  const [recordExpense, setRecordExpense] = useState(false);
  const tireRadioName = useId();
  const saveTires = useSaveTiresMutation();
  const createExpense = useCreateExpenseMutation();
  const [tireAttempts] = useState(() => new Map<string, TireCartImportAttempt>());
  const [excluded, setExcluded] = useState<Set<string>>(() => new Set());
  const [zones, setZones] = useState<Record<string, ServiceZone>>({});
  const [attempts] = useState(() => ({ plan: new CartImportAttempts(), supplies: new CartImportAttempts() }));
  const submitting = useRef(false);
  const [pending, setPending] = useState(false);
  const [status, setStatus] = useState("");
  const [error, setError] = useState("");
  if (!manageCar) return null;

  const locked = busy || pending;
  const tireItems = items.filter(item => tireCartDetails(item));
  const availableTires = tireItems.filter(item => !tireAttempts.get(item.id)?.done);
  const selectedTire = availableTires.find(item => item.id === tireId) ?? availableTires[0];
  const tireAttempt = selectedTire && tireAttempts.get(selectedTire.id);
  const canRecordExpense = (selectedTire?.amountKopecks ?? 0) > 0;
  const defaultDestination = store === "kolesa-darom" && tireItems.length ? "tires" : "plan";
  const destination = chosenDestination === "tires" && !tireItems.length ? defaultDestination : chosenDestination ?? defaultDestination;
  const currentAttempts = destination === "tires" ? undefined : attempts[destination];
  const selected = destination === "tires" ? (selectedTire ? [selectedTire] : [])
    : items.filter(item => !excluded.has(item.id) && !currentAttempts?.get(item.id)?.done
      && (destination === "supplies" || item.sku));

  function changeText(value: string) {
    setText(value);
    setExcluded(new Set());
    setStatus("");
    setError("");
  }

  async function save() {
    if (locked || submitting.current || selected.length === 0) return;
    submitting.current = true;
    setPending(true);
    setStatus("");
    setError("");
    let saved = 0;
    let failed = 0;
    try {
      if (destination === "tires" && selectedTire) {
        const purchase = prepareTireCartImport(selectedTire, season, recordExpense);
        if (!purchase) return;
        const attempt = tireAttempt ?? new TireCartImportAttempt(purchase);
        tireAttempts.set(selectedTire.id, attempt);
        try {
          await attempt.save(
            (body, idempotencyKey) => createExpense.mutateAsync({ body, idempotencyKey }),
            input => saveTires.mutateAsync(input),
          );
          setStatus(t("PartsCartImport.tyreSetSaved"));
        } catch {
          setError(t("PartsCartImport.couldNotSaveTheTyreSetTrySaving"));
        }
        return;
      }
      if (!currentAttempts) return;
      const queryKey = key(destination === "plan" ? queryKeys.partsPlan : queryKeys.supplies);
      for (const item of selected) {
        const attempt = currentAttempts.start(item.id);
        try {
          if (destination === "plan") {
            await api.savePartCandidate(attempt.key, {
              name: item.name, sku: item.sku, manufacturer: item.manufacturer,
              zone: zones[item.id] ?? item.zone, purchaseUrl: item.purchaseUrl?.trim() || undefined,
            });
          } else {
            await api.createSupply({ name: item.name, quantity: item.quantity, location: "garage", unit: "pcs" }, attempt.key);
          }
          attempt.done = true;
          saved++;
        } catch {
          failed++;
        }
      }
      await client.cancelQueries({ queryKey });
      await client.invalidateQueries({ queryKey });
      if (saved) setStatus(t("PartsCartImport.itemsSavedSaved", { saved: saved }));
      if (failed) setError(t("PartsCartImport.itemsThatCouldNotBeSavedFailedTry", { failed: failed }));
    } finally {
      submitting.current = false;
      setPending(false);
    }
  }

  if (currency !== "RUB") return null;
  return <details className="own-card">
    <summary>{tires ? t("PartsCartImport.importAKolesaDaromOrder") : t("PartsCartImport.importAShoppingCart")}</summary>
    <div className="own-stack">
      <label>
        {t("PartsCartImport.cartOrOrderText")}
        <textarea rows={4} value={text} disabled={locked}
          onChange={event => changeText(event.target.value)} />
      </label>
      {text.trim() && <p className="own-note" role="status">
        {items.length ? t("PartsCartImport.itemsFoundLength", { length: items.length }) : t("PartsCartImport.noItemsRecognised")}
        {skippedLines > 0 && t("PartsCartImport.linesSkippedSkippedLines", { skippedLines: skippedLines })}
      </p>}
      {items.length > 0 && <>
        <label>
          {t("PartsCartImport.saveTo")}
          <select value={destination} disabled={locked} onChange={event => {
            setDestination(event.target.value as Destination);
            setStatus("");
            setError("");
          }}>
            <option value="plan">{destinationLabels.plan}</option>
            <option value="supplies">{destinationLabels.supplies}</option>
            {tireItems.length > 0 && <option value="tires">{destinationLabels.tires}</option>}
          </select>
        </label>
        {(destination === "tires" ? tireItems : items).map(item => {
          const attempt = destination === "tires" ? tireAttempts.get(item.id) : currentAttempts?.get(item.id);
          const needsSku = destination === "plan" && !item.sku;
          return <div key={item.id} className="own-card own-stack" style={{ minWidth: 0, overflowWrap: "anywhere" }}>
            <label>
              {destination === "tires"
                ? <input type="radio" name={tireRadioName} checked={selectedTire?.id === item.id}
                    disabled={locked || attempt?.done} onChange={() => selectTire(item.id)} />
                : <input type="checkbox" checked={!excluded.has(item.id) && !needsSku}
                disabled={locked || needsSku || attempt?.done}
                onChange={event => {
                  const next = new Set(excluded);
                  if (event.target.checked) next.delete(item.id);
                  else next.add(item.id);
                  setExcluded(next);
                }} />}
              {" "}{item.name}
            </label>
            <p className="own-note">
              {[item.manufacturer, item.sku, t("PartsCartImport.quantityPcs", { quantity: item.quantity }),
                item.amountKopecks === null ? "" : priceFormat.format(item.amountKopecks / 100),
              ].filter(Boolean).join(" · ")}
              {needsSku && t("PartsCartImport.aPartNumberIsRequiredForThePlan")}
              {attempt?.done && t("PartsCartImport.saved")}
            </p>
            {destination === "plan" && <label>
              {t("PartsCartImport.carSystem")}
              <select value={zones[item.id] ?? item.zone} disabled={locked || needsSku || !!attempt}
                onChange={event => setZones({ ...zones, [item.id]: event.target.value as ServiceZone })}>
                {Object.entries(zoneNames).map(([zone, name]) => <option key={zone} value={zone}>{name}</option>)}
              </select>
            </label>}
          </div>;
        })}
        {destination === "tires" && selectedTire && <>
          <label>
            {t("PartsCartImport.season")}
            <select value={tireAttempt?.purchase.season ?? season} disabled={locked || !!tireAttempt}
              onChange={event => setSeason(event.target.value === "winter" ? "winter" : "summer")}>
              <option value="summer">{t("PartsCartImport.summer")}</option>
              <option value="winter">{t("PartsCartImport.winter")}</option>
            </select>
          </label>
          <label>
            <input type="checkbox" checked={tireAttempt ? !!tireAttempt.purchase.expense : canRecordExpense && recordExpense}
              disabled={locked || !!tireAttempt || !canRecordExpense}
              onChange={event => setRecordExpense(event.target.checked)} />
            {" "}{t("PartsCartImport.logTyreExpense")}
          </label>
        </>}
        <div className="own-actions">
          <button type="button" className="own-primary" disabled={locked || selected.length === 0} onClick={() => void save()}>
            {pending ? t("PartsCartImport.saving") : destinationLabels[destination]}
          </button>
        </div>
      </>}
      {status && <p className="own-note" role="status">{status}</p>}
      {error && <p className="own-error" role="alert">{error}</p>}
    </div>
  </details>;
}
