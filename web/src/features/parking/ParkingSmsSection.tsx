import { useState } from "react";
import type { ParkingSession } from "@shared/types";
import { t } from "../../lib/i18n.ts";
import { writeClipboard } from "../../lib/clipboard.ts";
import {
  buildMessengerShareText, buildParkingSms, buildSmsHref, buildTelegramShareUrl,
  cleanSmsPhone, type ParkingSmsAction,
} from "../../lib/parking-sms.ts";
import { getTelegramWebApp } from "../../lib/telegram.ts";
import { CityField, smsActions, type Car } from "./ParkingControls.tsx";

export function ParkingSmsSection({ active, car, mapUrl, timer }: { active: ParkingSession; car: Car; mapUrl?: string; timer: string }) {
  const [city, setCity] = useState(active.cityCode);
  const [zone, setZone] = useState(active.zoneCode);
  const [plate, setPlate] = useState<string | null>(null);
  const [hoursOverride, setHoursOverride] = useState<number | null>(null);
  const timerHours = active.expiresAt
    ? Math.max(1, Math.min(24, Math.ceil((Date.parse(active.expiresAt) - Date.parse(active.startedAt)) / 3600_000)))
    : null;
  const hours = hoursOverride ?? timerHours ?? 1;
  const [action, setAction] = useState<ParkingSmsAction>("start");
  const [customPhone, setCustomPhone] = useState("");
  const [customBody, setCustomBody] = useState("");
  const [copyStatus, setCopyStatus] = useState<{ body: string; ok: boolean } | null>(null);
  const sms = city ? buildParkingSms(city, action, zone, plate ?? car.plate, hours) : { phone: cleanSmsPhone(customPhone), body: customBody.trim() };
  const ready = /\d/.test(sms.phone) && !!sms.body;

  async function share() {
    const text = buildMessengerShareText({ ...(ready ? sms : {}), carName: car.name, spot: active.spotNote || active.zoneCode, mapUrl, timer });
    if (navigator.share) {
      try {
        await navigator.share({ text });
        return;
      } catch (error) {
        if (error instanceof Error && error.name === "AbortError") return;
      }
    }
    const url = buildTelegramShareUrl(text, mapUrl ?? window.location.origin);
    const telegram = getTelegramWebApp();
    if (telegram?.openTelegramLink) telegram.openTelegramLink(url);
    else window.location.assign(url);
  }

  return <section className="parking-card">
    <h3>{t("ParkingSheet.smsMessagesMessenger")}</h3>
    <CityField city={city} onChange={setCity} />
    {city ? <>
      <div className="parking-actions" role="group" aria-label={t("ParkingSheet.smsCommand")}>
        {smsActions.map(([value, label]) => (
          <button key={value} type="button" aria-pressed={value === action} onClick={() => setAction(value)}>{label}</button>
        ))}
      </div>
      {action === "start" && <div className="parking-fields-pair">
        <label>{t("ParkingSheet.zone")}<input maxLength={32} placeholder="1001" value={zone} onChange={event => setZone(event.target.value)} /></label>
        <label>{t("ParkingSheet.licensePlate")}<input value={plate ?? car.plate} onChange={event => setPlate(event.target.value)} autoCapitalize="characters" /></label>
      </div>}
      {action !== "stop" && <div className="parking-actions" role="group" aria-label={t("ParkingSheet.numberOfHours")}>
        {[1, 2, 3, 4, ...(hours > 4 ? [hours] : [])].map(value => <button type="button" key={value} aria-pressed={hours === value}
          onClick={() => setHoursOverride(value)}>{value} {t("ParkingSheet.h2")}</button>)}
      </div>}
    </> : <>
      <label>{t("ParkingSheet.recipientNumber")}<input type="tel" value={customPhone} onChange={event => setCustomPhone(event.target.value)} /></label>
      <label>{t("ParkingSheet.smsText")}<textarea rows={2} value={customBody} onChange={event => setCustomBody(event.target.value)} /></label>
    </>}
    {(sms.phone || sms.body) && <output className="parking-command block wrap-anywhere">{[sms.phone, sms.body].filter(Boolean).join(" · ")}</output>}
    {city && action === "start" && timerHours !== null && hours !== timerHours &&
      <p className="parking-sms-warning" role="status">
        {t("ParkingSheet.timerSetFor")} {timerHours} {t("ParkingSheet.hSMSFor")} {hours} {t("ParkingSheet.hCheckBothDurationsSoYourReminderArrives")}
      </p>}
    <div className="parking-actions">
      {ready
        ? <a href={buildSmsHref(sms.phone, sms.body)}>{t("ParkingSheet.openMessages")}</a>
        : <button type="button" disabled>{t("ParkingSheet.openMessages")}</button>}
      <button type="button" onClick={() => void share()}>{t("ParkingSheet.shareInMessenger")}</button>
      <button type="button" disabled={!sms.body} onClick={async () => setCopyStatus({ body: sms.body, ok: await writeClipboard(sms.body) })}>
        {copyStatus?.body === sms.body && copyStatus.ok ? t("ParkingSheet.copied") : t("ParkingSheet.copy")}
      </button>
    </div>
    {copyStatus?.body === sms.body && <small role="status">{copyStatus.ok ? t("ParkingSheet.smsCopied") : t("ParkingSheet.selectAndCopyTheSMSTextManually")}</small>}
    <details className="parking-sms-help">
      <summary>{t("ParkingSheet.howSMSPaymentsWork")}</summary>
      <ul>
        <li>{t("ParkingSheet.checkInNeverTakesPaymentOrSendsAn")}</li>
        <li>{t("ParkingSheet.paymentComesFromTheBalanceOfThe")} <strong>{t("ParkingSheet.simCardYouUseToSendTheSMS")}</strong>{t("ParkingSheet.orTheParkingAccountLinkedToThatNumber")}</li>
        <li>{t("ParkingSheet.waitForA")} <strong>{t("ParkingSheet.confirmationSMS")}</strong> {t("ParkingSheet.fromYourCarrierOrParkingService")}</li>
        <li>{t("ParkingSheet.theStopCommand")}<code>С</code>, <code>Р16*С</code> {t("ParkingSheet.or")} <code>S</code>{t("ParkingSheet.endsPaidParkingEarlyAnyRemainingBalanceReturns")}</li>
        <li>{t("ParkingSheet.shareInMessengerSendsTheSMSTextOr")}</li>
      </ul>
    </details>
  </section>;
}
