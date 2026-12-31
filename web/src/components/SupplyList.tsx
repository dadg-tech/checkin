import { t } from "../lib/i18n.ts";
import { useCarScope } from "../lib/car-scope.ts";
import { formatDateRu, todayIso } from "../lib/date.ts";
import { getErrorMessage } from "../lib/api.ts";
import { useGarageAccess } from "../lib/garage-access.tsx";
import { useSuppliesQuery } from "../lib/queries.ts";
import { formatSupplyQuantity, SUPPLY_LOCATIONS } from "../lib/supplies.ts";
import { PartsAppLink } from "./ShopLinks.tsx";

interface SupplyListProps {
  isOffline: boolean;
  onAddSupply: () => void;
  /** Render without the outer section so the Car tab can group it with parts. */
  embedded?: boolean;
}

export function SupplyList({ isOffline, onAddSupply, embedded = false }: SupplyListProps) {
  const { readOnly, editor } = useGarageAccess();
  const supplies = useSuppliesQuery();
  const { carId } = useCarScope();
  const items = supplies.data?.items ?? [];
  const referenceYear = Number(todayIso().slice(0, 4));

  const content = (
    <>
      <div className="section-head flex items-center justify-between gap-2 flex-wrap">
        <h2 className="section-title" id={embedded ? undefined : "supplies-heading"}>
          {t("MaintenanceTab.supplies")}
          {embedded && <span className="supply-in-stock">{t("MaintenanceTab.inStock")}</span>}
        </h2>
        <button className="section-action" type="button" aria-label={t("MaintenanceTab.addSupply")} disabled={readOnly} onClick={onAddSupply}>{t("MaintenanceTab.add")}</button>
      </div>
      <div className="ios-group">
        {supplies.data !== undefined ? (
          items.length ? items.map((supply) => (
            <div key={supply.id} className="ios-row static">
              <span className="maintenance-row-text grid gap-1 min-w-0">
                <span className="maintenance-row-title">{supply.name}</span>
                <span className="maintenance-meta">
                  {SUPPLY_LOCATIONS[supply.location]} {t("MaintenanceTab.purchased")} {formatDateRu(supply.purchaseDate, referenceYear)}
                  {supply.expenseId !== null ? t("MaintenanceTab.expensed") : ""}
                </span>
              </span>
              <span className="grid shrink-0 justify-items-end">
                <strong className="tnum">{formatSupplyQuantity(supply)}</strong>
                {!editor && <PartsAppLink carId={carId} tab="parts" supplyId={supply.id}>{t("MaintenanceTab.buyMore")}</PartsAppLink>}
              </span>
            </div>
          )) : (
            <p className="maintenance-empty">{readOnly ? t("MaintenanceTab.noSuppliesYet") : t("MaintenanceTab.addOilFiltersOrOtherSuppliesToUse")}</p>
          )
        ) : isOffline || supplies.isError ? (
          <div className="maintenance-query-state" role="status">
            <span>{isOffline ? t("MaintenanceTab.recordsUnavailableOffline") : getErrorMessage(supplies.error)}</span>
            {isOffline ? null : <button className="section-action" type="button" onClick={() => void supplies.refetch()}>{t("MaintenanceTab.retry")}</button>}
          </div>
        ) : (
          <p className="maintenance-empty" role="status">{t("MaintenanceTab.loading")}</p>
        )}
      </div>
    </>
  );

  if (embedded) return <div className="supply-list-embedded flex flex-col gap-2">{content}</div>;
  return <section className="section-block" aria-labelledby="supplies-heading">{content}</section>;
}
