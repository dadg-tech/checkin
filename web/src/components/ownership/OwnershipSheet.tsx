import { t } from '../../lib/i18n.ts';
import { ownershipTitles } from "./titles.ts";
import { lazy, Suspense, useLayoutEffect, useRef, useState } from "react";
import type { AgreedEstimate, CarResponse, ServiceLog, WorkOrderLine } from "@shared/types";
import { getErrorMessage } from "../../lib/api.ts";
import { currentMonthIso, todayIso } from "../../lib/date.ts";
import { GarageAccessProvider, useGarageAccess } from "../../lib/garage-access.tsx";
import { useCarPassportQuery, useMaintenanceQuery, useOdometerQuery, useSummaryQuery } from "../../lib/queries.ts";
import { DraggableSheet } from "../DraggableSheet.tsx";
import type { OwnershipAction } from "./OwnershipEntry.tsx";
import type { VisitPayment } from "./ServicePayment.tsx";
import type { WorkOrderPrefill } from "../../lib/work-order-prefill.ts";
import "./OwnershipSheet.css";

const Assistant = lazy(() => import("./Assistant.tsx").then(m => ({ default: m.Assistant })));
const Forecast = lazy(() => import("./Forecast.tsx").then(m => ({ default: m.Forecast })));
const Parts = lazy(() => import("./Parts.tsx").then(m => ({ default: m.Parts })));
const MyWorkshops = lazy(() => import("./MyWorkshops.tsx"));
const RetrofitProjects = lazy(() => import("./RetrofitProjects.tsx"));
const Estimate = lazy(() => import("./Estimate.tsx").then(m => ({ default: m.Estimate })));
const ServicePayment = lazy(() => import("./ServicePayment.tsx").then(m => ({ default: m.ServicePayment })));
const WorkOrderCommitSheet = lazy(() => import("./WorkOrderCommitSheet.tsx"));
const ServiceVisit = lazy(() => import("./ServiceVisit.tsx").then(m => ({ default: m.ServiceVisit })));
const Club = lazy(() => import("./Club.tsx").then(m => ({ default: m.Club })));

function SpendingPlan({ initial }: { initial: OwnershipAction["forecast"] }) {
  const calendar = useMaintenanceQuery();
  const readings = useOdometerQuery(true);
  const summary = useSummaryQuery(currentMonthIso());
  const forecast = summary.data?.forecast ?? initial;
  if (!calendar.data && !calendar.isError) return <p role="status">{t("OwnershipSheet.loadingMaintenancePlan")}</p>;
  return <>
    {[calendar, readings].map((query, i) => query.isError && <p role="alert" key={i} className="own-error">
      {i ? t("OwnershipSheet.mileage") : t("OwnershipSheet.maintenancePlan")} · {getErrorMessage(query.error)}{" "}
      <button type="button" onClick={() => void query.refetch()}>{t("OwnershipSheet.retry")}</button>
    </p>)}
    {calendar.data && <Forecast initial={forecast} items={calendar.data.items} readings={readings.data?.items ?? []} today={forecast?.asOf ?? todayIso()} />}
  </>;
}

type Props = {
  car: CarResponse; action: OwnershipAction; onReceipt: () => void; onClose: () => void;
  onOpenServiceLog: (log: ServiceLog) => void;
};

