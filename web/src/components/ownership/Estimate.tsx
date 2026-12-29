import { formatOdometerKm, ledgerLabel } from "../../lib/money.ts";
import { locale, t } from '../../lib/i18n.ts';
import { useModuleFeatures } from "../../lib/module-features.ts";
import { useEffect, useRef, useState, type ReactNode, type Ref } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import type { AgreedEstimate, BmwClubReport, EstimateAIItem, EstimateDraft, EstimateSource, Expense, SaveEstimateRequest } from "@shared/types";
import { ApiError, getErrorMessage } from "../../lib/api.ts";
import { useCarScope } from "../../lib/car-scope.ts";
import { formatDateRu, formatMonthRu } from "../../lib/date.ts";
import { generateIdempotencyKey } from "../../lib/draft.ts";
import { createEstimateReview } from "../../lib/estimate-review.ts";
import type { FriendInviteMoment } from "../../lib/friend-invite-prompt.ts";
import {
  aboveClubRange, checkEstimate, estimateFindings, estimatePrices, estimateTextLimit, formatEstimateReview,
  workshopChecklist, workshopFindings, type EstimateReview, type EstimateRow, type WorkshopFinding,
} from "../../lib/estimate.ts";
import { useGarageAccess } from "../../lib/garage-access.tsx";
import { formatWrappableKopecks as money, parseRublesToKopecks } from "../../lib/money.ts";
import { matchOperation, operations, operationTitle, suggestOperation } from "../../lib/operations.ts";
import { formatAdvisorMessage } from "../../lib/advisor-message.ts";
import { zoneNames } from "../../lib/service-map.ts";
import { estimateAIText, estimateAIWorks, prefillWorkOrderFromEstimate, type WorkOrderPrefill } from "../../lib/work-order-prefill.ts";
import { readWorkshopDraft, workshopDraftKey, writeWorkshopDraft } from "../../lib/visit-draft.ts";
import { uncertainOrderTotal } from "../../lib/work-order.ts";
import { useAssistantStatusQuery, useBmwClubQuery, useCarQuery, useExpenseQuery, useEstimatesQuery, useServiceBookQuery, useWarrantiesQuery } from "../../lib/queries.ts";
import { FriendInvitePrompt } from "../FriendInvitePrompt.tsx";
import { orderFileError } from "../ReceiptFilePicker.tsx";
import { ClubPriceRange } from "./ClubPriceRange.tsx";
import { EstimateAuditPanel } from "./EstimateAuditPanel.tsx";
import { EstimateTender } from "./EstimateTender.tsx";
import { useVisitTargets } from "./useVisitTargets.ts";

interface EstimateProps {
  today: string;
  initialText?: string;
  initialEstimateId?: number;
  fromAssistant?: boolean;
  onVisit: (estimate: AgreedEstimate, payment?: Expense, prefill?: WorkOrderPrefill) => void;
  onPlanVisit?: (estimate: AgreedEstimate) => void;
  onAsk?: (summary: string) => void;
  onEdit?: () => void;
}

type SaveAttempt = { body: SaveEstimateRequest; idempotencyKey: string };
type ChooseMaterials = (row: EstimateRow, included?: boolean) => void;
interface ReviewDraft {
  text: string;
  checked: boolean;
  target: string;
  selected?: AgreedEstimate;
  materials: Record<string, boolean | undefined>;
  discussed: string[];
  source?: EstimateSource;
  attempt?: SaveAttempt;
}

function priceKey(row: EstimateRow) {
  return [row.line, row.amountKopecks, row.name].join("/");
}

function estimateTarget(estimate?: AgreedEstimate) {
  if (estimate?.maintenanceItemId) return `maintenance:${estimate.maintenanceItemId}`;
  if (estimate?.issueId) return `issue:${estimate.issueId}`;
  return "";
}

export function Estimate(props: EstimateProps) {
  const scope = useCarScope();
  const kind = props.initialEstimateId ? `estimate:${props.initialEstimateId}` as const : props.fromAssistant ? "estimate:assistant" : "estimate";
  const storageKey = workshopDraftKey(scope, kind);
  return <EstimateEditor key={storageKey} storageKey={storageKey} {...props} />;
}

