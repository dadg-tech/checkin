import "../../styles/records.css";
import "../../styles/secondary.css";
import { t } from '../../lib/i18n.ts';
import { ownershipTitles } from "./titles.ts";
import { lazy, Suspense, useLayoutEffect, useRef, useState } from "react";
import type { AgreedEstimate, CarResponse, ServiceLog, WorkOrderLine } from "@shared/types";
import { currentMonthIso, todayIso } from "../../lib/date.ts";
import { GarageAccessProvider, useGarageAccess } from "../../lib/garage-access.tsx";
import { useMaintenanceQuery, useOdometerQuery, useSummaryQuery } from "../../lib/queries.ts";
import { Sheet } from "../../ui/Sheet.tsx";
import { useDiscardChanges, useSheetTelegramBack } from "../../ui/useDiscardChanges.tsx";
import type { OwnershipAction } from "./OwnershipEntry.tsx";
import type { VisitPayment } from "./ServicePayment.tsx";
import type { WorkOrderPrefill } from "../../lib/work-order-prefill.ts";
import { writeWorkshopDraft } from "../../lib/visit-draft.ts";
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

function SpendingPlan({ initial }: { initial: OwnershipAction["forecast"] }) {
  const calendar = useMaintenanceQuery();
  const readings = useOdometerQuery(true);
  const summary = useSummaryQuery(currentMonthIso());
  const forecast = summary.data?.forecast ?? initial;
  const sources = [calendar, readings, summary];
  const paused = sources.some(query => query.isPaused);
  const failed = sources.filter(query => query.isError);
  return <>
    {paused ? <p role="status" className="own-note">{t("OwnershipSheet.forecastOffline")}</p>
      : failed.length > 0 && <p role="alert" className="own-error">
        {t("OwnershipSheet.forecastFailed")}{" "}
        <button type="button" disabled={failed.some(query => query.isFetching)}
          onClick={() => failed.forEach(query => void query.refetch())}>{t("OwnershipSheet.retry")}</button>
      </p>}
    {calendar.data || forecast
      ? <Forecast initial={forecast} items={calendar.data?.items} readings={readings.data?.items ?? []} today={forecast?.asOf ?? todayIso()} />
      : !paused && calendar.isLoading && <p role="status">{t("OwnershipSheet.loadingMaintenancePlan")}</p>}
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
  const [dirty, setDirty] = useState(false);
  const [orderDraft, setOrderDraft] = useState<string>();
  const destination = useRef(onClose);
  const { requestClose, discardDialog } = useDiscardChanges({
    dirty: dirty || !!orderDraft, busy, onClose: () => {
      if (orderDraft) writeWorkshopDraft(orderDraft, undefined);
      destination.current();
    },
  });
  function leave(next: () => void) {
    destination.current = next;
    requestClose();
  }
  const [payment, setPayment] = useState<VisitPayment | undefined>(action.expense && { expense: action.expense });
  const [estimate, setEstimate] = useState<AgreedEstimate>();
  const [prefill, setPrefill] = useState<WorkOrderPrefill>();
  const [installation, setInstallation] = useState<WorkOrderLine>();
  const [review, setReview] = useState<string>();
  const access = useGarageAccess();
  const content = useRef<HTMLDivElement>(null);
  const canGoBack = section !== action.section && !payment;
  const back = () => leave(canGoBack ? () => select(action.section) : onClose);
  useSheetTelegramBack(back);

  useLayoutEffect(() => {
    const sheet = content.current?.closest(".sheet-body");
    if (sheet) sheet.scrollTop = 0;
    content.current?.closest<HTMLElement>('[role="dialog"]')?.focus({ preventScroll: true });
  }, [section, payment]);

  return (
    <Sheet open title={ownershipTitles[section]} onClose={() => leave(onClose)} dismissDisabled={busy}
      leftAction={canGoBack && (
        <button type="button" className="sheet-nav-btn left" disabled={busy} onClick={back}>{t("OwnershipSheet.back")}</button>
      )}
      rightAction={<button type="button" className="sheet-nav-btn right" disabled={busy} onClick={() => leave(onClose)}>{t("OwnershipSheet.close")}</button>}>
      <GarageAccessProvider value={car.archivedAt || !access.canWriteNonFuel ? { ...access, manageCar: false, readOnly: true } : access}>
        <div className="ownership" data-section={section} ref={content}>
          <Suspense fallback={<p role="status">{t("OwnershipSheet.loading")}</p>}>
            {section === "forecast" && <SpendingPlan initial={action.forecast} />}
            {section === "workshops" && <MyWorkshops onBusy={setBusy} onDirty={setDirty} />}
            {section === "retrofits" && <RetrofitProjects carName={car.name} onBusy={setBusy} onDirty={setDirty} />}
            {section === "parts" && <Parts zone={action.zone} focusPartId={action.focusPartId} car={car}
              onDirty={setDirty} onBusy={setBusy} onOpenServiceLog={onOpenServiceLog} onVisit={work => {
              setInstallation(work);
              select("visit");
            }} />}
            {section === "receipt" && <ServicePayment onBusy={setBusy} onDirty={setDirty} onReceipt={() => leave(onReceipt)} onClose={onClose}
              onPlanVisit={() => leave(() => select("planVisit"))}
              onEstimate={() => leave(() => { setDraft(previous => previous ?? ""); select("estimate"); })}
              onVisit={paid => { setPayment(paid); setEstimate(undefined); setPrefill(undefined); select("visit"); }} />}
            {section === "lastOrder" && <ServicePayment importOrder={car} onBusy={setBusy} onDirty={setDirty} onClose={onClose}
              onVisit={paid => { setPayment(paid); setPrefill(undefined); select("visit"); }} />}
            {section === "visit" && (payment
              ? <WorkOrderCommitSheet payment={payment} estimate={estimate} installation={installation} onDraftChange={setOrderDraft} onBusy={setBusy} onClose={onClose} />
              : <ServicePayment estimate={estimate} prefill={prefill} onBusy={setBusy} onDirty={setDirty} onVisit={setPayment} onClose={onClose} />)}
            {section === "planVisit" && <ServiceVisit estimate={estimate} onBusy={setBusy} onClose={onClose} />}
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
      {discardDialog}
    </Sheet>
  );
}
