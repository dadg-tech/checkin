import { useState } from "react";
import { createRoot } from "react-dom/client";
import { useQuery } from "@tanstack/react-query";
import type { CarPassport, ServiceBookResponse } from "@shared/types";
import { api } from "../lib/api.ts";
import { useSessionQuery } from "../lib/queries/session.ts";
import { formatDateRu, formatMonthRu, todayIso } from "../lib/date.ts";
import { language, t } from "../lib/i18n.ts";
import { formatKopecks, formatOdometerKm } from "../lib/money.ts";
import { ownerPrint, resalePrint, workByYear, type PassportPrint } from "../lib/passport-print.ts";
import styles from "./PassportPrint.css?inline";

function reading(km: number | null) {
  return km === null ? "—" : formatOdometerKm(km);
}

function PrintPage({ data, onPrint, yearly }: { data: PassportPrint; onPrint: () => void; yearly: boolean }) {
  const evidence = {
    qr: t("PassportPrint.qr"),
    receipt: t("PassportPrint.receipt"),
    attachment: t("PassportPrint.attachment"),
    none: t("PassportPrint.none"),
  };
  const privateRows = data.mode === "owner" ? [
    [t("PassportPrint.vehicle"), data.name],
    [t("PassportPrint.variant"), data.spec],
    ["VIN", data.vin],
    [t("PassportPrint.licensePlate"), data.plate],
    [t("PassportPrint.engine"), data.engine],
    [t("PassportPrint.trim"), data.trim],
    [t("PassportPrint.color"), data.color],
    [t("PassportPrint.purchaseDate"), data.purchaseDate && formatDateRu(data.purchaseDate, 0)],
    [t("PassportPrint.purchasePrice"), data.purchasePrice !== null && formatKopecks(data.purchasePrice)],
    [t("PassportPrint.initialMileage"), data.initialKm && reading(data.initialKm)],
  ] : [];
  return <>
    <nav>
      <button type="button" onClick={onPrint}>{t("PassportPrint.saveAsPDF")}</button>
      <p>{t("PassportPrint.reviewThisDocumentChoosePDFInThePrint")}</p>
    </nav>
    <main>
      <header>
        <address>Check-in · {formatDateRu(todayIso(), 0)}</address>
        <h1>{t("PassportPrint.vehiclePassport")}</h1>
        {data.mode === "owner"
          ? <strong>{t("PassportPrint.privateCopyKeepThisDocumentConfidential")}</strong>
          : <strong>{t("PassportPrint.buyerCopyNoIdentifiersOrPrices")}</strong>}
        <p>{t("PassportPrint.basedOnGarageRecordsThisIsNotAn")}</p>
      </header>
      <dl>
        <div><dt>{t("PassportPrint.latestMileage")}</dt><dd>{reading(data.odometerKm)}</dd></div>
        <div><dt>{t("PassportPrint.workRecords")}</dt><dd>{data.works.length}</dd></div>
        {privateRows.map(([label, value]) => value ? <div key={String(label)}><dt>{label}</dt><dd>{value}</dd></div> : null)}
      </dl>
      <h2>{t("PassportPrint.mileageHistory")}</h2>
      {data.annual.length ? <table>
        <thead><tr>
          <th>{t("PassportPrint.year")}</th><th>{t("PassportPrint.minimum")}</th>
          <th>{t("PassportPrint.maximum")}</th><th>{t("PassportPrint.readings")}</th>
        </tr></thead>
        <tbody>{data.annual.map(row => <tr key={row.year}>
          <td>{row.year}</td><td>{reading(row.min)}</td><td>{reading(row.max)}</td><td>{row.count}</td>
        </tr>)}</tbody>
      </table> : <p>{t("PassportPrint.noReadingsRecorded")}</p>}
      {yearly && data.mode === "resale" && data.works.length > 0 && <>
        <h2>{t("PassportPrint.byYear")}</h2>
        <table>
          <thead><tr>
            <th>{t("PassportPrint.year")}</th><th>{t("PassportPrint.service")}</th>
            <th>{t("PassportPrint.repair")}</th><th>{t("PassportPrint.withEvidence")}</th>
          </tr></thead>
          <tbody>{workByYear(data.works).map(row => <tr key={row.year}>
            <td>{row.year}</td><td>{row.service}</td><td>{row.repair}</td><td>{row.withEvidence}</td>
          </tr>)}</tbody>
        </table>
      </>}
      <h2>{t("PassportPrint.serviceAndRepairs")}</h2>
      {data.works.length ? <table>
        <thead><tr>
          <th>{data.mode === "owner" ? t("PassportPrint.date") : t("PassportPrint.month")}</th>
          <th>{t("PassportPrint.work")}</th><th>{t("PassportPrint.mileage")}</th>
          <th>{t("PassportPrint.evidenceOnFile")}</th>
          {data.mode === "owner" && <th>{t("PassportPrint.cost")}</th>}
        </tr></thead>
        <tbody>{data.works.map((work, index) => <tr key={index}>
          <td>{!work.date ? "—" : data.mode === "owner" ? formatDateRu(work.date, 0) : formatMonthRu(work.date)}</td>
          <td>{"title" in work ? work.title : work.kind === "service" ? t("PassportPrint.service") : t("PassportPrint.repair")}</td>
          <td>{reading(work.odometerKm)}</td>
          <td>{evidence[work.evidence]}</td>
          {"amountKopecks" in work && <td>{work.amountKopecks === null ? "—" : formatKopecks(work.amountKopecks)}</td>}
        </tr>)}</tbody>
      </table> : <p>{t("PassportPrint.noWorkRecorded")}</p>}
    </main>
  </>;
}

