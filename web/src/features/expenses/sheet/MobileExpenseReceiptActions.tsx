import { useRef, type RefObject } from "react";
import { t } from "../../../lib/i18n.ts";

export function MobileExpenseReceiptActions({ onSelect, onScanQr, scanButton, scanDisabled, disabled, replace }: {
  onSelect: (file: File) => void;
  onScanQr?: () => void;
  scanButton?: RefObject<HTMLButtonElement | null>;
  scanDisabled?: boolean;
  disabled: boolean;
  replace?: boolean;
}) {
  const camera = useRef<HTMLInputElement>(null);
  const files = useRef<HTMLInputElement>(null);
  const fileLabel = replace ? t("ReceiptFilePicker.replaceFile") : t("MobileExpenseReceiptActions.chooseFile");
  function select(input: HTMLInputElement) {
    const file = input.files?.[0];
    input.value = "";
    if (file) onSelect(file);
  }
  return <>
    <div className="record-receipt-actions grid grid-cols-1 scroll-my-3">
      <button type="button" data-receipt-for="rec-camera" disabled={disabled} onClick={() => camera.current?.click()}>{t("MobileExpenseReceiptActions.takePhoto")}</button>
      <button type="button" data-receipt-for="rec-photo" disabled={disabled} onClick={() => files.current?.click()}>{fileLabel}</button>
      {onScanQr && <button ref={scanButton} type="button" data-receipt-for="rec-qr" disabled={disabled || scanDisabled} onClick={onScanQr}>{t("ReceiptFilePicker.scanReceiptQRCode")}</button>}
    </div>
    <input ref={camera} type="file" id="rec-camera" accept="image/*" capture="environment" aria-label={t("MobileExpenseReceiptActions.takePhoto")} hidden
      disabled={disabled} onChange={(event) => select(event.currentTarget)} />
    <input ref={files} type="file" id="rec-photo" accept="image/jpeg,image/png,image/webp,application/pdf" aria-label={fileLabel} hidden
      disabled={disabled} onChange={(event) => select(event.currentTarget)} />
  </>;
}
