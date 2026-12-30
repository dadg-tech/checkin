import "../styles/records.css";
import "../styles/secondary.css";
import { displayCarName } from "../lib/car-name.ts";
import { PassportPrintActions } from "./PassportPrint.tsx";
import { t } from "../lib/i18n.ts";
import { useEffect, useMemo, useRef, useState } from "react";
import { useMutation } from "@tanstack/react-query";
import type { ServiceBookResponse } from "@shared/types";
import { LOG_LABELS } from "../lib/maintenance-format.ts";
import { getErrorMessage } from "../lib/api.ts";
import { useCarScope } from "../lib/car-scope.ts";
import { useGarageAccess } from "../lib/garage-access.tsx";
import { formatDateRu, todayIso } from "../lib/date.ts";
import { formatKopecks, formatOdometerKm } from "../lib/money.ts";
import {
  useAssistantStatusQuery,
  useCarPassportQuery,
  useSaveCarPassportMutation,
  useServiceBookQuery,
} from "../lib/queries.ts";
import { buildResalePassportReadModel } from "../lib/resale-passport.ts";
import { formatUsedSupplies } from "../lib/supplies.ts";
import { CopyableAIDraft } from "./CopyableAIDraft.tsx";
import { CarCover } from "./CarCover.tsx";
import { CarPassportSection } from "./CarPassportSection.tsx";
import { Icon } from "../ui/Icon.tsx";
import { useDiscardChanges } from "../ui/useDiscardChanges.tsx";
import { usePageEscape } from "../ui/usePageEscape.ts";
import { ServiceBookLinks } from "./ServiceBookLinks.tsx";
import { OwnershipTransferOffers } from "./OwnershipTransferOffers.tsx";
import { StoLinkSection } from "./StoLinkSection.tsx";
import "./ServiceBook.css";

interface ServiceBookProps {
  compact: boolean;
  isOffline: boolean;
  archived: boolean;
  inMiniApp: boolean;
  backLabel: string;
  onBack: () => void;
}

const READING_SOURCE_LABELS: Record<ServiceBookResponse["readings"][number]["source"], string> = {
  manual: t("ServiceBook.manual"),
  expense: t("ServiceBook.fromAnExpense"),
  service: t("ServiceBook.fromAWorkRecord"),
};

const EVIDENCE = {
  qr: { icon: "qr", label: t("ServiceBook.receiptQRCodeProvided") },
  receipt: { icon: "receipt", label: t("ServiceBook.fromAReceiptOrWorkOrder") },
  attachment: { icon: "document", label: t("ServiceBook.fileAttached") },
  none: { icon: "history", label: t("ServiceBook.unverified") },
} as const;

function readingCountLabel(count: number): string {
  const mod10 = count % 10;
  const mod100 = count % 100;
  if (mod10 === 1 && mod100 !== 11) return t(`${count} замер`, `${count} reading${count === 1 ? "" : "s"}`);
  if (mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14)) return t("ServiceBook.countReadings", { count: count });
  return t("ServiceBook.countReadings2", { count: count });
}

function WorkEvidence({ work }: { work: ServiceBookResponse["works"][number] }) {
  const kind = work.evidence ?? (work.attachments?.length ? "attachment" : "none");
  const { icon, label } = EVIDENCE[kind];
  return (
    <span data-evidence={kind}>
      <Icon name={icon} size={16} />
      {label}
    </span>
  );
}