function EstimateEditor({ today, initialText = "", initialEstimateId, onVisit, onPlanVisit, onAsk, onEdit, storageKey }: EstimateProps & { storageKey: string }) {
  const { api, key, carId, currency } = useCarScope();
  const client = useQueryClient();
  const { readOnly, editor, manageCar, canChangeRecord } = useGarageAccess();
  const [local] = useState(() => !initialText && !readOnly ? readWorkshopDraft<ReviewDraft>(storageKey) : undefined);
  const assistant = useAssistantStatusQuery(manageCar && !readOnly);
  const estimates = useEstimatesQuery();
  const { calendar, open, parts, items, issues } = useVisitTargets();
  const [selected, setSelected] = useState(local?.selected);
  const [target, setTarget] = useState(local?.target ?? "");
  const restore = useRef(initialEstimateId);
  const attempt = useRef<SaveAttempt | null>(local?.attempt ?? null);
  const save = useMutation({
    networkMode: "always",
    gcTime: 0,
    mutationFn: ({ body, idempotencyKey }: SaveAttempt) => api.saveEstimate(body, idempotencyKey),
    onSuccess: () => { void client.invalidateQueries({ queryKey: key(["estimates"]) }); },
  });
  const book = useServiceBookQuery();
  const warranties = useWarrantiesQuery();
  const upload = useRef<AbortController | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const visionInput = useRef<HTMLInputElement>(null);
  const textInput = useRef<HTMLTextAreaElement>(null);
  const resultHeading = useRef<HTMLHeadingElement>(null);
  const inputSummary = useRef<HTMLDivElement>(null);
  const returningToInput = useRef(false);
  const [text, setText] = useState(local?.text ?? initialText);
  const [source, setSource] = useState<EstimateSource | undefined>(local ? local.source : initialText ? undefined : "entered");
  const [discussed, setDiscussed] = useState<string[]>(local?.discussed ?? []);
  const [tenderMode, setTenderMode] = useState(false);
  const [tenderSeed, setTenderSeed] = useState<string>();
  const [sourceFile, setSourceFile] = useState<File | null>(null);
  const [uploading, setUploading] = useState(false);
  const [parsing, setParsing] = useState(false);
  const [aiDraft, setAIDraft] = useState<EstimateDraft>();
  const aiItems = aiDraft?.aiItems;
  const reviewedText = aiItems ? estimateAIText(aiItems, aiDraft.aiTotalKopecks) : text;
  const [error, setError] = useState("");
  const [checked, setChecked] = useState(local?.checked ?? Boolean(initialText));
  const [showSummary, setShowSummary] = useState(false);
  const [inviteMoment, setInviteMoment] = useState<FriendInviteMoment | null>(() =>
    (initialText.trim() ? "estimate_review" : null));
  const [flow, setFlow] = useState(createEstimateReview);
  // Keep the choice when appending another job, never transfer it to a
  // modified line, a different estimate or the work order's sharing form.
  const [materials, setMaterials] = useState<Record<string, boolean | undefined>>(local?.materials ?? {});
  const busy = uploading || parsing || save.isPending;
  const records = estimates.data?.items ?? [];
  const saved = records.find(item => item.id === selected?.id) ?? selected;
  const unchanged = saved && reviewedText.trim() === saved.text.trim() && target === estimateTarget(saved);
  const visit = useExpenseQuery(unchanged && saved ? saved.expenseId : null);
  const missingTarget = !!target && !items.some(item => target === `maintenance:${item.id}`) &&
    !issues.some(issue => target === `issue:${issue.id}`);
  const pending = book.isPending || warranties.isPending || parts.isPending;
  const unavailable = [
    book.isError && t("Estimate.serviceHistory"), warranties.isError && t("Estimate.warranties"), parts.isError && t("Estimate.partNumbers"),
  ].filter(Boolean).join(", ");
  const unknownCurrency = Boolean(aiItems) && currency !== "RUB";
  const review = checked && !unknownCurrency ? checkEstimate(reviewedText, book.data?.works ?? [], warranties.data?.items ?? [], today, parts.data?.items, currency) : null;
  for (const row of review?.rows ?? []) row.withMaterials ??= materials[priceKey(row)];

  useEffect(() => () => upload.current?.abort(), []);
  function saveLocal(nextAttempt?: SaveAttempt) {
    if (readOnly) return;
    const draft: ReviewDraft = {
      text: unknownCurrency ? text : reviewedText, checked: checked && !unknownCurrency, target,
      materials, discussed, source, selected, attempt: nextAttempt,
    };
    writeWorkshopDraft(storageKey, draft.text.trim() ? draft : undefined);
  }
  useEffect(() => {
    saveLocal(attempt.current ?? undefined);
  }, [readOnly, storageKey, text, reviewedText, checked, unknownCurrency, target, selected, materials, discussed, source]);
  const hasText = Boolean(text.trim());
  const reportShown = !tenderMode && Boolean(review?.rows.length);
  const collapsed = showSummary && reportShown;
  useEffect(() => {
    if (collapsed) {
      resultHeading.current?.focus({ preventScroll: true });
      inputSummary.current?.scrollIntoView({ block: "start", behavior: "instant" });
    } else if (returningToInput.current) {
      returningToInput.current = false;
      textInput.current?.focus();
    }
  }, [collapsed]);
  useEffect(() => {
    if (!hasText) return;
    const started = flow.observe(carId, "estimate_started");
    if (started) api.recordRetentionEvent(started);
    if (!checked) return;
    const reviewed = flow.observe(carId, "estimate_reviewed");
    if (reviewed) api.recordRetentionEvent(reviewed);
    if (reportShown) {
      const shown = flow.observe(carId, "estimate_report_shown");
      if (shown) api.recordRetentionEvent(shown);
    }
  }, [api, carId, checked, flow, hasText, reportShown]);
  useEffect(() => {
    if (!restore.current || !estimates.data || busy || hasText || selected) return;
    const estimate = estimates.data.items.find(item => item.id === restore.current);
    if (!estimate && estimates.isFetching) return;
    restore.current = undefined;
    if (!estimate) {
      setError(t("EstimateReview.notFound"));
      return;
    }
    setText(estimate.text);
    setSource(estimate.source);
    setSelected(estimate);
    setTarget(estimateTarget(estimate));
    setChecked(true);
  }, [estimates.data, estimates.isFetching, busy, hasText, selected]);

  function edit(value: string, replace = false) {
    restore.current = undefined;
    if (checked || replace || (hasText && !value.trim())) setFlow(createEstimateReview());
    save.reset();
    setText(value);
    setAIDraft(undefined);
    if (replace || !value.trim()) setSourceFile(null);
    setSource("entered");
    setError("");
    setChecked(false);
    setShowSummary(false);
    setInviteMoment(null);
    onEdit?.();
  }

  function handoff(saved: AgreedEstimate, expense?: Expense) {
    const linked = items.find(item => item.id === saved.maintenanceItemId)?.title
      ?? issues.find(issue => issue.id === saved.issueId)?.title
      ?? "";
    const prefill = prefillWorkOrderFromEstimate(saved.text, today, {
      currency,
      title: linked,
      file: sourceFile ?? undefined,
    });
    if (aiItems && !expense) {
      prefill.date = aiDraft.aiDate && aiDraft.aiDate <= today ? aiDraft.aiDate : prefill.date;
      prefill.odometerKm = aiDraft.aiOdometerKm ?? prefill.odometerKm;
      if (currency === "RUB") {
        prefill.aiWorks = estimateAIWorks(aiItems);
        prefill.aiMetricId = aiDraft.aiMetricId;
      }
    }
    onVisit(saved, expense, prefill);
  }

  function openEstimate(estimate?: AgreedEstimate) {
    edit(estimate?.text ?? "", true);
    setMaterials({});
    setDiscussed([]);
    if (estimate) setSource(estimate.source);
    setChecked(!!estimate);
    setSelected(estimate);
    setTarget(estimateTarget(estimate));
    attempt.current = null;
  }

  function persist(visit: boolean) {
    if (busy || readOnly || missingTarget) return;
    if (unchanged && saved) {
      if (visit && saved.expenseId == null && canChangeRecord(saved.createdBy)) handoff(saved);
      return;
    }
    const [kind, id] = target.split(":");
    const body: SaveEstimateRequest = {
      text: reviewedText.trim(),
      source,
      aiMetricId: aiDraft?.aiMetricId,
      maintenanceItemId: kind === "maintenance" ? Number(id) : undefined,
      issueId: kind === "issue" ? Number(id) : undefined,
    };
    // Retrying the same draft after an interrupted request must reuse its key.
    const matchingBody = { ...body, aiMetricId: body.aiMetricId ?? attempt.current?.body.aiMetricId };
    if (attempt.current && !attempt.current.body.source) delete matchingBody.source;
    if (!attempt.current || JSON.stringify(attempt.current.body) !== JSON.stringify(matchingBody)) {
      attempt.current = { body, idempotencyKey: generateIdempotencyKey() };
    }
    saveLocal(attempt.current);
    save.mutate(attempt.current, { onSuccess: estimate => {
      const confirmed = flow.observe(carId, "estimate_save_confirmed");
      if (confirmed) api.recordRetentionEvent(confirmed);
      setSelected(estimate);
      if (visit && estimate.expenseId == null) handoff(estimate);
    } });
  }

  async function recognize(file: File, vision = false) {
    if (upload.current) return;
    const controller = new AbortController();
    upload.current = controller;
    setUploading(true);
    setError("");
    try {
      if (vision) {
        if (file.size > 8 * 1024 * 1024) {
          setError(t("Estimate.theMaximumPhotoSizeIs8MB"));
          return;
        }
        const draft = await api.recognizeEstimateVision(file, controller.signal);
        if (controller.signal.aborted) return;
        const lines = estimateAIText(draft.aiItems ?? [], draft.aiTotalKopecks);
        if (lines.length > estimateTextLimit) {
          setError(t("Estimate.theExtractedEstimateExceeds20000CharactersPhotograph"));
          return;
        }
        openEstimate();
        setSourceFile(file);
        setText(lines);
        setAIDraft(draft);
        setSource("ai");
        setChecked(true);
        setShowSummary(true);
        return;
      }
      const invalid = await orderFileError(file);
      if (controller.signal.aborted) return;
      if (invalid) { setError(invalid); return; }
      const draft = await api.recognizeEstimate(file, controller.signal);
      if (controller.signal.aborted) return;
      const next = [text.trim(), draft.text].filter(Boolean).join("\n");
      if (next.length > estimateTextLimit) {
        setError(t("Estimate.addingThisFileWouldExceed20000Characters"));
        return;
      }
      edit(next);
      setSourceFile(file);
      setSource("document");
    } catch (reason) {
      if (!controller.signal.aborted) {
        setError(reason instanceof ApiError && (vision || reason.code.startsWith("estimate_")) ? reason.message : getErrorMessage(reason));
      }
    } finally {
      upload.current = null;
      if (!controller.signal.aborted) setUploading(false);
    }
  }

  async function parseWithAI() {
    if (upload.current) return;
    const controller = new AbortController();
    upload.current = controller;
    setParsing(true);
    setError("");
    try {
      const draft = await api.parseEstimateWithAI(text.trim(), controller.signal);
      if (controller.signal.aborted) return;
      if (draft.aiItems && estimateAIText(draft.aiItems, draft.aiTotalKopecks).length > estimateTextLimit) {
        setError(t("Estimate.theExtractedEstimateExceeds20000CharactersSend"));
        return;
      }
      setAIDraft(draft);
      setSource("ai");
      setChecked(true);
      setShowSummary(true);
    } catch (reason) {
      if (!controller.signal.aborted) setError(getErrorMessage(reason));
    } finally {
      upload.current = null;
      if (!controller.signal.aborted) setParsing(false);
    }
  }

  const singleEstimate = (
    <div className="own-stack">
      {estimates.isError && <div className="own-row">
        <span role="alert" className="own-error">{t("Estimate.couldNotLoadEstimates")}</span>
        <button type="button" onClick={() => void estimates.refetch()}>{t("Estimate.retry")}</button>
      </div>}
      {records.length > 0 && <label>{t("Estimate.savedEstimates")}
        <select disabled={busy} value={selected?.id ?? ""} onChange={event =>
          openEstimate(records.find(item => item.id === Number(event.target.value)))}>
          <option value="">{t("Estimate.newEstimate")}</option>
          {records.map(item => {
            const title = calendar.data?.items.find(entry => entry.id === item.maintenanceItemId)?.title ??
              open.data?.items.find(issue => issue.id === item.issueId)?.title ?? item.text.split("\n", 1)[0]?.slice(0, 60);
            return <option key={item.id} value={item.id}>
              {formatDateRu(item.createdAt.slice(0, 10), 0)} · {t("Estimate.label")}{item.id} · {title}
              {item.expenseId != null && t("Estimate.visitRecorded")}
            </option>;
          })}
        </select>
      </label>}
      {error && <div role="alert" className="own-error">{error}</div>}
      <div className="own-stack" hidden={collapsed}>
        <div className="own-note">{t("Estimate.weLlCheckTotalsDuplicatesAndMatchesAgainst")}</div>
        {!readOnly && (
          <>
            <input ref={input} hidden type="file" disabled={busy} aria-label={t("Estimate.estimateFile")} accept="image/jpeg,image/png,image/webp,application/pdf"
              onChange={(event) => {
                const file = event.target.files?.[0];
                event.target.value = "";
                if (file) void recognize(file);
              }} />
            <button type="button" disabled={busy} onClick={() => input.current?.click()}>
              {uploading ? t("Estimate.extractingText") : text.trim() ? t("Estimate.addLinesFromFile") : t("Estimate.uploadAPhotoOrPDF")}
            </button>
            <div className="own-note">{t("Estimate.upTo10MBWeReadTheFirst")}</div>
            {manageCar && assistant.data?.visionAvailable && <details>
              <summary>{t("Estimate.readAnEstimatePhotoWithAI")}</summary>
              <p className="own-note">{t("Estimate.thePhotoWillBeSentToTheAI")}{assistant.data.provider}{t("Estimate.coverTheNameContactDetailsVINAndRegistration")}</p>
              <input ref={visionInput} hidden type="file" disabled={busy} aria-label={t("Estimate.readAnEstimatePhotoWithAI")}
                accept="image/jpeg,image/png,image/webp" onChange={event => {
                  const file = event.target.files?.[0];
                  event.target.value = "";
                  if (file) void recognize(file, true);
                }} />
              <button type="button" disabled={busy} onClick={() => visionInput.current?.click()}>
                {t("Estimate.chooseAndSendPhoto")}
              </button>
            </details>}
          </>
        )}
        <label>{t("Estimate.estimateLines")}
          <textarea ref={textInput} rows={5} value={text} readOnly={busy} spellCheck={false}
            placeholder={t("Estimate.pasteEstimateLinesOrEnterThemManually")}
            onChange={event => edit(event.target.value)} />
        </label>
        <span className="own-note">{ledgerLabel(t("Estimate.enterOneItemPerLineWithThePrice"))}</span>
        {!editor && <details>
          <summary>{t("Estimate.jobsComparedByBMWClub")}</summary>
          <p className="own-note">{t("Estimate.useANameFromTheListBeforeThe")}</p>
          <ul className="own-note">{operations.map(item => <li key={item.code}>{item.title}</li>)}</ul>
          <p className="own-note">{t("Estimate.comparisonsAreAvailableToClubMembersReviewingAn")}</p>
        </details>}
        <div className="own-actions">
          <button type="button" className={review ? undefined : "own-primary"} disabled={busy || !text.trim()} onClick={() => {
            setChecked(true);
            setShowSummary(true);
            setInviteMoment("estimate_review");
          }}>{t("Estimate.reviewEstimate")}</button>
          {manageCar && !readOnly && assistant.data?.available && <button type="button"
            disabled={busy || !text.trim() || !!aiItems} onClick={() => void parseWithAI()}>
            {parsing ? t("Estimate.readingEstimate") : t("Estimate.readWithAI")}
          </button>}
          {text && <button type="button" disabled={busy} onClick={() => openEstimate()}>{t("Estimate.clear")}</button>}
        </div>
        {manageCar && !readOnly && assistant.data?.available && !aiItems && text.trim() &&
          <p className="own-note">{t("Estimate.weLlMaskDetectedVINsRegistrationNumbersAnd")}</p>}
      </div>
      {collapsed && review && <div ref={inputSummary} className="own-row estimate-summary">
        <span className="own-note">{t("EstimateReview.inputSummary", {
          count: review.rows.length, amount: money(review.quotedKopecks ?? review.totalKopecks),
        })}</span>
        <button type="button" disabled={busy} onClick={() => {
          returningToInput.current = true;
          setShowSummary(false);
        }}>{t("EstimateReview.editInput")}</button>
      </div>}
      {unknownCurrency && <p role="alert">{t("Estimate.checkTheDocumentCurrencyAndEnterTheAmounts")}</p>}
      {review && (
        <>
          <EstimateResults key={flow.draftId} review={review} headingRef={resultHeading} aiItems={aiItems} today={today} onAsk={pending || unavailable || busy ? undefined : onAsk}
            source={source} discussed={discussed} onDiscussed={setDiscussed} historyPending={pending}
            incomplete={Boolean(unavailable)} details={<>
              {pending && <p role="status">{t("Estimate.loadingCarHistory")}</p>}
              {unavailable && <div className="own-stack">
                <span className="own-error" role="alert">{t("Estimate.reviewIncompleteUnavailable")} {unavailable}.</span>
                <button type="button" onClick={() => {
                  if (book.isError) void book.refetch();
                  if (warranties.isError) void warranties.refetch();
                  if (parts.isError) void parts.refetch();
                }}>{t("Estimate.retryLoading")}</button>
              </div>}
              {aiItems && (aiDraft.aiDate || aiDraft.aiOdometerKm != null) && <p className="own-note">{[
                aiDraft.aiDate && formatDateRu(aiDraft.aiDate, 0),
                aiDraft.aiOdometerKm != null && formatOdometerKm(aiDraft.aiOdometerKm),
              ].filter(Boolean).join(" · ")}</p>}
              {aiDraft?.aiWarnings?.map((warning, index) =>
                <p key={index} className="own-note" role="status">{warning}</p>)}
            </>}
            onMaterials={(row, included) => setMaterials(prev => ({ ...prev, [priceKey(row)]: included }))}>
            {unchanged && saved?.expenseId && (visit.isError
              ? <p role="alert">{t("Estimate.couldNotOpenTheVisit")} <button type="button" onClick={() => void visit.refetch()}>{t("Estimate.retry")}</button></p>
              : <button type="button" disabled={!visit.data} onClick={() => visit.data && handoff(saved, visit.data)}>{t("Estimate.seeComparisonAndWork")}</button>)}
            {!readOnly && <>
              <label>{t("Estimate.maintenanceTaskOrIssue")}
                <select value={target} disabled={busy} onChange={event => { save.reset(); setTarget(event.target.value); }}>
                  <option value="">{t("Estimate.noLink")}</option>
                  {missingTarget && <option value={target} disabled>
                    {calendar.isPending || open.isPending ? t("Estimate.loadingLinkedRecord") : t("Estimate.linkedRecordUnavailable")}
                  </option>}
                  {items.length > 0 && <optgroup label={t("Estimate.maintenanceTasks")}>
                    {items.map(item => <option key={item.id} value={`maintenance:${item.id}`}>{item.title}</option>)}
                  </optgroup>}
                  {issues.length > 0 && <optgroup label={t("Estimate.openIssues")}>
                    {issues.map(issue => <option key={issue.id} value={`issue:${issue.id}`}>{issue.title}</option>)}
                  </optgroup>}
                </select>
              </label>
              {(calendar.isError || open.isError) && <div className="own-row">
                <span role="alert" className="own-error">{t("Estimate.someTasksAndIssuesCouldNotBeLoaded")}</span>
                <button type="button" onClick={() => {
                  if (calendar.isError) void calendar.refetch();
                  if (open.isError) void open.refetch();
                }}>{t("Estimate.retry")}</button>
              </div>}
              {save.isError && <span className="own-error" role="alert">{getErrorMessage(save.error)}</span>}
              {unchanged && saved && <span role="status" className="own-note">
                {saved.expenseId != null ? t("Estimate.aVisitHasAlreadyBeenRecordedForThis") : t("Estimate.estimateSavedNoExpenseWasCreated")}
              </span>}
              {unchanged && saved && saved.expenseId == null && canChangeRecord(saved.createdBy) && onPlanVisit &&
                <button type="button" disabled={busy} onClick={() => onPlanVisit(saved)}>{t("ServiceVisit.open")}</button>}
              {!unchanged && <button type="button" className="own-primary" disabled={busy || missingTarget}
                onClick={() => persist(false)}>
                {save.isPending ? t("Estimate.saving") : saved ? t("Estimate.saveAsANewEstimate") : t("Estimate.saveEstimate")}
              </button>}
              {(!unchanged || (saved?.expenseId == null && canChangeRecord(saved?.createdBy))) && <>
                <button type="button" className={unchanged ? "own-primary" : undefined}
                  disabled={busy || missingTarget} onClick={() => persist(true)}>{t("Estimate.recordVisit")}</button>
                {!unchanged && <span className="own-note">{t("Estimate.weLlSaveTheEstimateWithoutAnExpense")}</span>}
              </>}
            </>}
          </EstimateResults>
        </>
      )}
      {!readOnly && !editor && assistant.data?.estimateAuditAvailable && text.trim() && (
        <EstimateAuditPanel key={JSON.stringify([carId, text])} text={text.trim()} provider={assistant.data.provider} />
      )}
      {review && <FriendInvitePrompt moment={inviteMoment} />}
    </div>
  );
  return (
    <div className="own-stack">
      <div className="own-actions" role="group" aria-label={t("Estimate.estimateReviewMode")}>
        <button type="button" aria-pressed={!tenderMode} className={!tenderMode ? "own-primary" : undefined}
          onClick={() => setTenderMode(false)}>{t("Estimate.singleEstimate")}</button>
        <button type="button" disabled={busy} aria-pressed={tenderMode} className={tenderMode ? "own-primary" : undefined}
          onClick={() => {
            setTenderSeed(seed => seed ?? text);
            setTenderMode(true);
          }}>{t("Estimate.compare23Estimates")}</button>
      </div>
      {tenderSeed != null && <div hidden={!tenderMode}>
        <EstimateTender initialText={tenderSeed}
          context={[book.data?.works ?? [], warranties.data?.items ?? [], today, parts.data?.items]} />
      </div>}
      {!tenderMode && singleEstimate}
    </div>
  );
}

