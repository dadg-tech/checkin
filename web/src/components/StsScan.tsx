import { useEffect, useId, useRef, useState } from "react";
import type { CreateCarRequest } from "@shared/types";
import type { StsFields } from "../lib/sts-fields.ts";
import { normalizeVin } from "../lib/vin.ts";

const maxFileBytes = 20 * 1024 * 1024;
const scanTimeoutMs = 20_000;

export function StsScan({ value, onApply, disabled }: {
  value: CreateCarRequest;
  onApply: (fields: StsFields) => void;
  disabled: boolean;
}) {
  const id = useId();
  const fileInput = useRef<HTMLInputElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const activeScan = useRef<AbortController | null>(null);
  const [busy, setBusy] = useState(false);
  const [fields, setFields] = useState<StsFields | null>(null);
  const [error, setError] = useState("");
  const [applied, setApplied] = useState(false);
  const invalidVin = Boolean(fields?.vin.trim() && !normalizeVin(fields.vin));

  useEffect(() => () => activeScan.current?.abort(), []);

  function reset() {
    activeScan.current?.abort();
    activeScan.current = null;
    setBusy(false);
    setError("");
    setFields(null);
    button.current?.focus({ preventScroll: true });
  }

  async function read(file: File) {
    reset();
    setApplied(false);
    if (!file.size || file.size > maxFileBytes) {
      setError("Выберите фото размером до 20 МБ.");
      return;
    }

    const controller = new AbortController();
    activeScan.current = controller;
    setBusy(true);
    const timer = setTimeout(() => controller.abort(), scanTimeoutMs);
    try {
      const { scanSts } = await import("../lib/sts-ocr.ts");
      const result = await scanSts(file, controller.signal);
      if (activeScan.current !== controller) return;
      if (!result.name && !result.vin && !result.plate) {
        setError("Не удалось прочитать СТС. Снимите сторону с VIN при хорошем свете или заполните данные вручную.");
        return;
      }
      setFields({ name: result.name || value.name, vin: result.vin || value.vin || "", plate: result.plate || value.plate || "" });
    } catch {
      if (activeScan.current !== controller) return;
      setError(controller.signal.aborted
        ? "Распознавание заняло слишком много времени. Попробуйте ещё раз или заполните данные вручную."
        : "Не удалось обработать фото. Попробуйте другое фото или заполните данные вручную.");
    } finally {
      clearTimeout(timer);
      if (activeScan.current === controller) {
        activeScan.current = null;
        setBusy(false);
      }
    }
  }

  return (
    <div className="sts-scan">
      <input ref={fileInput} type="file" accept="image/*" aria-label="Фото СТС" hidden
        onChange={(event) => {
          const file = event.currentTarget.files?.[0];
          event.currentTarget.value = "";
          if (file) void read(file);
        }} />
      <button ref={button} type="button" className="sheet-nav-btn sts-scan-button" disabled={disabled}
        aria-describedby={`${id}-privacy`}
        onClick={() => {
          void import("../lib/sts-ocr.ts").catch(() => {});
          fileInput.current?.click();
        }}>
        {busy || fields || applied ? "Выбрать другое фото СТС" : "Заполнить по фото СТС"}
      </button>
      <span className="vin-note" id={`${id}-privacy`}>
        Фото СТС обрабатывается на устройстве и никуда не отправляется. При сохранении отправляются только данные машины.
        Снимите сторону с VIN.
      </span>
      {busy && (
        <div className="sts-scan-status">
          <span className="vin-note" role="status">Распознаём СТС на устройстве…</span>
          <button type="button" className="sheet-nav-btn" onClick={reset}>Отменить распознавание</button>
        </div>
      )}
      {error && <span className="setup-error" role="alert">{error}</span>}
      {applied && <span className="vin-note" role="status">Данные подставлены. Проверьте их перед сохранением машины.</span>}
      {fields && (
        <fieldset className="sts-review" disabled={disabled} onKeyDown={(event) => {
          if (event.key === "Enter" && event.target instanceof HTMLInputElement) event.preventDefault();
        }}>
          <legend>Проверьте данные из СТС</legend>
          <label className="vin-spec">Марка и модель из СТС
            <input className="garage-name-input" maxLength={80} value={fields.name}
              onChange={(event) => setFields({ ...fields, name: event.target.value })} />
          </label>
          <label className="vin-spec">VIN из СТС
            <input className="garage-name-input" maxLength={17} autoCapitalize="characters" autoComplete="off" spellCheck={false}
              aria-invalid={invalidVin || undefined} aria-describedby={invalidVin ? `${id}-vin-error` : undefined}
              value={fields.vin} onChange={(event) => setFields({ ...fields, vin: event.target.value })} />
          </label>
          {invalidVin && <span className="setup-error" id={`${id}-vin-error`}>Проверьте 17 символов VIN или оставьте поле пустым.</span>}
          <label className="vin-spec">Госномер из СТС
            <input className="garage-name-input" maxLength={24} autoCapitalize="characters" autoComplete="off" spellCheck={false}
              value={fields.plate} onChange={(event) => setFields({ ...fields, plate: event.target.value })} />
          </label>
          <div className="sts-scan-status">
            <button type="button" className="sheet-nav-btn" disabled={invalidVin || ![fields.name, fields.vin, fields.plate].some((entry) => entry.trim())}
              onClick={() => {
                onApply({ name: fields.name.trim(), vin: normalizeVin(fields.vin) ?? "", plate: fields.plate.trim() });
                reset();
                setApplied(true);
              }}>Подставить в форму</button>
            <button type="button" className="sheet-nav-btn" onClick={reset}>Отмена</button>
          </div>
        </fieldset>
      )}
    </div>
  );
}