export function ServiceBook({ compact, isOffline, inMiniApp, archived, backLabel, onBack }: ServiceBookProps) {
  const { editor, manageCar } = useGarageAccess();
  const { api } = useCarScope();
  const aiStatus = useAssistantStatusQuery(!isOffline && !archived && !editor);
  const listing = useMutation({ networkMode: "always", mutationFn: () => api.saleListingAI({ consent: true }) });
  const [hidePrices, setHidePrices] = useState(true);
  const [vinTarget, setVinTarget] = useState<HTMLInputElement | HTMLButtonElement | null>(null);
  const headingRef = useRef<HTMLHeadingElement | null>(null);
  const passportField = useRef<HTMLElement | null>(null);
  const historyHeading = useRef<HTMLHeadingElement>(null);
  const shareHeading = useRef<HTMLHeadingElement>(null);
  const serviceBookQuery = useServiceBookQuery();
  const report = serviceBookQuery.data;
  const passportQuery = useCarPassportQuery(Boolean(report));
  const savePassport = useSaveCarPassportMutation();
  const [passportDirty, setPassportDirty] = useState(false);
  const [passportBusy, setPassportBusy] = useState(false);
  const { requestClose, discardDialog } = useDiscardChanges({
    dirty: passportDirty, busy: passportBusy, onClose: onBack, telegram: true,
    onKeepEditing: () => passportField.current?.focus({ preventScroll: true }),
  });
  usePageEscape(requestClose);

  useEffect(() => {
    window.scrollTo(0, 0);
    headingRef.current?.focus({ preventScroll: true });
  }, []);

  const isLoading = serviceBookQuery.isPending;
  const hasError = serviceBookQuery.isError;
  const readModel = useMemo(
    () => buildResalePassportReadModel({ report, passport: passportQuery.data }),
    [report, passportQuery.data],
  );
  const readiness = readModel.readiness;

  const carName = displayCarName(report?.car.name.trim() ?? "");
  const carSpec = report?.car.spec.trim() ?? "";
  const carPlate = report?.car.plate.trim() ?? "";
  const lastService = report?.works.find((work) => work.kind === "service");
  const reportDate = todayIso();
  const updatedDate = report?.car.odometerUpdatedAt
    ? report.car.odometerUpdatedAt.slice(0, 10)
    : null;
  const readOnly = isOffline || archived || !manageCar;

  function goToSection(heading: HTMLHeadingElement | null) {
    heading?.focus({ preventScroll: true });
    heading?.scrollIntoView({ block: "start" });
  }

  function editVin() {
    if (vinTarget instanceof HTMLButtonElement) vinTarget.click();
    else if (vinTarget) {
      vinTarget.focus();
      vinTarget.scrollIntoView({ block: "start" });
    }
  }

  const readinessBadges = [
    {
      key: "vin",
      icon: "document" as const,
      label: "VIN",
      value: readiness.hasVin ? t("ServiceBook.provided") : t("ServiceBook.missing"),
      ready: readiness.hasVin,
    },
    {
      key: "works",
      icon: "receipt" as const,
      label: t("R5Book.evidenceLabel"),
      value: t("ServiceBook.verifiedworksOfTotalWorks", { verifiedWorks: readiness.verifiedWorks, totalWorks: readiness.totalWorks }),
      ready: readiness.verifiedWorks > 0,
    },
    {
      key: "mileage",
      icon: "gauge" as const,
      label: t("ServiceBook.odometerHistory"),
      value: readingCountLabel(readiness.odometerReadings),
      ready: readiness.odometerReadings > 0,
    },
  ];

  return (
    <main className="service-book-page w-full min-h-dvh flex flex-col items-center gap-[14px] bg-canvas text-content" data-layout={compact ? "compact" : undefined} aria-busy={isLoading}>
      <div className="service-book-sheet w-full min-w-0 wrap-anywhere">
        <div className="service-book-private-print hidden">
          <strong>{t("R5Book.ownerPrint")}</strong>
          <p>{t("R5Book.ownerPrintWarning")}</p>
        </div>
        <header className="service-book-masthead min-w-0">
          <div className="service-book-toolbar-row flex flex-wrap items-center justify-between gap-2.5 min-w-0">
            <h1 ref={headingRef} tabIndex={-1} className="service-book-title text-content wrap-anywhere">
              {t("ServiceBook.serviceBook")}
            </h1>
            <button type="button" className="service-book-btn service-book-back" onClick={requestClose} disabled={passportBusy}>
              <Icon name={compact ? "chevron-left" : "back"} size={compact ? 22 : 16} /><span className={compact ? "sr-only" : undefined}>{backLabel}</span>
            </button>
          </div>
          <p className="service-book-subtitle text-secondary wrap-anywhere">{t("ServiceBook.digitalVehiclePassport")}</p>
          {report && !readOnly && aiStatus.data?.ownerDraftsAvailable && (
            <div className="form-group">
              <p className="maintenance-meta">{t("ServiceBook.toGenerateADraftAIReceivesVehicleDetails")}</p>
              <button type="button" className="service-book-btn" disabled={listing.isPending} onClick={() => listing.mutate()}>
                {listing.isPending ? t("ServiceBook.preparingDraft") : t("ServiceBook.listingDraftAI")}
              </button>
              {listing.error && <p role="alert">{getErrorMessage(listing.error)}</p>}
              {listing.data && <CopyableAIDraft label={t("ServiceBook.draftForAutoRuAndAvito")} text={[
                listing.data.title, listing.data.body, listing.data.highlights.map((item) => "• " + item).join("\n"),
              ].filter(Boolean).join("\n\n")} />}
            </div>
          )}

          {report ? (
            <section className="service-book-hero flex flex-col mt-4 text-content overflow-hidden" aria-label={t("ServiceBook.serviceBookCover")}>
              <CarCover
                src={report.car.coverUrl || ""}
                alt=""
                eager
              />
              <div className="service-book-hero-copy grid gap-1 min-w-0 p-4">
                <p className="service-book-hero-name">{carName || t("ServiceBook.vehicle")}</p>
                {carSpec && <p className="service-book-hero-meta text-secondary tabular-nums">{carSpec}</p>}
                {report.car.vin && <p className="service-book-hero-meta text-secondary tabular-nums">VIN {report.car.vin}</p>}
                <p className="service-book-hero-status">
                  {lastService
                    ? t("ServiceBook.lastMaintenanceFormatDateRu", { formatDateRu: formatDateRu(lastService.doneDate, 0) })
                    : t("ServiceBook.noMaintenanceRecords")}
                </p>
              </div>
            </section>
          ) : null}

          {report ? (
            <dl className="service-book-meta-grid grid gap-2 min-w-0">
              {carPlate ? (
                <div className="service-book-meta-item min-w-0 grid content-start gap-1 p-3 tabular-nums">
                  <dt>{t("ServiceBook.licensePlate")}</dt>
                  <dd>{carPlate}</dd>
                </div>
              ) : null}

              <div className="service-book-meta-item min-w-0 grid content-start gap-1 p-3 tabular-nums">
                <dt>{t("ServiceBook.latestOdometerReading")}</dt>
                <dd className="tnum">
                  {report.car.odometerKm > 0 ? formatOdometerKm(report.car.odometerKm) : t("ServiceBook.unavailable")}
                  {updatedDate && report.car.odometerKm > 0 && (
                    <time className="service-book-reading-date" dateTime={updatedDate}>{formatDateRu(updatedDate, 0)}</time>
                  )}
                </dd>
              </div>

              <div className="service-book-meta-item min-w-0 grid content-start gap-1 p-3 tabular-nums">
                <dt>{t("ServiceBook.reportDate")}</dt>
                <dd className="tnum">
                  <time dateTime={reportDate}>{formatDateRu(reportDate, 0)}</time>
                </dd>
              </div>
            </dl>
          ) : null}

          {report && !hasError && (
            <div className="flex flex-wrap gap-2 mt-4 print:hidden">
              <button type="button" className="service-book-btn grow" onClick={() => goToSection(historyHeading.current)}>
                {t("ServiceBook.workAndMileage")}
              </button>
              {!editor && !archived && <button type="button" className="service-book-btn grow" onClick={() => goToSection(shareHeading.current)}>
                {t("ServiceBook.share")}
              </button>}
            </div>
          )}

          {report ? (
            <section className="service-book-readiness grid gap-3 mt-4 p-4 bg-group min-w-0" aria-label={t("ServiceBook.digitalPassportReadiness")}>
              <div className="service-book-readiness-head flex flex-wrap items-baseline justify-between min-w-0">
                <div className="service-book-readiness-copy grid gap-[2px] min-w-0">
                  <p className="service-book-readiness-eyebrow text-secondary wrap-anywhere">{t("ServiceBook.digitalPassportReadiness")}</p>
                  <p className="service-book-readiness-label text-content wrap-anywhere">{readiness.label}</p>
                </div>
                <p className="service-book-readiness-score leading-none text-content tnum" aria-label={t("ServiceBook.readinessScoreScoreOutOf100", { score: readiness.score })}>
                  {readiness.score}<span>/100</span>
                </p>
              </div>
              <div className="service-book-readiness-meter overflow-hidden" aria-hidden="true">
                <span style={{ width: `${readiness.score}%` }} />
              </div>
              <ul className="service-book-readiness-list grid gap-2 min-w-0">
                {readinessBadges.map((badge) => {
                  if (badge.key === "works" && readiness.totalWorks === 0) return null;
                  const content = <>
                    <Icon name={badge.icon} size={16} />
                    <span className="service-book-readiness-badge-copy grid gap-[1px] min-w-0 wrap-anywhere">
                      <span>{badge.label}</span>
                      <strong>{badge.value}</strong>
                    </span>
                  </>;
                  return <li key={badge.key} data-ready={badge.ready}>
                    {badge.key === "vin" && !badge.ready && !readOnly && vinTarget
                      ? <button type="button" className="service-book-vin-action flex items-center gap-2 min-h-tap w-full cursor-pointer" onClick={editVin}>
                        {content}<Icon name="next" size={12} weight="bold" />
                      </button>
                      : content}
                  </li>;
                })}
              </ul>
              {readiness.totalWorks > 0 && <p className="service-book-screen-note">{t("R5Book.evidenceHint")}</p>}
            </section>
          ) : null}

          {report && !hasError && (
            <PassportPrintActions report={report} passport={editor || passportQuery.isError ? undefined : passportQuery.data} />
          )}
        </header>

        {isLoading ? (
          <div className="service-book-state flex flex-col items-start gap-3 min-w-0" role="status">
            <p className="service-book-state-title text-content wrap-anywhere">{t("ServiceBook.loadingServiceBook")}</p>
          </div>
        ) : hasError ? (
          <div className="service-book-state flex flex-col items-start gap-3 min-w-0" role="alert">
            <p className="service-book-state-title text-content wrap-anywhere">
              {isOffline
                ? t("ServiceBook.serviceBookUnavailableOffline")
                : t("ServiceBook.couldNotLoadTheServiceBook")}
            </p>
            <p className="service-book-state-text text-secondary wrap-anywhere">
              {isOffline
                ? t("ServiceBook.connectToTheInternetAndTryAgain")
                : getErrorMessage(serviceBookQuery.error)}
            </p>
            <button
              type="button"
              className="service-book-btn"
              onClick={() => void serviceBookQuery.refetch()}
            >
              {t("ServiceBook.retry")}
            </button>
          </div>
        ) : report ? (
          <>
            {!editor && (
              <section className="service-book-section mt-6 min-w-0 service-book-share-section" aria-labelledby="service-book-share-heading">
                <div className="service-book-section-head flex flex-wrap items-baseline justify-between mb-[10px]">
                  <h2 ref={shareHeading} tabIndex={-1} id="service-book-share-heading" className="service-book-section-title scroll-mt-4 leading-[1.25] text-content">
                    {t(archived ? "OwnershipTransfer.title" : "ServiceBook.publicVehicleDossierAndBuyerTransfer")}
                  </h2>
                </div>
                {!archived && <ServiceBookLinks
                  isOffline={isOffline}
                  inMiniApp={inMiniApp}
                  redactionGuarantees={readModel.redactionGuarantees}
                  maskedVin={readModel.maskedVin}
                  report={report}
                />}
                <OwnershipTransferOffers archived={archived} isOffline={isOffline} />
                {!archived && <StoLinkSection isOffline={isOffline} inMiniApp={inMiniApp} />}
              </section>
            )}

            {editor && !archived && <StoLinkSection isOffline={isOffline} inMiniApp={inMiniApp} />}

            <section className="service-book-section mt-6 min-w-0 service-book-passport-section" aria-labelledby="service-book-passport-heading"
              onFocusCapture={event => {
                if (event.target.matches("input, select, textarea")) passportField.current = event.target;
              }}>
              <div className="service-book-section-head flex flex-wrap items-baseline justify-between mb-[10px]">
                <h2 id="service-book-passport-heading" className="service-book-section-title leading-[1.25] text-content">
                  {t("ServiceBook.vehiclePassport")}
                </h2>
              </div>
              <CarPassportSection
                open
                vinTarget={setVinTarget}
                onDirtyChange={setPassportDirty}
                onBusyChange={setPassportBusy}
                save={savePassport}
                profileBusy={false}
                readOnly={readOnly}
              />
            </section>

            <section className="service-book-section mt-6 min-w-0 service-book-history-section" aria-labelledby="service-book-history-heading">
              <div className="service-book-section-head flex flex-wrap items-baseline justify-between mb-[10px]">
                <h2 ref={historyHeading} tabIndex={-1} id="service-book-history-heading" className="service-book-section-title scroll-mt-4 leading-[1.25] text-content">
                  {t("ServiceBook.workAndOdometerTimeline")}
                </h2>
              </div>

              <div className="service-book-history-block min-w-0">
                <div className="service-book-subhead flex flex-wrap items-center justify-between mb-2 min-w-0">
                  <h3 id="service-book-works-heading" className="service-book-subheading text-content wrap-anywhere">
                    {t("ServiceBook.maintenanceAndRepairs")}
                  </h3>
                  {report.works.length > 0 && (
                    <label className="service-book-toggle inline-flex items-center gap-[10px] min-h-tap cursor-pointer">
                      <input
                        type="checkbox"
                        checked={hidePrices}
                        onChange={(event) => setHidePrices(event.target.checked)}
                      />
                      {t("ServiceBook.hidePrices")}
                    </label>
                  )}
                </div>

                {report.works.length > 0 ? (
                  <ol className="service-book-works min-w-0" aria-labelledby="service-book-works-heading">
                    {report.works.map((work) => (
                      <li key={work.id} className="service-book-work-item min-w-0">
                        <div className="service-book-work-top flex flex-wrap items-baseline justify-between min-w-0">
                          <div className="service-book-work-meta flex flex-wrap items-baseline text-secondary min-w-0 wrap-anywhere">
                            <time dateTime={work.doneDate}>{formatDateRu(work.doneDate, 0)}</time>
                            <span aria-hidden="true">·</span>
                            <span className="service-book-work-kind text-content">
                              {LOG_LABELS[work.kind]}
                            </span>
                            {work.odometerKm !== null ? (
                              <>
                                <span aria-hidden="true">·</span>
                                <span className="tnum">{formatOdometerKm(work.odometerKm)}</span>
                              </>
                            ) : null}
                          </div>

                          {!hidePrices && work.amountKopecks !== null ? (
                            <strong className="service-book-work-amount text-content wrap-anywhere tnum">
                              {formatKopecks(work.amountKopecks)}
                            </strong>
                          ) : null}
                        </div>

                        <h3 className="service-book-work-title text-content wrap-anywhere">{work.title}</h3>
                        {work.supplies?.length ? (
                          <p className="service-book-work-comment text-secondary wrap-anywhere">{formatUsedSupplies(work.supplies)}</p>
                        ) : null}

                        {work.comment.trim() ? (
                          <p className="service-book-work-comment text-secondary wrap-anywhere">{work.comment}</p>
                        ) : null}

                        {work.parts?.length > 0 && (
                          <ul className="service-book-parts">
                            {work.parts.map((part, index) => (
                              <li key={index}>{part.name}{part.sku && <strong> · {part.sku}</strong>}</li>
                            ))}
                          </ul>
                        )}
                        <div className="service-book-proof flex flex-wrap mt-2 text-secondary">
                          <WorkEvidence work={work} />
                          {work.archived && <span>{t("ServiceBook.fromTheOwnerSArchive")}</span>}
                        </div>
                      </li>
                    ))}
                  </ol>
                ) : (
                  <p className="service-book-empty text-secondary">{t("ServiceBook.noCompletedMaintenanceOrRepairsYet")}</p>
                )}
              </div>

              <div className="service-book-history-block min-w-0">
                <div className="service-book-subhead flex flex-wrap items-center justify-between mb-2 min-w-0">
                  <h3 id="service-book-readings-heading" className="service-book-subheading text-content wrap-anywhere">
                    {t("ServiceBook.odometerHistory")}
                  </h3>
                  {report.readings.length > 0 ? (
                    <span className="service-book-section-count text-secondary tnum">
                      {t("ServiceBook.records")}{report.readings.length}
                    </span>
                  ) : null}
                </div>

                {report.readings.length > 0 ? (
                  <table className="service-book-readings-table w-full" aria-labelledby="service-book-readings-heading">
                    <thead>
                      <tr>
                        <th scope="col">{t("ServiceBook.date")}</th>
                        <th scope="col">{t("ServiceBook.odometer")}</th>
                        <th scope="col">{t("ServiceBook.source")}</th>
                      </tr>
                    </thead>
                    <tbody>
                      {report.readings.map((reading) => (
                        <tr key={reading.id}>
                          <td className="tnum">
                            <time dateTime={reading.recordedDate}>
                              {formatDateRu(reading.recordedDate, 0)}
                            </time>
                          </td>
                          <td className="tnum">{formatOdometerKm(reading.odometerKm)}</td>
                          <td>
                            {reading.captureSource === "home_assistant" ? "Home Assistant" : READING_SOURCE_LABELS[reading.source]}
                            {reading.archived && <span className="service-book-archive block text-secondary">{t("ServiceBook.fromTheOwnerSArchive")}</span>}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                ) : (
                  <p className="service-book-empty text-secondary">{t("ServiceBook.noOdometerReadingsYet")}</p>
                )}
              </div>
            </section>
          </>
        ) : null}
      </div>
      {discardDialog}
    </main>
  );
}