function copyPlainText(value: string) {
  const previous = document.activeElement;
  const field = document.createElement("textarea");
  field.value = value;
  field.setAttribute("readonly", "");
  field.style.cssText = "position:fixed;inset-block-start:0;opacity:0";
  document.body.append(field);
  field.select();
  try {
    return document.execCommand("copy");
  } finally {
    field.remove();
    if (previous instanceof HTMLElement) previous.focus({ preventScroll: true });
  }
}

function CopyForAdvisor({ review, today }: { review: EstimateReview; today: string }) {
  const car = useCarQuery();
  const [notice, setNotice] = useState("");
  const [manual, setManual] = useState("");
  const message = formatAdvisorMessage({
    car: { name: car.data?.name ?? "", spec: car.data?.spec, odometerKm: car.data?.odometerKm },
    review,
    today,
  });
  async function copy() {
    if (!message) return;
    const copied = async () => {
      try {
        await navigator.clipboard.writeText(message);
        return true;
      } catch {
        return copyPlainText(message);
      }
    };
    if (await copied()) {
      setManual("");
      setNotice(current => current === t("Estimate.copiedForMechanic") ? t("Estimate.copiedForMechanic2") : t("Estimate.copiedForMechanic"));
      return;
    }
    setManual(message);
    setNotice(current => current === t("Estimate.selectTheTextAndCopyItManually")
      ? t("Estimate.selectTheTextAndCopyItManually2")
      : t("Estimate.selectTheTextAndCopyItManually"));
  }
  if (!message) return null;
  return <div className="own-stack">
    <button type="button" disabled={car.isPending && !car.data} onClick={() => void copy()}>{t("Estimate.copyForMechanic")}</button>
    {notice && <span className="own-note" role="status">{notice}</span>}
    {manual && <textarea readOnly rows={8} value={manual} aria-label={t("Estimate.textForMechanic")} />}
  </div>;
}

