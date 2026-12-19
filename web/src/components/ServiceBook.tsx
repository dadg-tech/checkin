import { useEffect, useRef, useState } from "react";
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
import { Icon } from "./Icons.tsx";
import { ServiceBookLinks } from "./ServiceBookLinks.tsx";
import { StoLinkSection } from "./StoLinkSection.tsx";
import "./ServiceBook.css";

interface ServiceBookProps {
  isOffline: boolean;
  archived: boolean;
  inMiniApp: boolean;
  onBack: () => void;
}

const READING_SOURCE_LABELS: Record<ServiceBookResponse["readings"][number]["source"], string> = {
  manual: "Вручную",
  expense: "Из расхода",
  service: "Из работы",
};

const EVIDENCE = {
  qr: { icon: "qr", label: "Указан QR чека" },
  receipt: { icon: "receipt", label: "Из чека или заказ-наряда" },
  attachment: { icon: "document", label: "Файл прикреплён" },
  none: { icon: "history", label: "Без подтверждения" },
} as const;

function readingCountLabel(count: number): string {
  const mod10 = count % 10;
  const mod100 = count % 100;
  if (mod10 === 1 && mod100 !== 11) return `${count} замер`;
  if (mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14)) return `${count} замера`;
  return `${count} замеров`;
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

