import type { RefObject } from "react";
import { t } from "../../../lib/i18n.ts";
import type { ExpenseAnomalyWarning } from "../../../lib/expense-anomaly-guard.ts";

export function ExpenseAnomalyGuard({
  warnings,
  boxRef,
  isBusy,
  onConfirm,
  onDismiss,
}: {
  warnings: ExpenseAnomalyWarning[] | null;
  boxRef: RefObject<HTMLDivElement | null>;
  isBusy: boolean;
  onConfirm: () => void;
  onDismiss: () => void;
}) {
  if (!warnings) return null;
  return (
    <div ref={boxRef} className="expense-anomaly-guard" role="alert">
      {warnings.map((warning) => (
        <div key={warning.kind} className="expense-anomaly-item">
          <strong>{warning.title}</strong>
          <p>{warning.detail}</p>
        </div>
      ))}
      <div className="expense-anomaly-actions flex flex-wrap gap-2">
        <button
          type="button"
          className="expense-anomaly-confirm"
          disabled={isBusy}
          onClick={onConfirm}
        >
          {t("ExpenseSheet.confirmAndSave")}
        </button>
        <button
          type="button"
          className="expense-anomaly-fix"
          disabled={isBusy}
          onClick={onDismiss}
        >
          {t("ExpenseSheet.correct")}
        </button>
      </div>
    </div>
  );
}

export function ExpenseDeleteConfirmation({
  confirming,
  isBusy,
  deleting,
  isService,
  onAskConfirm,
  onCancel,
  onDelete,
}: {
  confirming: boolean;
  isBusy: boolean;
  deleting: boolean;
  isService: boolean;
  onAskConfirm: () => void;
  onCancel: () => void;
  onDelete: () => void;
}) {
  if (!confirming) {
    return (
      <button type="button" className="destructive-cell" disabled={isBusy} onClick={onAskConfirm}>
        {t("ExpenseSheet.deleteRecord")}
      </button>
    );
  }
  return (
    <div className="form-group maintenance-confirm">
      <p>{t("ExpenseSheet.deleteRecordWarrantiesAndFilesCannotBeRestored")}
        {isService && t("ExpenseSheet.thisAlsoDeletesTheWorkOrderMatch")}</p>
      <div className="maintenance-actions">
        <button type="button" className="maintenance-action" disabled={isBusy} onClick={onCancel}>{t("ExpenseSheet.cancel")}</button>
        <button type="button" className="maintenance-action danger" disabled={isBusy} onClick={onDelete}>
          {deleting ? t("ExpenseSheet.deleting") : t("ExpenseSheet.yesDelete")}
        </button>
      </div>
    </div>
  );
}