function WorkshopQuestions({ findings, discussed, onDiscussed }: {
  findings: WorkshopFinding[]; discussed: string[]; onDiscussed: (values: string[]) => void;
}) {
  const [notice, setNotice] = useState("");
  const checklist = workshopChecklist(findings);
  const questions = checklist.map(item => item.question);
  const done = questions.filter(question => discussed.includes(question)).length;
  const rows = checklist.map(({ question, evidence }) => (
    <label key={question}>
      <input type="checkbox" checked={discussed.includes(question)} onChange={event =>
        onDiscussed(event.target.checked ? [...discussed, question] : discussed.filter(value => value !== question))} />
      <span>{question}{evidence && <><br /><span className="own-note">{evidence}</span></>}</span>
    </label>
  ));
  async function copy() {
    try {
      await navigator.clipboard.writeText(questions.join("\n"));
      setNotice(t("Estimate.questionsCopied"));
    } catch {
      setNotice(t("Estimate.selectTheQuestionsAndCopyThemManually"));
    }
  }
  return <section className="own-card own-stack" aria-label={t("Estimate.questionsForYourMechanic")}>
    <h3>{t("Estimate.questionsForYourMechanic")}</h3>
    <span className="own-note" role="status">{t("EstimateReview.progress", { done, total: rows.length })}</span>
    {rows.slice(0, 4)}
    {rows.length > 4 && <details>
      <summary>{t("EstimateReview.more", { count: rows.length - 4 })}</summary>
      <div className="own-stack">{rows.slice(4)}</div>
    </details>}
    <button type="button" onClick={() => void copy()}>{t("Estimate.copyQuestions")}</button>
    {notice && <span className="own-note" role="status">{notice}</span>}
  </section>;
}