export function ServiceBook({ isOffline, inMiniApp, archived, onBack }: ServiceBookProps) {
  const { editor } = useGarageAccess();
  const { api } = useCarScope();
  const aiStatus = useAssistantStatusQuery(!isOffline && !archived && !editor);
  const listing = useMutation({ networkMode: "always", mutationFn: () => api.saleListingAI({ consent: true }) });
  const [hidePrices, setHidePrices] = useState(true);
  const headingRef = useRef<HTMLHeadingElement | null>(null);
  const serviceBookQuery = useServiceBookQuery();
  const report = serviceBookQuery.data;
  const passportQuery = useCarPassportQuery(Boolean(report));
  const savePassport = useSaveCarPassportMutation();

  useEffect(() => {
    window.scrollTo(0, 0);
    headingRef.current?.focus({ preventScroll: true });
  }, []);

  const isLoading = serviceBookQuery.isPending;
  const hasError = serviceBookQuery.isError;
  const readModel = buildResalePassportReadModel({ report, passport: passportQuery.data });
  const readiness = readModel.readiness;

  const carName = report?.car.name.trim() ?? "";
  const carSpec = report?.car.spec.trim() ?? "";
  const carPlate = report?.car.plate.trim() ?? "";
  const lastService = report?.works.find((work) => work.kind === "service");
  const reportDate = todayIso();
  const updatedDate = report?.car.odometerUpdatedAt
    ? report.car.odometerUpdatedAt.slice(0, 10)
    : null;
  const readOnly = isOffline || archived || editor;

  const readinessBadges = [
    {
      key: "vin",
      icon: "document" as const,
      label: "VIN",
      value: readiness.hasVin ? "указан" : "не указан",
      ready: readiness.hasVin,
    },
    {
      key: "works",
      icon: "receipt" as const,
      label: "Подтверждённые работы",
      value: `${readiness.verifiedWorks} из ${readiness.totalWorks}`,
      ready: readiness.verifiedWorks > 0,
    },
    {
      key: "mileage",
      icon: "gauge" as const,
      label: "История пробега",
      value: readingCountLabel(readiness.odometerReadings),
      ready: readiness.odometerReadings > 0,
    },
  ];

  return (
    <main className="service-book-page" aria-busy={isLoading}>
      <div className="service-book-sheet">
        <header className="service-book-masthead">
          <div className="service-book-toolbar-row">
            <h1 ref={headingRef} tabIndex={-1} className="service-book-title">
              Сервисная книжка
            </h1>
            <button type="button" className="service-book-btn service-book-back" onClick={onBack}>
              <Icon name="previous" size={16} />Назад к ТО
            </button>
          </div>
          <p className="service-book-subtitle">Цифровой паспорт автомобиля</p>
          {report && !readOnly && aiStatus.data?.ownerDraftsAvailable && (
            <div className="form-group">
              <p className="maintenance-meta">Для черновика отправим ИИ данные автомобиля, период владения и работы, подтверждённые чеками.</p>
              <button type="button" className="service-book-btn" disabled={listing.isPending} onClick={() => listing.mutate()}>
                {listing.isPending ? "Готовим черновик…" : "Черновик объявления (ИИ)"}
              </button>
              {listing.error && <p role="alert">{getErrorMessage(listing.error)}</p>}
              {listing.data && <CopyableAIDraft label="Черновик для Авто.ру и Авито" text={[
                listing.data.title, listing.data.body, listing.data.highlights.map((item) => "• " + item).join("\n"),
              ].filter(Boolean).join("\n\n")} />}
            </div>
          )}

          {report ? (
            <section className="service-book-hero" aria-label="Обложка сервисной книжки">
              <CarCover
                src={report.car.coverUrl || ""}
                alt=""
                eager
              />
              <div className="service-book-hero-copy">
                <p className="service-book-hero-name">{carName || "Автомобиль"}</p>
                {carSpec && <p className="service-book-hero-meta">{carSpec}</p>}
                <p className="service-book-hero-meta">{report.car.vin ? `VIN ${report.car.vin}` : "VIN не указан"}</p>
                <p className="service-book-hero-status">
                  {lastService
                    ? `Последнее ТО · ${formatDateRu(lastService.doneDate, 0)}`
                    : "Нет записей ТО"}
                </p>
              </div>
            </section>
          ) : null}

          {report ? (
            <dl className="service-book-meta-grid">
              {carPlate ? (
                <div className="service-book-meta-item">
                  <dt>Госномер</dt>
                  <dd>{carPlate}</dd>
                </div>
              ) : null}

              <div className="service-book-meta-item">
                <dt>Последний пробег</dt>
                <dd className="tnum">
                  {report.car.odometerKm > 0 ? formatOdometerKm(report.car.odometerKm) : "Не указан"}
                  {updatedDate && report.car.odometerKm > 0 && (
                    <time className="service-book-reading-date" dateTime={updatedDate}>{formatDateRu(updatedDate, 0)}</time>
                  )}
                </dd>
              </div>

              <div className="service-book-meta-item">
                <dt>Дата отчёта</dt>
                <dd className="tnum">
                  <time dateTime={reportDate}>{formatDateRu(reportDate, 0)}</time>
                </dd>
              </div>
            </dl>
          ) : null}

          {report ? (
            <section className="service-book-readiness" aria-label="Готовность цифрового паспорта">
              <div className="service-book-readiness-head">
                <div className="service-book-readiness-copy">
                  <p className="service-book-readiness-eyebrow">Готовность цифрового паспорта</p>
                  <p className="service-book-readiness-label">{readiness.label}</p>
                </div>
                <p className="service-book-readiness-score tnum" aria-label={`Оценка готовности ${readiness.score} из 100`}>
                  {readiness.score}<span>/100</span>
                </p>
              </div>
              <div className="service-book-readiness-meter" aria-hidden="true">
                <span style={{ width: `${readiness.score}%` }} />
              </div>
              <ul className="service-book-readiness-list">
                {readinessBadges.map((badge) => (
                  <li key={badge.key} data-ready={badge.ready}>
                    <Icon name={badge.icon} size={16} />
                    <span className="service-book-readiness-badge-copy">
                      <span>{badge.label}</span>
                      <strong>{badge.value}</strong>
                    </span>
                  </li>
                ))}
              </ul>
            </section>
          ) : null}

          {report && (
            <div className="service-book-toolbar">
              <div className="service-book-toolbar-row">
                <button type="button" className="service-book-btn" onClick={() => window.print()}>Сохранить в PDF</button>
                <p className="service-book-screen-note">
                  В окне печати выберите сохранение в PDF.{inMiniApp && " Если окно не открывается, войдите в Чек-ин через браузер."}
                </p>
              </div>
            </div>
          )}
        </header>

        {isLoading ? (
          <div className="service-book-state" role="status">
            <p className="service-book-state-title">Загружаем сервисную книжку…</p>
          </div>
        ) : hasError ? (
          <div className="service-book-state" role="alert">
            <p className="service-book-state-title">
              {isOffline
                ? "Сервисная книжка недоступна без сети"
                : "Не удалось загрузить сервисную книжку"}
            </p>
            <p className="service-book-state-text">
              {isOffline
                ? "Подключите интернет и попробуйте снова."
                : getErrorMessage(serviceBookQuery.error)}
            </p>
            <button
              type="button"
              className="service-book-btn"
              onClick={() => void serviceBookQuery.refetch()}
            >
              Повторить
            </button>
          </div>
        ) : report ? (
          <>
            {!editor && !archived && (
              <section className="service-book-section service-book-share-section" aria-labelledby="service-book-share-heading">
                <div className="service-book-section-head">
                  <h2 id="service-book-share-heading" className="service-book-section-title">
                    Публичное досье и передача покупателю
                  </h2>
                </div>
                <ServiceBookLinks
                  isOffline={isOffline}
                  inMiniApp={inMiniApp}
                  redactionGuarantees={readModel.redactionGuarantees}
                  maskedVin={readModel.maskedVin}
                />
              </section>
            )}

            {editor && !archived && <StoLinkSection isOffline={isOffline} inMiniApp={inMiniApp} />}

            <section className="service-book-section service-book-passport-section" aria-labelledby="service-book-passport-heading">
              <div className="service-book-section-head">
                <h2 id="service-book-passport-heading" className="service-book-section-title">
                  Паспорт автомобиля
                </h2>
              </div>
              <CarPassportSection
                open
                save={savePassport}
                profileBusy={false}
                readOnly={readOnly}
              />
            </section>

            <section className="service-book-section service-book-history-section" aria-labelledby="service-book-history-heading">
              <div className="service-book-section-head">
                <h2 id="service-book-history-heading" className="service-book-section-title">
                  Хронология работ и пробега
                </h2>
              </div>

              <div className="service-book-history-block">
                <div className="service-book-subhead">
                  <h3 id="service-book-works-heading" className="service-book-subheading">
                    ТО и ремонты
                  </h3>
                  {report.works.length > 0 && (
                    <label className="service-book-toggle">
                      <input
                        type="checkbox"
                        checked={hidePrices}
                        onChange={(event) => setHidePrices(event.target.checked)}
                      />
                      Скрыть цены
                    </label>
                  )}
                </div>

                {report.works.length > 0 ? (
                  <ol className="service-book-works" aria-labelledby="service-book-works-heading">
                    {report.works.map((work) => (
                      <li key={work.id} className="service-book-work-item">
                        <div className="service-book-work-top">
                          <div className="service-book-work-meta">
                            <time dateTime={work.doneDate}>{formatDateRu(work.doneDate, 0)}</time>
                            <span aria-hidden="true">·</span>
                            <span className="service-book-work-kind">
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
                            <strong className="service-book-work-amount tnum">
                              {formatKopecks(work.amountKopecks)}
                            </strong>
                          ) : null}
                        </div>

                        <h3 className="service-book-work-title">{work.title}</h3>
                        {work.supplies?.length ? (
                          <p className="service-book-work-comment">{formatUsedSupplies(work.supplies)}</p>
                        ) : null}

                        {work.comment.trim() ? (
                          <p className="service-book-work-comment">{work.comment}</p>
                        ) : null}

                        {work.parts?.length > 0 && (
                          <ul className="service-book-parts">
                            {work.parts.map((part, index) => (
                              <li key={index}>{part.name}{part.sku && <strong> · {part.sku}</strong>}</li>
                            ))}
                          </ul>
                        )}
                        <div className="service-book-proof">
                          <WorkEvidence work={work} />
                          {work.archived && <span>Из архива владельца</span>}
                        </div>
                      </li>
                    ))}
                  </ol>
                ) : (
                  <p className="service-book-empty">Выполненных работ по ТО и ремонту пока нет.</p>
                )}
              </div>

              <div className="service-book-history-block">
                <div className="service-book-subhead">
                  <h3 id="service-book-readings-heading" className="service-book-subheading">
                    История пробега
                  </h3>
                  {report.readings.length > 0 ? (
                    <span className="service-book-section-count tnum">
                      Записей: {report.readings.length}
                    </span>
                  ) : null}
                </div>

                {report.readings.length > 0 ? (
                  <table className="service-book-readings-table" aria-labelledby="service-book-readings-heading">
                    <thead>
                      <tr>
                        <th scope="col">Дата</th>
                        <th scope="col">Пробег</th>
                        <th scope="col">Источник</th>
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
                            {READING_SOURCE_LABELS[reading.source]}
                            {reading.archived && <span className="service-book-archive">Из архива владельца</span>}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                ) : (
                  <p className="service-book-empty">Записей пробега пока нет.</p>
                )}
              </div>
            </section>
          </>
        ) : null}
      </div>
    </main>
  );
}
