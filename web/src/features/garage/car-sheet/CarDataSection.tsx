import { useEffect, useId, useState } from "react";
import type { CarResponse } from "@shared/types";
import { getErrorMessage } from "../../../lib/api.ts";
import { useCarScope } from "../../../lib/car-scope.ts";
import { t } from "../../../lib/i18n.ts";
import { useOfflineQueue } from "../../../lib/offline-queue-context.tsx";
import { JournalTransfer } from "../../../components/JournalTransfer.tsx";
import { RecoveryGuide } from "../../../components/RecoveryGuide.tsx";
import { ChevronRightIcon, DownloadIcon, UploadIcon } from "../../../components/Icons.tsx";
import type { CarSheetFocus } from "../useCarDetails.ts";

interface CarDataSectionProps {
  section?: "backup" | "export";
  open: boolean;
  focusSection: CarSheetFocus;
  car: CarResponse;
  carLocked: boolean;
  onImportCsv: () => void;
}

export function CarDataSection({ section, open, focusSection, car, carLocked, onImportCsv }: CarDataSectionProps) {
  const { api } = useCarScope();
  const queue = useOfflineQueue();
  const [advancedDataOpen, setAdvancedDataOpen] = useState(false);
  const [excelBusy, setExcelBusy] = useState(false);
  const [excelError, setExcelError] = useState("");
  const advancedDataId = useId();

  useEffect(() => {
    if (!open) return;
    setAdvancedDataOpen(false);
  }, [open, focusSection]);

  async function exportExcel() {
    if (!queue.isOnline || excelBusy) return;
    setExcelBusy(true);
    setExcelError("");
    try {
      const { downloadExpenses } = await import("../../../lib/expense-xlsx.ts");
      await downloadExpenses(api.exportExpensesCsvUrl());
    } catch (err) {
      setExcelError(err instanceof Error && !(err instanceof TypeError) ? err.message : t(getErrorMessage(err), "Could not download the spreadsheet. Try again."));
    } finally {
      setExcelBusy(false);
    }
  }

  return (
    <div className="car-data">
      {section !== "backup" && <><h3 className="form-group-label">{t("CarSheet.recordsAndTransfer")}</h3>
      <div className="form-group">
        {queue.isOnline ? <a
          href={api.exportExpensesCsvUrl()}
          download="checkin-expenses.csv"
          className="pwa-install-row"
        >
          <span>
            <DownloadIcon size={15} />
            <span>{t("CarSheet.downloadExpenseSpreadsheet")}</span>
          </span>
          <span className="chevron">
            <ChevronRightIcon />
          </span>
        </a> : <p className="pwa-hint-cell" role="status">{t("CarSheet.connectToTransfer")}</p>}
        {!section && <button
          type="button"
          className="pwa-install-row btn-control mcp-toggle"
          aria-expanded={advancedDataOpen}
          aria-controls={advancedDataId}
          onClick={() => setAdvancedDataOpen(!advancedDataOpen)}
        >
          <span>{t("CarSheet.moreTransferOptions")}</span>
          <span className="chevron" aria-hidden="true">
            <ChevronRightIcon />
          </span>
        </button>}
        <div id={advancedDataId} hidden={!section && !advancedDataOpen}>
          {(section || advancedDataOpen) && <>
            <button type="button" className="pwa-install-row btn-control" onClick={exportExcel} disabled={excelBusy || !queue.isOnline}>
              <span><DownloadIcon size={15} /><span>{excelBusy ? t("CarSheet.preparingExcel") : t("CarSheet.downloadExpensesAsExcel")}</span></span>
            </button>
            {excelError && <p className="car-field-error" role="alert">{excelError}</p>}
            {!carLocked && !car.archivedAt && <button type="button" className="pwa-install-row btn-control" onClick={onImportCsv}>
              <span>
                <UploadIcon size={15} />
                <span>{t("CarSheet.uploadExpenseSpreadsheet")}</span>
              </span>
              <span className="chevron"><ChevronRightIcon /></span>
            </button>}
          </>}
        </div>
      </div></>}
      {section !== "export" && <>
      {!car.archivedAt && <JournalTransfer />}
      <RecoveryGuide pending={queue.counts.pending + queue.counts.failed}
        onImport={carLocked || car.archivedAt ? undefined : onImportCsv} />
      </>}
    </div>
  );
}