export default function OwnershipSheet({ car, action, onReceipt, onClose, onOpenServiceLog }: Props) {
  const [section, select] = useState(action.section);
  const [draft, setDraft] = useState<string | undefined>(section === "estimate" ? action.estimateText ?? "" : undefined);
  const [busy, setBusy] = useState(false);
  const [payment, setPayment] = useState<VisitPayment | undefined>(action.expense && { expense: action.expense });
  const [estimate, setEstimate] = useState<AgreedEstimate>();
  const [prefill, setPrefill] = useState<WorkOrderPrefill>();
  const [installation, setInstallation] = useState<WorkOrderLine>();
  const [review, setReview] = useState<string>();
  const access = useGarageAccess();
  const passport = useCarPassportQuery(section === "club" && !access.editor);
  const content = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    const sheet = content.current?.closest(".sheet-body");
    if (sheet) sheet.scrollTop = 0;
    content.current?.closest<HTMLElement>('[role="dialog"]')?.focus({ preventScroll: true });
  }, [section, payment]);

  return (
    <DraggableSheet open title={ownershipTitles[section]} onClose={onClose} dismissDisabled={busy}
      leftAction={section !== action.section && !payment && (
        <button type="button" className="sheet-nav-btn left" disabled={busy} onClick={() => select(action.section)}>{t("OwnershipSheet.back")}</button>
      )}
      rightAction={<button type="button" className="sheet-nav-btn right" disabled={busy} onClick={onClose}>{t("OwnershipSheet.close")}</button>}>
      <GarageAccessProvider value={car.archivedAt ? { ...access, manageCar: false, readOnly: true } : access}>
        <div className="ownership" ref={content}>
          <Suspense fallback={<p role="status">{t("OwnershipSheet.loading")}</p>}>
            {section === "forecast" && <SpendingPlan initial={action.forecast} />}
            {section === "workshops" && <MyWorkshops onBusy={setBusy} />}
            {section === "retrofits" && <RetrofitProjects carName={car.name} onBusy={setBusy} />}
            {section === "parts" && <Parts zone={action.zone} car={car} onOpenServiceLog={onOpenServiceLog} onVisit={work => {
              setInstallation(work);
              select("visit");
            }} />}
            {section === "receipt" && <ServicePayment onBusy={setBusy} onReceipt={onReceipt} onClose={onClose}
              onPlanVisit={() => select("planVisit")}
              onEstimate={() => { setDraft(previous => previous ?? ""); select("estimate"); }}
              onVisit={paid => { setPayment(paid); setEstimate(undefined); setPrefill(undefined); select("visit"); }} />}
            {section === "lastOrder" && <ServicePayment importOrder={car} onBusy={setBusy} onClose={onClose}
              onVisit={paid => { setPayment(paid); setPrefill(undefined); select("visit"); }} />}
            {section === "visit" && (payment
              ? <WorkOrderCommitSheet payment={payment} estimate={estimate} installation={installation} onBusy={setBusy} onClose={onClose} />
              : <ServicePayment estimate={estimate} prefill={prefill} onBusy={setBusy} onVisit={setPayment} onClose={onClose} />)}
            {section === "planVisit" && <ServiceVisit estimate={estimate} onBusy={setBusy} onClose={onClose} />}
            {section === "club" && <Club car={car} vin={passport.data?.vin} />}
            {(section === "assistant" || action.section === "assistant" || review) && (
              <div hidden={section !== "assistant"}>
                <Assistant estimate={review} onEstimate={text => {
                  setDraft(previous => text ?? previous ?? "");
                  select("estimate");
                }} />
              </div>
            )}
            {draft !== undefined && (
              <div hidden={section !== "estimate"}>
                <Estimate key={draft} initialEstimateId={action.estimateId} today={todayIso()} initialText={draft} onEdit={() => setReview(undefined)}
                  fromAssistant={action.section === "assistant"}
                  onPlanVisit={saved => { setEstimate(saved); select("planVisit"); }}
                  onVisit={(saved, expense, next) => {
                    setPrefill(next);
                    if (expense) setPayment({
                      expense,
                      text: next?.text,
                      odometerKm: next?.odometerKm ?? undefined,
                      sourceFile: next?.file,
                      fromEstimate: !!next?.text,
                    });
                    setEstimate(saved);
                    select(current => current === "estimate" ? "visit" : current);
                  }}
                  onAsk={summary => { setReview(summary); select("assistant"); }} />
              </div>
            )}
          </Suspense>
        </div>
      </GarageAccessProvider>
    </DraggableSheet>
  );
}
