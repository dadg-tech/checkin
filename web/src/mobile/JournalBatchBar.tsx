import type { ReactNode } from "react";
import { t } from "../lib/i18n.ts";
import { Glyph } from "./ui.tsx";

export function JournalBatchBar({ selectedCount, selectedTotal, editableCount, busy, online, done, onSelectAll, onClear, onChangeCategory, onDelete }: {
  selectedCount: number;
  selectedTotal: string;
  editableCount: number;
  busy: boolean;
  online: boolean;
  done?: ReactNode;
  onSelectAll: () => void;
  onClear: () => void;
  onChangeCategory?: () => void;
  onDelete: () => void;
}) {
  return <div className="journal-batch-bar sticky top-0 z-[3] flex flex-wrap items-center justify-between gap-2 my-2 px-3 py-2" role="toolbar" aria-label={t("Journal.batchActions")}>
    <div className="journal-batch-summary flex-auto flex flex-wrap items-center gap-2">
      <strong role="status" aria-atomic="true">
        {t("Journal.selectedCount", { count: selectedCount })}
        {selectedTotal && <span data-journal-selected-total="">{selectedTotal}</span>}
      </strong>
      <button type="button" disabled={busy || selectedCount === editableCount} onClick={onSelectAll}>{t("Journal.selectAll")}</button>
      {selectedCount > 0 && <button type="button" disabled={busy} onClick={onClear}>{t("Journal.clearSelection")}</button>}
      {done}
    </div>
    {selectedCount > 0 && <div className="journal-batch-actions flex flex-wrap items-center gap-2">
      {onChangeCategory && <button type="button" disabled={busy || !online} onClick={onChangeCategory}>{t("Journal.changeCategory")}</button>}
      <button type="button" className="danger" disabled={busy || !online} onClick={onDelete}><Glyph name="trash" className="sm" /> {t("Journal.delete")}</button>
    </div>}
  </div>;
}
