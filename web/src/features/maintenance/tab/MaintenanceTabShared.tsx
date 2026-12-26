import type { ReactNode } from "react";
import type { UseQueryResult } from "@tanstack/react-query";
import type { MaintenanceKind } from "@shared/types";
import { t } from "../../../lib/i18n.ts";
import { getErrorMessage } from "../../../lib/api.ts";

export const SERVICE_SECTIONS: { kind: MaintenanceKind; title: string; empty: string }[] = [
  { kind: "service", title: t("MaintenanceTab.serviceSchedule"), empty: t("MaintenanceTab.addTheFirstScheduledTask") },
  { kind: "document", title: t("MaintenanceTab.insuranceAndDocuments"), empty: t("MaintenanceTab.addAnInsuranceOrDocumentExpiryDate") },
];

export const VISIT_STEPS = [t("MaintenanceTab.symptom"), t("MaintenanceTab.estimate"), t("MaintenanceTab.workshop"), t("MaintenanceTab.logService")];

export function QueryContent({
  query,
  isOffline,
  children,
}: {
  query: UseQueryResult<unknown>;
  isOffline: boolean;
  children: ReactNode;
}) {
  const hasData = query.data !== undefined;
  const offline = isOffline || query.isPaused;
  if (offline ? !hasData : query.error) {
    return (
      <>
        <div className="maintenance-query-state">
          <span role="status">{offline ? t("MaintenanceTab.recordsUnavailableOffline") : getErrorMessage(query.error)}</span>
          {!offline && <button className="section-action" type="button" disabled={query.isFetching} onClick={() => void query.refetch()}>{t("MaintenanceTab.retry")}</button>}
        </div>
        {hasData && children}
      </>
    );
  }
  return hasData ? children : <p className="maintenance-empty" role="status">{t("MaintenanceTab.loading")}</p>;
}

export function countLabel(count: number) {
  return count > 99 ? "99+" : String(count);
}
