import { useQueries } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { useCarScope } from "../../lib/car-scope.ts";
import { formatDateRu, todayIso } from "../../lib/date.ts";
import {
  budgetPeriodMonths, budgetSnapshotLimit, budgetSnapshotPrefix, compareBudgetPeriod, loadBudgetSnapshots,
  removeBudgetSnapshot, saveBudgetSnapshot,
} from "../../lib/forecast-accuracy.ts";
import type { buildSpendingBudget } from "../../lib/forecast.ts";
import { useGarageAccess } from "../../lib/garage-access.tsx";
import { locale, t } from "../../lib/i18n.ts";
import { formatWrappableKopecks } from "../../lib/money.ts";
import { expensesOptions } from "../../lib/queries.ts";
import { AlertDialog } from "../../ui/AlertDialog.tsx";

type Props = { budget: ReturnType<typeof buildSpendingBudget> | null };

const savedTime = new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeStyle: "short" });

export function ForecastAccuracy({ budget }: Props) {
  const scope = useCarScope();
  const { readOnly } = useGarageAccess();
  const { userId, carId, currency } = scope;
  const [snapshots, setSnapshots] = useState(() => loadBudgetSnapshots(scope));
  const [selected, select] = useState("");
  const [open, setOpen] = useState(false);
  const [message, setMessage] = useState<"saved" | "removed" | "error" | null>(null);
  const [removing, setRemoving] = useState<string>();
  const summary = useRef<HTMLElement>(null);
  const picker = useRef<HTMLSelectElement>(null);

  useEffect(() => {
    const update = (event: StorageEvent) => {
      if (event.key == null || event.key.startsWith(`${budgetSnapshotPrefix}${userId}:${carId}:${currency}:`)) {
        setSnapshots(loadBudgetSnapshots({ userId, carId, currency }));
      }
    };
    window.addEventListener("storage", update);
    return () => window.removeEventListener("storage", update);
  }, [userId, carId, currency]);

  const today = todayIso();
  const canSave = !readOnly && userId > 0 && budget != null && !budget.incomplete;
  const snapshot = snapshots.find(item => item.id === selected) ?? snapshots[0];
  const periods = snapshot?.periods ?? [];
  const months = open ? [...new Set(periods.filter(period => period.until < today).flatMap(budgetPeriodMonths))] : [];
  const queries = useQueries({ queries: months.map(month => {
    const options = expensesOptions(scope, month);
    // Keep the expense invalidation prefix but use data fetched as a full ledger month.
    return { ...options, queryKey: [...options.queryKey, "budget-accuracy", currency], placeholderData: undefined };
  }) });
  const ledger = new Map(queries.flatMap(({ isSuccess, data, dataUpdatedAt }, index) =>
    isSuccess && data
      ? [[months[index]!, { loadedOn: todayIso(new Date(dataUpdatedAt)), items: data.items }] as const]
      : [],
  ));
  const rows = open ? periods.map(period => ({
    period, result: compareBudgetPeriod(period, today, currency, ledger),
  })) : [];
  const compared = rows.filter(row => row.period.coverage && row.result.status === "compared").length;
  const loading = queries.some(query => query.isPending && query.fetchStatus === "fetching");
  const money = (amount: number) => formatWrappableKopecks(amount, { currency });

  function save() {
    if (!canSave || !budget) return;
    try {
      const id = saveBudgetSnapshot(scope, budget.periods.map(period => ({
        from: period.from,
        until: period.until,
        expectedKopecks: period.totalKopecks,
        coverage: {
          maintenanceIds: [...period.maintenanceIds],
          templateIds: [...period.templateIds],
          seasonalTires: period.seasonalKopecks > 0,
        },
      })));
      setSnapshots(loadBudgetSnapshots(scope));
      select(id);
      setMessage("saved");
    } catch {
      setMessage("error");
    }
  }

  function remove(id: string) {
    setRemoving(undefined);
    try {
      removeBudgetSnapshot(scope, id);
      setSnapshots(loadBudgetSnapshots(scope));
      setMessage("removed");
      requestAnimationFrame(() => (picker.current ?? summary.current)?.focus());
    } catch {
      setMessage("error");
    }
  }

  return <details className="own-card" onToggle={event => setOpen(event.currentTarget.open)}>
    <summary ref={summary}>{t("ForecastAccuracy.title")}</summary>
    <div className="own-stack">
      <p className="own-note">{t("ForecastAccuracy.retention", { count: budgetSnapshotLimit })}</p>
      {!readOnly && <div>
        <button type="button" disabled={!canSave} onClick={save}>{t("ForecastAccuracy.save")}</button>
        {!canSave && <p className="own-note">{t("ForecastAccuracy.completeFirst")}</p>}
      </div>}
      {message && <p role="status" className="own-note">
        {message === "saved" ? t("ForecastAccuracy.saved") : message === "removed" ? t("ForecastAccuracy.removed") : t("ForecastAccuracy.storageError")}
      </p>}
      {snapshot ? <>
        <label>
          {t("ForecastAccuracy.snapshot")}
          <select ref={picker} value={snapshot.id} onChange={event => { select(event.target.value); setMessage(null); }}>
            {snapshots.map(item => <option key={item.id} value={item.id}>
              {t("ForecastAccuracy.option", {
                time: savedTime.format(item.savedAt), count: item.periods.length,
                amount: money(item.periods.reduce((sum, period) => sum + period.expectedKopecks, 0)),
              })}
            </option>)}
          </select>
        </label>
        <p className="own-note">{periods[0]?.coverage ? t("ForecastAccuracy.budgetScope") : t("ForecastAccuracy.scope")}</p>
        {periods[0]?.coverage && <p className="own-note" role="status">
          {t("ForecastAccuracy.coverage", { compared, total: periods.length })}
        </p>}
        {rows.map(({ period, result }) => <div key={period.from}>
          <strong>{formatDateRu(period.from)} – {formatDateRu(period.until)}</strong>
          <div>{t("ForecastAccuracy.expected", { amount: money(period.expectedKopecks) })}</div>
          {result.status === "compared" ? <><div>{period.coverage ? t("ForecastAccuracy.actual", {
            amount: money(result.actual),
            variance: (result.variance > 0 ? "+" : "") + money(result.variance),
          }) : t("ForecastAccuracy.legacyActual", { amount: money(result.actual) })}</div>{result.excluded != null && result.excluded !== 0 &&
            <div className="own-note">{t("ForecastAccuracy.excluded", { amount: money(result.excluded) })}</div>
          }</> : <div className="own-note">{
            result.status === "open" ? t("ForecastAccuracy.open") :
            result.status === "incomparable" ? t("ForecastAccuracy.incomparable") :
            loading ? t("ForecastAccuracy.loading") : t("ForecastAccuracy.unavailable")
          }</div>}
        </div>)}
        <button type="button" aria-haspopup="dialog" onClick={event => {
          event.currentTarget.focus({ preventScroll: true });
          setRemoving(snapshot.id);
        }}>{t("ForecastAccuracy.remove")}</button>
        {removing === snapshot.id && <AlertDialog title={t("ForecastAccuracy.confirmRemove", {
          from: formatDateRu(periods[0]!.from, 0), until: formatDateRu(periods.at(-1)!.until, 0),
        })} cancelLabel={t("TokenControls.cancel")} confirmLabel={t("ForecastAccuracy.remove")}
          onCancel={() => setRemoving(undefined)} onConfirm={() => remove(snapshot.id)} />}
      </> : <p className="own-note">{t("ForecastAccuracy.empty")}</p>}
    </div>
  </details>;
}
