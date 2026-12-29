import { useMemo } from "react";
import type { ZoneTarget } from "@shared/types";
import { formatDateRu, todayIso } from "../lib/date.ts";
import { t } from "../lib/i18n.ts";
import { formatOdometerKm, formatWrappableKopecks } from "../lib/money.ts";
import { useOfflineQueue } from "../lib/offline-queue-context.tsx";
import { useIssuesQuery, useServiceMapQuery, useWarrantiesQuery } from "../lib/queries.ts";
import { findRecurrences, type RecurrenceInput, type RecurrenceMatch } from "../lib/recurrence.ts";
import "./RecurrenceNotice.css";

export function useRecurrenceHistory() {
  const { isOnline } = useOfflineQueue();
  const { data: map } = useServiceMapQuery(isOnline);
  const { data: issues } = useIssuesQuery("all", isOnline);
  const { data: warranties } = useWarrantiesQuery(isOnline);
  return useMemo(() => {
    const zones = new Map(map?.assignments.map((assignment) => [
      `${assignment.target}:${assignment.id}`, assignment.zones,
    ]));
    const zonesFor = (target: ZoneTarget, id: number) => zones.get(`${target}:${id}`);
    const logs = (map?.logs ?? []).map((log) => ({
      ...log,
      zones: zonesFor("log", log.id),
      expenseId: log.expenseId ?? log.receipt?.expenseId ?? null,
    }));
    return {
      zonesFor,
      find: (input: RecurrenceInput) => findRecurrences(input, logs, issues?.items, warranties?.items),
    };
  }, [map, issues, warranties]);
}

export function RecurrenceNotice({ matches, live = false }: { matches: RecurrenceMatch[]; live?: boolean }) {
  const year = Number(todayIso().slice(0, 4));
  if (!live && matches.length === 0) return null;
  return (
    <div role={live ? "status" : undefined} aria-atomic={live || undefined}>
      {matches.length > 0 && (
        <div className="recurrence-notice">
          <b>{t("RecurrenceNotice.repeatFault")}</b>
          <ul>
            {matches.map(({ logId, title, doneDate, amountKopecks, activeWarranty }) => (
              <li key={logId}>
                <span>{title} · <time dateTime={doneDate}>{formatDateRu(doneDate, year)}</time>
                  {amountKopecks != null && <> · {formatWrappableKopecks(amountKopecks)}</>}
                </span>
                {activeWarranty && (
                  <span>{t("RecurrenceNotice.warrantyUntil", { title: activeWarranty.title })}{" "}
                    <time dateTime={activeWarranty.endDate}>{formatDateRu(activeWarranty.endDate, year)}</time>
                    {activeWarranty.endKm != null && <> {t("RecurrenceNotice.orMileage", { mileage: formatOdometerKm(activeWarranty.endKm) })}</>}
                  </span>
                )}
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}
