import { useState } from "react";
import { t } from "../lib/i18n.ts";
import "./RecoveryGuide.css";

export function RecoveryGuide({ pending, onImport }: { pending: number; onImport?: () => void }) {
  const [task, setTask] = useState("expenses");
  return <details className="recovery-guide">
    <summary>{t("RecoveryGuide.moveBackUpOrRecoverData")}</summary>
    <label>{t("RecoveryGuide.whatWouldYouLikeToDo")}
      <select value={task} onChange={event => setTask(event.target.value)}>
        <option value="expenses">{t("RecoveryGuide.moveExpenseHistory")}</option>
        <option value="backup">{t("RecoveryGuide.backUpAServer")}</option>
        <option value="restore">{t("RecoveryGuide.restoreAServer")}</option>
      </select>
    </label>
    {pending > 0 && <p role="status">
      {t("RecoveryGuide.thisDeviceHasUnsentRecordsCheckTheQueue")} · {pending}
    </p>}
    {task === "expenses" ? <>
      <ol>
        <li>{t("RecoveryGuide.syncEveryDeviceDownloadTheExpenseSpreadsheetAbove")}</li>
        <li>{t("RecoveryGuide.openTheDestinationCarOnTheNewServer")}</li>
        <li>{t("RecoveryGuide.reviewDatesTotalsAndDuplicatesBeforeConfirmingCompare")}</li>
      </ol>
      <p>{t("RecoveryGuide.spreadsheetsOmitAttachmentsMaintenanceSchedulesAndAccessPermissions")}</p>
      {onImport && <button type="button" className="pwa-install-row" onClick={onImport}>
        {t("RecoveryGuide.importFromCheckInFuelioOrLubeLogger")}
      </button>}
    </> : <>
      <p>{t("RecoveryGuide.forServerOperatorsOnlyRunTheseCommandsOn")}</p>
      {task === "backup" ? <ol>
        <li>{t("RecoveryGuide.syncAllDevicesSetCHECKINBACKUPRECIPIENTSTo")}
          <code>checkin backup /secure/garage.tar.gz.age</code></li>
        <li>{t("RecoveryGuide.limitedComposeBackupCheck")}
          <code>./scripts/health.sh /secure/garage.tar.gz.age /secure/identity</code></li>
        <li>{t("RecoveryGuide.verifyMigrationWithNewInstance")}</li>
        <li>{t("RecoveryGuide.keepACopyOffTheServerProtectAttachment")}</li>
      </ol> : <ol>
        <li>{t("RecoveryGuide.stopWritesOnTheSourceAndRetainIts")}</li>
        <li>{t("RecoveryGuide.onAnIsolatedHostConfigureCHECKINBACKUPIDENTITY")}
          <code>checkin restore --new-instance --deletion-registry /secure/account-deletions.json /secure/garage.tar.gz.age</code></li>
        <li>{t("RecoveryGuide.verifyTheRestoreResultMigrationsOwnerAccessRecords")}</li>
      </ol>}
    </>}
  </details>;
}
