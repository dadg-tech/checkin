import { locale, t } from '../../lib/i18n.ts';
import { createContext, useContext, useId, useMemo, useRef, useState, type ReactNode } from "react";
import { useQueryClient } from "@tanstack/react-query";
import type { ServiceZone, TireSeason, TireSetDetails } from "@shared/types";
import { useCarScope } from "../../lib/car-scope.ts";
import { CartImportAttempts, hasTireDetails, identifyCartItems, prepareTireCartImport, tireCartDetails, tireCartTotalKopecks, TireCartImportAttempt } from "../../lib/parts-cart-import.ts";
import { formatDateRu } from "../../lib/date.ts";
import { formatOdometerKm } from "../../lib/money.ts";
import { useGarageAccess } from "../../lib/garage-access.tsx";
import { parsePartsCart } from "../../lib/parts-cart-parser.ts";
import { queryKeys, useCreateExpenseMutation, useSaveTiresMutation, useTiresQuery } from "../../lib/queries.ts";
import { zoneNames } from "../../lib/service-map.ts";
import { supplyNameWithSku, supplyPart } from "../../lib/supply-match.ts";

type Destination = "plan" | "supplies" | "tires";

const destinationLabels: Record<Destination, string> = {
  plan: t("PartsCartImport.saveToPurchasePlan"),
  supplies: t("PartsCartImport.addToSuppliesInventory"),
  tires: t("PartsCartImport.saveAsATyreSet"),
};

const priceFormat = new Intl.NumberFormat(locale, { style: "currency", currency: "RUB" });

function tireSummary(set: TireSetDetails) {
  return [
    set.model, set.size, set.purchaseDate && `${t("TireSets.purchased")} ${formatDateRu(set.purchaseDate, 0)}`,
    set.storageLocation && `${t("TireSets.storedAt")} ${set.storageLocation}`,
    set.purchaseExpenseId && `${t("TireSets.tireExpense")} №${set.purchaseExpenseId}`,
    set.lifespanKm && `${t("TireSets.lifespan")} ${formatOdometerKm(set.lifespanKm)}`,
  ].filter(Boolean).join(" · ");
}

const newReplacement = { keepStorage: true, keepPurchase: false, confirmation: "" };

function useCartDraft() {
  const [expanded, setExpanded] = useState(false);
  const [input, setInput] = useState({ text: "", tires: false });
  const [chosenDestination, setDestination] = useState<Destination>();
  const [tireId, selectTire] = useState<string>();
  const [season, setSeason] = useState<TireSeason>("summer");
  const [recordExpense, setRecordExpense] = useState(false);
  const [replacement, setReplacement] = useState(newReplacement);
  const [tireAttempts] = useState(() => new Map<string, TireCartImportAttempt>());
  const [excluded, setExcluded] = useState<Set<string>>(() => new Set());
  const [zones, setZones] = useState<Record<string, ServiceZone>>({});
  const [attempts] = useState(() => ({ plan: new CartImportAttempts(), supplies: new CartImportAttempts() }));
  const submitting = useRef(false);
  const [pending, setPending] = useState(false);
  const [status, setStatus] = useState("");
  const [error, setError] = useState("");
  return {
    expanded, setExpanded, input, setInput, chosenDestination, setDestination, tireId, selectTire, season, setSeason,
    recordExpense, setRecordExpense, replacement, setReplacement, tireAttempts, excluded, setExcluded, zones, setZones, attempts,
    submitting, pending, setPending, status, setStatus, error, setError,
  };
}

type CartDraft = ReturnType<typeof useCartDraft>;
type ImportProps = { busy: boolean; tires?: boolean };
const CartContext = createContext<{ draft: CartDraft; tires: boolean } | null>(null);

export function PartsCartSession({ children, tires }: { children: ReactNode; tires: boolean }) {
  const draft = useCartDraft();
  return <CartContext.Provider value={{ draft, tires }}>{children}</CartContext.Provider>;
}

export function PartsCartImport(props: ImportProps) {
  const session = useContext(CartContext);
  if (!session) return <LocalCart {...props} />;
  return session.tires === !!props.tires ? <CartEditor {...props} draft={session.draft} /> : null;
}

function LocalCart(props: ImportProps) {
  const draft = useCartDraft();
  return <CartEditor {...props} draft={draft} />;
}

