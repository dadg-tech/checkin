import { useEffect, useRef, useState, type ChangeEvent } from "react";
import { Icon } from "../ui/Icon.tsx";
import "./DashboardMileageScan.css";
import { dashboardMileageKm } from "../lib/dashboard-mileage.ts";
import { t } from "../lib/i18n.ts";
import { formatOdometerKm } from "../lib/money.ts";

export function DashboardMileageScan({ minimum, disabled, onConfirm }: {
  minimum: number;
  disabled: boolean;
  onConfirm: (km: number) => void;
}) {
  const picker = useRef<HTMLInputElement>(null);
  const active = useRef<AbortController | null>(null);
  const [result, setResult] = useState<{ km: number; preview: string } | null>(null);
  const [scanning, setScanning] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => () => active.current?.abort(), []);
  useEffect(() => () => { if (result) URL.revokeObjectURL(result.preview); }, [result]);

  async function recognize(event: ChangeEvent<HTMLInputElement>) {
    const file = event.currentTarget.files?.[0];
    event.currentTarget.value = "";
    if (!file || disabled || active.current) return;
    setResult(null);
    setError("");
    if (!file.type.startsWith("image/") || !file.size || file.size > 10 * 1024 * 1024) {
      setError(t("DashboardMileageScan.chooseAPhotoUpTo10MB"));
      return;
    }
    const scan = new AbortController();
    active.current = scan;
    setScanning(true);
    const signal = AbortSignal.any([scan.signal, AbortSignal.timeout(30_000)]);
    try {
      const { scanDashboard } = await import("../lib/sts-ocr.ts");
      const km = dashboardMileageKm(await scanDashboard(file, signal), minimum);
      if (scan.signal.aborted) return;
      if (km === null) throw new Error("Unclear dashboard mileage");
      setResult({ km, preview: URL.createObjectURL(file) });
    } catch {
      if (!scan.signal.aborted) {
        setError(t("DashboardMileageScan.couldNotReadTotalMileageCropThePhoto"));
      }
    } finally {
      if (!scan.signal.aborted) {
        active.current = null;
        setScanning(false);
      }
    }
  }

  return <div className="mileage-scan">
    <input ref={picker} type="file" accept="image/*" capture="environment" hidden onChange={(event) => void recognize(event)} />
    <button type="button" disabled={disabled || scanning} onClick={() => picker.current?.click()}>
      <Icon name="camera" size={22} />{t("DashboardMileageScan.dashboardPhoto")}
    </button>
    {scanning && <p role="status">{t("DashboardMileageScan.readingMileage")}</p>}
    {error && <p role="status">{error}</p>}
    {result && <div>
      <img src={result.preview} alt={t("DashboardMileageScan.odometerPhoto")} />
      <p>{t("DashboardMileageScan.checkTheReadingAgainstThePhoto")} · {formatOdometerKm(result.km)}</p>
      <button type="button" disabled={disabled || result.km < minimum} onClick={() => {
        onConfirm(result.km);
        setResult(null);
      }}>{t("DashboardMileageScan.confirmReading")}</button>
      <button type="button" onClick={() => setResult(null)}>{t("DashboardMileageScan.cancel")}</button>
    </div>}
  </div>;
}