function QuotePrices({ row, report, onMaterials }: {
  row: EstimateRow;
  report: BmwClubReport;
  onMaterials: ChooseMaterials;
}) {
  const [laborInput, setLabor] = useState("");
  const operation = matchOperation(row.name);
  if (!operation) return null;
  const prices = estimatePrices(report, row.name, row.withMaterials);
  const known = row.withMaterials != null;
  const parsed = parseRublesToKopecks(laborInput);
  const labor = parsed && parsed < row.amountKopecks ? parsed : undefined;
  return <section className="own-stack" aria-label={t("Estimate.bmwClubPricesForLineLine", { line: row.line })}>
    <div>
      <strong>BMW Club · {operationTitle(operation.code)}</strong>
      <p className="own-note">{report.variant.split("/").join(" · ")} · {formatMonthRu(report.from.slice(0, 7))} — {formatMonthRu(report.to.slice(0, 7))}</p>
    </div>
    {operation.withMaterials == null && <label>{t("Estimate.whatSIncludedInTheEstimatePrice")}
      <select value={known ? String(row.withMaterials) : ""} onChange={event => {
        const value = event.target.value;
        setLabor("");
        onMaterials(row, value === "" ? undefined : value === "true");
      }}>
        <option value="">{t("Estimate.unspecified")}</option>
        <option value="false">{t("Estimate.labourOnly")}</option>
        <option value="true">{t("Estimate.withMaterials")}</option>
      </select>
    </label>}
    {!prices.length ? <p className="own-note">
      {t("Estimate.thereIsInsufficientDataThisJobAndPrice")}
    </p> : <>
      {!known && <p className="own-note">{t("Estimate.chooseWhatSIncludedInThisLineS")}</p>}
      {prices.map(price => <div key={String(price.withMaterials)}>
        <p className="own-note">{price.city || t("Estimate.acrossAllCities")} · <span className="club-owners">{t("Estimate.ownersOwners", { owners: price.owners })}</span></p>
        <ClubPriceRange label={price.withMaterials ? t("Estimate.totalWithMaterials") : t("Estimate.labourOnly")}
          range={price.total} quote={known ? row.amountKopecks : undefined} />
        {price.withMaterials && <details>
          <summary>{t("Estimate.labourAndMaterialsSeparately")}</summary>
          <div className="own-stack">
            {known && <label>{ledgerLabel(t("Estimate.labourPortionIfKnown"))}
              <input inputMode="decimal" value={laborInput} onChange={e => setLabor(e.target.value)} />
              {laborInput.trim() && labor == null && <span className="own-error">{t("Estimate.enterALabourCostAboveZeroAndBelow")}</span>}
            </label>}
            <ClubPriceRange label={t("Estimate.labour")} range={price.labor} quote={labor} />
            <ClubPriceRange label={t("Estimate.materials")} range={price.materials} quote={labor == null ? undefined : row.amountKopecks - labor} />
            <p className="own-note">{t("Estimate.averagesAreCalculatedSeparatelySoTheFiguresMay")}</p>
          </div>
        </details>}
      </div>)}
      <p className="own-note">{t("Estimate.theTypicalRangeCoversTheMiddleHalfOf")}
        {aboveClubRange(report, row) && (known
          ? t("Estimate.theAmountIsAboveTheRangeConfirmWhat")
          : t("Estimate.theAmountIsAboveTheRangeEvenWith"))}
      </p>
    </>}
  </section>;
}

