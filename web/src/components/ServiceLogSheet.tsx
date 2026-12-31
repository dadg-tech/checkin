import "../styles/records.css";
import "../styles/secondary.css";
import { t } from "../lib/i18n.ts";
import { useId, useLayoutEffect, useState } from "react";
import type { ServiceLog } from "@shared/types";
import { LOG_LABELS } from "../lib/maintenance-format.ts";
import { getErrorMessage } from "../lib/api.ts";
import { useGarageAccess } from "../lib/garage-access.tsx";
import { formatDateRu, todayIso } from "../lib/date.ts";
import { formatKopecks, formatOdometerKm } from "../lib/money.ts";
import { useDeleteServiceLogMutation } from "../lib/queries.ts";
import { formatUsedSupplies, serviceDeletionMessage } from "../lib/supplies.ts";
import { AttachmentSection } from "../features/expenses/AttachmentSection.tsx";
import { Sheet } from "../ui/Sheet.tsx";
import { Icon } from "../ui/Icon.tsx";
import { PickupChecklistSheet } from "./ownership/PickupChecklistSheet.tsx";
import { Warranties } from "./Warranties.tsx";

function ServiceNote({ text }: { text: string }) {
  const bodyId = useId();
  const collapsible = text.length > 120 || text.includes("\n");
  const [expanded, setExpanded] = useState(!collapsible);
  const preview = text.replace(/\s+/g, " ").trim();

  return (
    <div className="form-cell form-cell-stacked service-log-note-block">
      <div className="service-log-note-header flex items-center justify-between gap-3 min-w-0">
        <label>{t("ServiceLogSheet.note")}</label>
        {collapsible ? (
          <button
            type="button"
            className="service-log-note-toggle inline-flex items-center gap-1 min-h-tap whitespace-nowrap"
            aria-expanded={expanded}
            aria-controls={bodyId}
            onClick={() => setExpanded((value) => !value)}
          >
            {expanded ? t("ServiceLogSheet.hide") : t("ServiceLogSheet.show")}
            <span className="service-log-note-toggle-icon" aria-hidden="true">
              <Icon name="next" size={12} weight="bold" />
            </span>
          </button>
        ) : null}
      </div>

      {expanded ? (
        <p id={bodyId} className="form-cell-val service-log-note-cell service-log-note-text">{text}</p>
      ) : (
        <p className="form-cell-val service-log-note-preview">{preview}</p>
      )}
    </div>
  );
}

interface ServiceLogSheetProps {
  log: ServiceLog | null;
  isArchived: boolean;
  onClose: () => void;
  onDeleted: () => void;
  onNotify: (message: string) => void;
}

export function ServiceLogSheet({
  log,
  isArchived,
  onClose,
  onDeleted,
  onNotify,
}: ServiceLogSheetProps) {
  const [lastLog, setLastLog] = useState(log);
  if (log && log !== lastLog) setLastLog(log);
  const displayLog = log ?? lastLog;
  const [confirmDelete, setConfirmDelete] = useState(false);
  const remove = useDeleteServiceLogMutation();
  const { canChangeRecord } = useGarageAccess();
  const canChange = displayLog !== null && canChangeRecord(displayLog.createdBy);
  const referenceYear = Number(todayIso().slice(0, 4));

  function cancelDelete() {
    setConfirmDelete(false);
    remove.reset();
  }

  const logId = log?.id;
  const resetRemove = remove.reset;
  useLayoutEffect(() => {
    if (logId == null) return;
    setConfirmDelete(false);
    resetRemove();
  }, [logId, resetRemove]);

  function deleted() {
    onDeleted();
  }

  return (
    <Sheet
      open={log !== null}
      title={displayLog ? LOG_LABELS[displayLog.kind] : t("ServiceLogSheet.work")}
      onClose={onClose}
      focusOnOpen
      dismissDisabled={remove.isPending}
      leftAction={<span />}
      rightAction={
        <button type="button" className="sheet-nav-btn right" onClick={onClose} disabled={remove.isPending}>
          {t("ServiceLogSheet.done")}
        </button>
      }
    >
      {displayLog ? (
        <>
          <div className="form-group service-log-details">
            <div className="form-cell form-cell-stacked">
              <label>{t("ServiceLogSheet.work")}</label>
              <p className="form-cell-val service-log-title">{displayLog.title}</p>
            </div>
            <div className="form-cell">
              <label>{t("ServiceLogSheet.date")}</label>
              <span className="form-cell-val">{formatDateRu(displayLog.doneDate, referenceYear)}</span>
            </div>
            {displayLog.odometerKm !== null ? (
              <div className="form-cell">
                <label>{t("ServiceLogSheet.odometer")}</label>
                <span className="form-cell-val tnum">{formatOdometerKm(displayLog.odometerKm)}</span>
              </div>
            ) : null}
            {displayLog.amountKopecks !== null ? (
              <div className="form-cell">
                <label>{t("ServiceLogSheet.cost")}</label>
                <span className="form-cell-val service-log-cost tnum" style={{ color: "var(--ink-1)", fontWeight: 600 }}>
                  {formatKopecks(displayLog.amountKopecks)}
                </span>
              </div>
            ) : null}
            {displayLog.supplies?.length ? (
              <p className="maintenance-note">{formatUsedSupplies(displayLog.supplies)}</p>
            ) : null}
            {displayLog.comment ? <ServiceNote key={displayLog.id} text={displayLog.comment} /> : null}
          </div>

          <AttachmentSection
            target={{ serviceLogId: displayLog.id }}
            label={t("ServiceLogSheet.workOrdersAndReceipts")}
            comparison={{ title: displayLog.title, date: displayLog.doneDate }}
            onNotify={onNotify}
          />

          {(displayLog.kind === "service" || displayLog.kind === "repair") && <PickupChecklistSheet
            key={displayLog.id} target={{ serviceLogId: displayLog.id }} label={t("ServiceLogSheet.postServiceInspection")}
            workItems={[{ id: `log-${displayLog.id}`, title: displayLog.title }]}
            title={displayLog.title} date={displayLog.doneDate} odometerKm={displayLog.odometerKm} canChange={canChange && !isArchived} archived={isArchived} />}
          <Warranties key={displayLog.id} source={{ target: { serviceLogId: displayLog.id }, title: displayLog.title, date: displayLog.doneDate, km: displayLog.odometerKm }} onNotify={onNotify} />

          {remove.isError ? (
            <div className="sheet-error-box" role="alert">
              <span>{getErrorMessage(remove.error)}</span>
            </div>
          ) : null}

          {canChange && confirmDelete ? (
            <div className="form-group">
              <div className="maintenance-confirm">
                <p>{serviceDeletionMessage(displayLog)}</p>
                <div className="maintenance-actions">
                  <button
                    type="button"
                    className="maintenance-action"
                    disabled={!log || remove.isPending}
                    onClick={cancelDelete}
                  >
                    {t("ServiceLogSheet.cancel")}
                  </button>
                  <button
                    type="button"
                    className="maintenance-action danger"
                    disabled={!log || remove.isPending}
                    onClick={() => { if (log) remove.mutate(log.id, { onSuccess: deleted }); }}
                  >
                    {remove.isPending ? t("ServiceLogSheet.deleting") : t("ServiceLogSheet.delete")}
                  </button>
                </div>
              </div>
            </div>
          ) : canChange ? (
            <button
              type="button"
              className="destructive-cell"
              disabled={!log || remove.isPending}
              onClick={() => setConfirmDelete(true)}
            >
              {t("ServiceLogSheet.deleteFromHistory")}
            </button>
          ) : null}
        </>
      ) : null}
    </Sheet>
  );
}