function openPreview(data: PassportPrint, yearly: boolean) {
  const preview = window.open("about:blank", "_blank");
  if (!preview) return false;
  preview.opener = null;
  const doc = preview.document;
  doc.documentElement.lang = language;
  doc.title = data.mode === "owner" ? t("PassportPrint.privateVehiclePassport") : t("PassportPrint.buyerVehiclePassport");
  const viewport = doc.createElement("meta");
  viewport.name = "viewport";
  viewport.content = "width=device-width, initial-scale=1";
  const css = doc.createElement("style");
  css.textContent = styles;
  doc.head.append(viewport, css);
  const container = doc.createElement("div");
  doc.body.append(container);
  createRoot(container).render(<PrintPage data={data} yearly={yearly} onPrint={() => preview.print()} />);
  return true;
}

export function PassportPrintActions({ report, passport }: { report: ServiceBookResponse; passport?: CarPassport }) {
  const [privateCopy, setPrivateCopy] = useState(false);
  const [blocked, setBlocked] = useState(false);
  const session = useSessionQuery().data;
  const billing = useQuery({
    queryKey: ["passport-plan", session?.user?.id],
    queryFn: ({ signal }) => api.billingStatus(signal),
    enabled: Boolean(session?.billingEnabled && session.user),
    refetchInterval: ({ state }) => {
      const until = Date.parse(state.data?.premiumUntil ?? "");
      if (!Number.isFinite(until)) return false;
      if (state.error || until <= Date.now()) return 30_000;
      // Pay renews leases during their last ten seconds.
      return Math.max(5_000, until - Date.now() - 8_000);
    },
    retry: false,
    gcTime: 0,
  });
  function show(data: PassportPrint) {
    setPrivateCopy(false);
    const yearly = Boolean(session && !session.billingEnabled) || Date.parse(billing.data?.premiumUntil ?? "") > Date.now();
    setBlocked(!openPreview(data, yearly));
  }
  const personal = privateCopy && passport;
  return <div className="service-book-toolbar">
    <h3 className="passport-export-title">
      {personal ? t("PassportPrint.privateVehiclePassport") : t("PassportPrint.buyerPDF")}
    </h3>
    {passport && <label className="passport-export-mode flex items-center gap-2 min-h-tap">
      <input type="checkbox" checked={privateCopy} onChange={event => {
        setBlocked(false);
        setPrivateCopy(event.target.checked);
      }} />
      {t("PassportPrint.privateCopy")}
    </label>}
    <div className="service-book-toolbar-row flex flex-wrap items-center justify-between gap-2.5 min-w-0">
      <p className="service-book-screen-note" aria-live="polite">
        {personal
          ? t("PassportPrint.mileageVehicleDetailsVINPlatePurchaseInformationWork")
          : t("PassportPrint.pdfWithMileageAndMonthlyWorkTypesNo")}
      </p>
      <button type="button" className="service-book-btn primary" onClick={() => show(personal ? ownerPrint(report, personal) : resalePrint(report))}>
        {personal ? t("PassportPrint.openPrivateCopy") : t("PassportPrint.buyerVehiclePassport")}
      </button>
    </div>
    {blocked && <p role="alert">{t("PassportPrint.openCheckInInABrowserAndAllow")}</p>}
  </div>;
}