const findingPriority: Record<WorkshopFinding["kind"], number> = {
  total: 0, duplicate: 1, calculation: 2, warranty: 3, recent: 4, scope: 5, price: 6,
};

function EstimateResults({ review, headingRef, aiItems, today, onAsk, onMaterials, source, discussed, onDiscussed, historyPending, incomplete, details, children }: {
  review: EstimateReview;
  headingRef: Ref<HTMLHeadingElement>;
  aiItems?: EstimateAIItem[];
  today: string;
  onAsk?: EstimateProps["onAsk"];
  onMaterials: ChooseMaterials;
  source?: EstimateSource;
  discussed: string[];
  onDiscussed: (values: string[]) => void;
  historyPending: boolean;
  incomplete: boolean;
  details: ReactNode;
  children: ReactNode;
}) {
  const byLine = new Map(review.rows.map(row => [row.line, row]));
  const diff = review.quotedKopecks == null ? null : review.quotedKopecks - review.totalKopecks;
  const { editor } = useGarageAccess();
  const { currency } = useCarScope();
  const compare = useModuleFeatures().bmwClub && currency === "RUB" && !editor && review.rows.some(row => suggestOperation(row.name));
  const club = useBmwClubQuery(compare);
  const report = compare && club.isSuccess && club.data.variant ? club.data : undefined;
  const findings = workshopFindings(review, report)
    .sort((a, b) => findingPriority[a.kind] - findingPriority[b.kind] || (a.line ?? 0) - (b.line ?? 0));
  // An unfinished check must not read as a clean result.
  const emptyVerdict = historyPending ? t("Estimate.loadingCarHistory")
    : incomplete || review.skipped.length > 0 || review.warning ? t("EstimateReview.incomplete")
      : t("EstimateReview.noFindings");
  return (
    <>
      <div className="own-card own-stack">
        {review.rows.length > 0 && <>
          <h3 ref={headingRef} tabIndex={-1}>{findings.length
            ? t("EstimateReview.findingCount", { count: findings.length }) : emptyVerdict}</h3>
          <div className="own-row"><span>{t("EstimateReview.lineTotal")}</span><strong>{money(review.totalKopecks)}</strong></div>
        </>}
        {review.quotedKopecks != null && <div className="own-row"><span>{t("Estimate.inEstimate")}</span><strong>{money(review.quotedKopecks)}</strong></div>}
        {diff != null && review.rows.length > 0 && (diff === 0 ? <span>{uncertainOrderTotal(review)
          ? t("OrderComparison.recognizedTotalsMatch") : t("Estimate.theAmountsMatch")}</span> :
          <strong className="own-error">{t("Estimate.theEstimateAmountIs")} {diff > 0 ? t("Estimate.higher") : t("Estimate.lower")} {t("Estimate.by")} {money(Math.abs(diff))}.</strong>)}
        {!review.rows.length && review.warning && <p className="own-error" role="status">{review.warning}</p>}
      </div>
      {findings.length > 0 && <section className="own-card own-stack" aria-label={t("EstimateReview.findings")}>
        <ul className="estimate-findings">
          {findings.map(({ kind, line, evidence, question }) => {
            const duplicateOf = kind === "duplicate" && line != null ? byLine.get(line)?.duplicateOf : undefined;
            return <li key={question}>
              {line != null && <strong>{duplicateOf
                ? t("EstimateReview.findingLines", { first: duplicateOf, second: line })
                : t("EstimateReview.findingLine", { line })}{" · "}</strong>}
              {evidence}
            </li>;
          })}
        </ul>
      </section>}
      {review.rows.length > 0 && review.warning && <p className="own-error">{review.warning}</p>}
      {review.skipped.length > 0 && <p className="own-error">{t("Estimate.excludedLines")} {review.skipped.slice(0, 10).join(", ")}{review.skipped.length > 10 ? "…" : ""}{t("Estimate.checkThatAllItemsAreIncluded")}</p>}
      {review.rows.length > 0 && <WorkshopQuestions findings={findings} discussed={discussed} onDiscussed={onDiscussed} />}
      <div className="own-stack">
        {details}
        <p className="own-note">{source === "ai" ? t("EstimateReview.aiSource") :
          source === "document" ? t("EstimateReview.documentSource") :
            source === "entered" ? t("EstimateReview.enteredSource") : t("EstimateReview.unknownSource")}</p>
        {compare && club.isError && <p className="own-note">{t("Estimate.bmwClubPricesAreUnavailable")}{" "}
          <button type="button" onClick={() => void club.refetch()}>{t("Estimate.retryComparison")}</button></p>}
        {compare && club.isSuccess && !club.data.variant &&
          <p className="own-note">{t("Estimate.joinBMWClubInTheGarageToCompare")}</p>}
      </div>
      {aiItems?.map((item, index) => {
        const row = byLine.get(index + 1);
        return (
          <div className="own-card own-stack" key={index}>
            <div className="own-row"><strong>{item.name}</strong><span>{money(item.amountKopecks)}</span></div>
            <div className="own-note">{[
              item.kind === "work" ? t("Estimate.labour") : t("Estimate.part"),
              item.sku && t("Estimate.partNoSku", { sku: item.sku }),
              item.quantity != null && t("Estimate.qtyValue", { value: item.quantity.toLocaleString(locale) }),
              item.zone && zoneNames[item.zone],
              item.operationCode && operationTitle(item.operationCode),
            ].filter(Boolean).join(" · ")}</div>
            {row && estimateFindings(row).map(note => <div key={note} className="own-note">{note}</div>)}
            {report && row && <QuotePrices key={priceKey(row)} row={row} report={report} onMaterials={onMaterials} />}
          </div>
        );
      })}
      {!aiItems && review.rows.map(row => (
        <div className="own-card own-stack" key={row.line}>
          <div className="own-row">
            <strong>{row.line}. {row.name}</strong>
            <span>{money(row.amountKopecks)}</span>
          </div>
          {estimateFindings(row).map(note => <div key={note}
            className={row.markupFlags?.some(flag => flag.message === note && flag.severity === "warn") ? "own-error" : "own-note"}>
            {note}
          </div>)}
          {report && <QuotePrices key={priceKey(row)} row={row} report={report} onMaterials={onMaterials} />}
        </div>
      ))}
      {review.rows.length > 0 && <p className="own-note">{t("Estimate.weCompareJobNamesAndPartNumbersDifferent")}</p>}
      {(review.rows.length > 0 || review.quotedKopecks != null || aiItems?.length) ? <div className="own-card own-stack">
        {review.rows.length > 0 && onAsk && <button type="button" onClick={() => onAsk(formatEstimateReview(review))}>{t("Estimate.discussWithAssistant")}</button>}
        {review.rows.length > 0 && <CopyForAdvisor review={review} today={today} />}
        {children}
      </div> : null}
    </>
  );
}
