import { useRef } from "react";
import { t } from "../../../lib/i18n.ts";

export function MobileExpenseReceiptActions({ onSelect, onScanQr, scanDisabled, disabled }: {
  onSelect: (file: File) => void;
  onScanQr?: () => void;
  scanDisabled?: boolean;
  disabled: boolean;
}) {
  const camera = useRef<HTMLInputElement>(null);
  const files = useRef<HTMLInputElement>(null);
  function select(input: HTMLInputElement) {
    const file = input.files?.[0];
    input.value = "";
    if (file) onSelect(file);
  }
  return <>
    <div className="record-receipt-actions">
      <button type="button" data-receipt-for="rec-camera" disabled={disabled} onClick={() => camera.current?.click()}>{t("MobileExpenseReceiptActions.takePhoto")}</button>
      <button type="button" data-receipt-for="rec-photo" disabled={disabled} onClick={() => files.current?.click()}>{t("MobileExpenseReceiptActions.chooseFile")}</button>
      {onScanQr && <button type="button" data-receipt-for="rec-qr" disabled={disabled || scanDisabled} onClick={onScanQr}>{t("ReceiptFilePicker.scanReceiptQRCode")}</button>}
    </div>
    <input ref={camera} type="file" id="rec-camera" accept="image/*" capture="environment" aria-label={t("MobileExpenseReceiptActions.takePhoto")} hidden
      disabled={disabled} onChange={(event) => select(event.currentTarget)} />
    <input ref={files} type="file" id="rec-photo" accept="image/jpeg,image/png,image/webp,application/pdf" aria-label={t("MobileExpenseReceiptActions.chooseFile")} hidden
      disabled={disabled} onChange={(event) => select(event.currentTarget)} />
  </>;
}