function CartEditor({ busy, tires = false, draft }: ImportProps & { draft: CartDraft }) {
  const { api, key, currency } = useCarScope();
  const { manageCar } = useGarageAccess();
  const client = useQueryClient();
  const tireRadioName = useId();
  const saveTires = useSaveTiresMutation();
  const createExpense = useCreateExpenseMutation();
  const {
    expanded, setExpanded, input, setInput, chosenDestination, setDestination, tireId, selectTire, season, setSeason,
    recordExpense, setRecordExpense, replacement, setReplacement, tireAttempts, excluded, setExcluded, zones, setZones, attempts,
    submitting, pending, setPending, status, setStatus, error, setError,
  } = draft;
  const { text } = input;
  const { items, skippedLines, store } = useMemo(() => {
    const cart = parsePartsCart(input.text, input.tires ? "kolesa-darom" : undefined);
    const items = identifyCartItems(cart.items).map(item => {
      const name = supplyNameWithSku(item.name, item.sku);
      const invalidSku = Boolean(name && item.sku && supplyPart(name).sku !== item.sku);
      return { ...item, supplyName: invalidSku ? null : name, invalidSku };
    });
    return { items, skippedLines: cart.skippedLines, store: cart.store };
  }, [input]);
  const locked = busy || pending;
  const tireItems = items.filter(item => tireCartDetails(item));
  const availableTires = tireItems.filter(item => !tireAttempts.get(item.id)?.done);
  const selectedTire = availableTires.find(item => item.id === tireId) ?? availableTires[0];
  const tireAttempt = selectedTire && tireAttempts.get(selectedTire.id);
  const defaultDestination = store === "kolesa-darom" && tireItems.length ? "tires" : "plan";
  const destination = chosenDestination === "tires" && !tireItems.length ? defaultDestination : chosenDestination ?? defaultDestination;
  const checkingTires = manageCar && currency === "RUB" && destination === "tires" && !!selectedTire && !tireAttempt;
  const tireSets = useTiresQuery(checkingTires);
  if (!manageCar || currency !== "RUB") return null;

  const existing = tireSets.data?.sets.find(set => set.season === season && hasTireDetails(set));
  const keepPurchase = replacement.keepPurchase ? existing : undefined;
  const canRecordExpense = !!selectedTire && !!tireCartTotalKopecks(selectedTire) && !keepPurchase?.purchaseExpenseId;
  const purchase = tireAttempt?.purchase ?? (selectedTire && prepareTireCartImport(selectedTire, season, recordExpense, {
    storageLocation: replacement.keepStorage ? existing?.storageLocation : undefined, purchase: keepPurchase,
  }));
  const reviewKey = JSON.stringify([selectedTire?.id, season, existing, purchase?.details]);
  const confirmed = replacement.confirmation === reviewKey;
  const waiting = checkingTires && (tireSets.isError || tireSets.isPaused || tireSets.isFetching || !tireSets.data);
  const blocked = waiting || (checkingTires && !!existing && !confirmed);
  const currentAttempts = destination === "tires" ? undefined : attempts[destination];
  const selected = destination === "tires" ? (selectedTire ? [selectedTire] : [])
    : items.filter(item => !excluded.has(item.id) && !currentAttempts?.get(item.id)?.done
      && (destination === "supplies" ? item.supplyName : item.sku));

  function changeText(value: string) {
    setInput({ text: value, tires });
    setReplacement(newReplacement);
    setExcluded(new Set());
    setStatus("");
    setError("");
  }

  async function save() {
    if (locked || blocked || submitting.current || selected.length === 0) return;
    submitting.current = true;
    setPending(true);
    setStatus("");
    setError("");
    let saved = 0;
    let failed = 0;
    try {
      if (destination === "tires" && selectedTire) {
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
          if (!attempt.expensePending) {
            tireAttempts.delete(selectedTire.id);
            setReplacement(newReplacement);
            void tireSets.refetch();
          }
          setError(attempt.expensePending ? t("PartsCartImport.expensePending") : t("PartsCartImport.couldNotSaveTheTyreSetTrySaving"));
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
          } else if (item.supplyName) {
            await api.createSupply({ name: item.supplyName, quantity: item.quantity, location: "garage", unit: "pcs" }, attempt.key);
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

  return <details open={expanded} onToggle={event => setExpanded(event.currentTarget.open)} className="own-card">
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
            setReplacement(newReplacement);
            setStatus("");
            setError("");
          }}>
            <option value="plan">{t("Parts.purchasePlan")}</option>
            <option value="supplies">{t("PartsCartImport.supplies")}</option>
            {tireItems.length > 0 && <option value="tires">{t("PartsCartImport.tireSet")}</option>}
          </select>
        </label>
        {(destination === "tires" ? tireItems : items).map(item => {
          const attempt = destination === "tires" ? tireAttempts.get(item.id) : currentAttempts?.get(item.id);
          const needsSku = destination === "plan" && !item.sku;
          const invalidSupply = destination === "supplies" && !item.supplyName;
          return <div key={item.id} className="own-card own-stack min-w-0 wrap-anywhere">
            <label>
              {destination === "tires"
                ? <input type="radio" name={tireRadioName} checked={selectedTire?.id === item.id}
                    disabled={locked || attempt?.done} onChange={() => { selectTire(item.id); setReplacement(newReplacement); }} />
                : <input type="checkbox" checked={!excluded.has(item.id) && !needsSku && !invalidSupply}
                disabled={locked || needsSku || invalidSupply || attempt?.done}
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
                item.amountKopecks === null ? "" : item.priceIsTotal
                  ? t("PartsCartImport.linePrice", { price: priceFormat.format(item.amountKopecks / 100) })
                  : t("PartsCartImport.unitPrice", { price: priceFormat.format(item.amountKopecks / 100) }),
              ].filter(Boolean).join(" · ")}
              {needsSku && t("PartsCartImport.aPartNumberIsRequiredForThePlan")}
              {invalidSupply && <span className="own-error block">
                {item.invalidSku ? t("R5Parts.invalidSku") : t("R5Parts.shortenSupply")}
              </span>}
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
              onChange={event => {
                setSeason(event.target.value === "winter" ? "winter" : "summer");
                setReplacement(newReplacement);
              }}>
              <option value="summer">{t("PartsCartImport.summer")}</option>
              <option value="winter">{t("PartsCartImport.winter")}</option>
            </select>
          </label>
          {checkingTires && (tireSets.isPaused ? <p role="status">{t("App.waitingForConnection")}</p>
            : tireSets.isError ? <p className="own-error" role="alert">{t("PartsCartImport.checkFailed")}{" "}
              <button type="button" disabled={tireSets.isFetching} onClick={() => void tireSets.refetch()}>{t("App.retry")}</button>
            </p> : waiting ? <p role="status">{t("TireSets.loadingTireSets")}</p>
            : existing && purchase && <div className="own-card own-stack wrap-anywhere">
              <strong>{t("PartsCartImport.currentSet")}</strong>
              <p>{tireSummary(existing)}</p>
              {existing.storageLocation && <label>
                <input type="checkbox" disabled={locked} checked={replacement.keepStorage}
                  onChange={e => setReplacement({ ...replacement, keepStorage: e.target.checked, confirmation: "" })} />
                {" "}{t("PartsCartImport.keepStorage")}
              </label>}
              {existing.purchaseDate && <label>
                <input type="checkbox" disabled={locked} checked={replacement.keepPurchase}
                  onChange={e => {
                    if (e.target.checked && existing.purchaseExpenseId) setRecordExpense(false);
                    setReplacement({ ...replacement, keepPurchase: e.target.checked, confirmation: "" });
                  }} />
                {" "}{existing.purchaseExpenseId ? t("PartsCartImport.keepWear") : t("PartsCartImport.keepDate")}
              </label>}
              <strong>{t("PartsCartImport.newSet")}</strong>
              <p aria-live="polite">{tireSummary(purchase.details)}</p>
              {existing.purchaseExpenseId && !keepPurchase && <p className="own-note">{t("PartsCartImport.unlinkWear")}</p>}
              <label>
                <input type="checkbox" disabled={locked} checked={confirmed}
                  onChange={e => setReplacement({ ...replacement, confirmation: e.target.checked ? reviewKey : "" })} />
                {" "}{t("PartsCartImport.confirmReplace")}
              </label>
            </div>)}
          <label>
            <input type="checkbox" checked={tireAttempt ? !!tireAttempt.purchase.expense : canRecordExpense && recordExpense}
              disabled={locked || !!tireAttempt || !canRecordExpense}
              onChange={event => setRecordExpense(event.target.checked)} />
            {" "}{t("PartsCartImport.logTyreExpense")}
          </label>
          {purchase?.expense && <p className="own-note tnum" role="status">{t("PartsCartImport.expensePreview", {
            price: priceFormat.format(purchase.expense.amountKopecks / 100), date: formatDateRu(purchase.details.purchaseDate, 0),
          })}</p>}
        </>}
        <div className="own-actions">
          <button type="button" className="own-primary" disabled={locked || blocked || selected.length === 0} onClick={() => void save()}>
            {pending ? t("PartsCartImport.saving") : destination === "tires" && tireAttempt?.expensePending
              ? t("PartsCartImport.retryExpense") : destinationLabels[destination]}
          </button>
        </div>
      </>}
      {status && <p className="own-note" role="status">{status}</p>}
      {error && <p className="own-error" role="alert">{error}</p>}
    </div>
  </details>;
}
