import { useModuleFeatures } from "../../lib/module-features.ts";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import type { AgreedEstimate, BmwClubReport, EstimateAIItem, EstimateDraft, Expense, SaveEstimateRequest } from "@shared/types";
import { ApiError, getErrorMessage } from "../../lib/api.ts";
import { useCarScope } from "../../lib/car-scope.ts";
import { formatDateRu, formatMonthRu } from "../../lib/date.ts";
import { generateIdempotencyKey } from "../../lib/draft.ts";
import { estimateReviewDraftId } from "../../lib/estimate-review.ts";
import type { FriendInviteMoment } from "../../lib/friend-invite-prompt.ts";
import {
  aboveClubRange, checkEstimate, estimateFindings, estimatePrices, estimateTextLimit, formatEstimateReview,
  mechanicQuestions, type EstimateReview, type EstimateRow,
} from "../../lib/estimate.ts";
import { useGarageAccess } from "../../lib/garage-access.tsx";
import { formatWrappableKopecks as money, parseRublesToKopecks } from "../../lib/money.ts";
import { matchOperation, operations, operationTitle, suggestOperation } from "../../lib/operations.ts";
import { formatAdvisorMessage } from "../../lib/advisor-message.ts";
import { zoneNames } from "../../lib/service-map.ts";
import { estimateAIText, estimateAIWorks, prefillWorkOrderFromEstimate, type WorkOrderPrefill } from "../../lib/work-order-prefill.ts";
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
  onVisit: (estimate: AgreedEstimate, payment?: Expense, prefill?: WorkOrderPrefill) => void;
  onAsk?: (summary: string) => void;
  onEdit?: () => void;
}

type SaveAttempt = { body: SaveEstimateRequest; idempotencyKey: string };
type ChooseMaterials = (row: EstimateRow, included?: boolean) => void;

function priceKey(row: EstimateRow) {
  return [row.line, row.amountKopecks, row.name].join("/");
}

function estimateTarget(estimate?: AgreedEstimate) {
  if (estimate?.maintenanceItemId) return `maintenance:${estimate.maintenanceItemId}`;
  if (estimate?.issueId) return `issue:${estimate.issueId}`;
  return "";
}

export function Estimate({ today, initialText = "", onVisit, onAsk, onEdit }: EstimateProps) {
  const { api, key, carId } = useCarScope();
  const client = useQueryClient();
  const { readOnly, editor, manageCar, canChangeRecord } = useGarageAccess();
  const assistant = useAssistantStatusQuery(manageCar && !readOnly);
  const auditStatus = assistant;
  const estimates = useEstimatesQuery();
  const { calendar, open, parts, items, issues } = useVisitTargets();
  const [selected, setSelected] = useState<AgreedEstimate>();
  const [target, setTarget] = useState("");
  const attempt = useRef<SaveAttempt | null>(null);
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
  const [text, setText] = useState(initialText);
  const [tenderMode, setTenderMode] = useState(false);
  const [tenderSeed, setTenderSeed] = useState<string>();
  const [sourceFile, setSourceFile] = useState<File | null>(null);
  const [uploading, setUploading] = useState(false);
  const [parsing, setParsing] = useState(false);
  const [aiDraft, setAIDraft] = useState<EstimateDraft>();
  const aiItems = aiDraft?.aiItems;
  const reviewedText = aiItems ? estimateAIText(aiItems, aiDraft.aiTotalKopecks) : text;
  const [error, setError] = useState("");
  const [checked, setChecked] = useState(Boolean(initialText));
  const [inviteMoment, setInviteMoment] = useState<FriendInviteMoment | null>(() =>
    (initialText.trim() ? "estimate_review" : null));
  const [reviewGeneration, setReviewGeneration] = useState(() => (initialText.trim() ? 1 : 0));
  // Keep the choice when appending another job, never transfer it to a
  // modified line, a different estimate or the work order's sharing form.
  const [materials, setMaterials] = useState<Record<string, boolean | undefined>>({});
  const busy = uploading || parsing || save.isPending;
  const records = estimates.data?.items ?? [];
  const saved = records.find(item => item.id === selected?.id) ?? selected;
  const unchanged = saved && reviewedText.trim() === saved.text.trim() && target === estimateTarget(saved);
  const visit = useExpenseQuery(unchanged && saved ? saved.expenseId : null);
  const missingTarget = !!target && !items.some(item => target === `maintenance:${item.id}`) &&
    !issues.some(issue => target === `issue:${issue.id}`);
  const pending = book.isPending || warranties.isPending || parts.isPending;
  const unavailable = [
    book.isError && "история работ", warranties.isError && "гарантии", parts.isError && "артикулы",
  ].filter(Boolean).join(", ");
  const review = checked ? checkEstimate(reviewedText, book.data?.works ?? [], warranties.data?.items ?? [], today, parts.data?.items) : null;
  for (const row of review?.rows ?? []) row.withMaterials ??= materials[priceKey(row)];

  useEffect(() => () => upload.current?.abort(), []);
  useEffect(() => {
    if (!checked) return;
    // Read-scoped telemetry: a read-only viewer can record the check without editing the car.
    const draftId = estimateReviewDraftId(carId, reviewGeneration, text);
    if (draftId) api.recordRetentionEvent({ event: "estimate_reviewed", draftId });
  }, [api, carId, checked, reviewGeneration, text]);
  function edit(value: string) {
    save.reset();
    setText(value);
    setAIDraft(undefined);
    setSourceFile(null);
    setError("");
    setChecked(false);
    setInviteMoment(null);
    onEdit?.();
  }

  function handoff(saved: AgreedEstimate, expense?: Expense) {
    const linked = items.find(item => item.id === saved.maintenanceItemId)?.title
      ?? issues.find(issue => issue.id === saved.issueId)?.title
      ?? "";
    const prefill = prefillWorkOrderFromEstimate(saved.text, today, {
      title: linked,
      file: sourceFile ?? undefined,
    });
    if (aiItems && !expense) {
      prefill.date = aiDraft.aiDate && aiDraft.aiDate <= today ? aiDraft.aiDate : prefill.date;
      prefill.odometerKm = aiDraft.aiOdometerKm ?? prefill.odometerKm;
      prefill.aiWorks = estimateAIWorks(aiItems);
      prefill.aiMetricId = aiDraft.aiMetricId;
    }
    onVisit(saved, expense, prefill);
  }

  function openEstimate(estimate?: AgreedEstimate) {
    edit(estimate?.text ?? "");
    setMaterials({});
    if (estimate) setReviewGeneration((generation) => generation + 1);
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
      aiMetricId: aiDraft?.aiMetricId,
      maintenanceItemId: kind === "maintenance" ? Number(id) : undefined,
      issueId: kind === "issue" ? Number(id) : undefined,
    };
    // Retrying the same draft after an interrupted request must reuse its key.
    if (!attempt.current || JSON.stringify(attempt.current.body) !== JSON.stringify(body)) {
      attempt.current = { body, idempotencyKey: generateIdempotencyKey() };
    }
    save.mutate(attempt.current, { onSuccess: estimate => {
      setSelected(estimate);
      if (!aiItems) setText(estimate.text);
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
          setError("Максимальный размер фотографии — 8 МБ.");
          return;
        }
        const draft = await api.recognizeEstimateVision(file, controller.signal);
        if (controller.signal.aborted) return;
        const lines = estimateAIText(draft.aiItems ?? [], draft.aiTotalKopecks);
        if (lines.length > estimateTextLimit) {
          setError("Разобранная смета длиннее 20 000 символов. Сфотографируйте часть строк.");
          return;
        }
        openEstimate();
        setSourceFile(file);
        setText(lines);
        setAIDraft(draft);
        setReviewGeneration(generation => generation + 1);
        setChecked(true);
        return;
      }
      const invalid = await orderFileError(file);
      if (controller.signal.aborted) return;
      if (invalid) { setError(invalid); return; }
      const draft = await api.recognizeEstimate(file, controller.signal);
      if (controller.signal.aborted) return;
      const next = [text.trim(), draft.text].filter(Boolean).join("\n");
      if (next.length > estimateTextLimit) {
        setError("Вместе с файлом получится больше 20 000 символов. Проверьте его отдельно.");
        return;
      }
      edit(next);
      setSourceFile(file);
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
        setError("Разобранная смета длиннее 20 000 символов. Отправьте часть строк.");
        return;
      }
      setAIDraft(draft);
      if (!checked) setReviewGeneration(generation => generation + 1);
      setChecked(true);
    } catch (reason) {
      if (!controller.signal.aborted) setError(getErrorMessage(reason));
    } finally {
      upload.current = null;
      if (!controller.signal.aborted) setParsing(false);
    }
  }

  const singleEstimate = (
    <div className="own-stack">
      <div className="own-note">Проверим суммы, повторы и совпадения с историей машины. В расходах ничего не изменится.</div>
      {estimates.isError && <div className="own-row">
        <span role="alert" className="own-error">Не удалось загрузить сметы.</span>
        <button type="button" onClick={() => void estimates.refetch()}>Повторить</button>
      </div>}
      {records.length > 0 && <label>Сохранённые сметы
        <select disabled={busy} value={selected?.id ?? ""} onChange={event =>
          openEstimate(records.find(item => item.id === Number(event.target.value)))}>
          <option value="">Новая смета</option>
          {records.map(item => {
            const title = calendar.data?.items.find(entry => entry.id === item.maintenanceItemId)?.title ??
              open.data?.items.find(issue => issue.id === item.issueId)?.title ?? item.text.split("\n", 1)[0]?.slice(0, 60);
            return <option key={item.id} value={item.id}>
              {formatDateRu(item.createdAt.slice(0, 10), 0)} · №{item.id} · {title}
              {item.expenseId != null && " · визит проведён"}
            </option>;
          })}
        </select>
      </label>}
      {!readOnly && (
        <>
          <input ref={input} hidden type="file" disabled={busy} aria-label="Файл сметы" accept="image/jpeg,image/png,image/webp,application/pdf"
            onChange={(event) => {
              const file = event.target.files?.[0];
              event.target.value = "";
              if (file) void recognize(file);
            }} />
          <button type="button" disabled={busy} onClick={() => input.current?.click()}>
            {uploading ? "Распознаём…" : text.trim() ? "Добавить строки из файла" : "Загрузить фото или PDF"}
          </button>
          <div className="own-note">До 10 МБ. Для сканов PDF читаем первые три страницы. Сверьте распознанный текст с оригиналом.</div>
          {manageCar && assistant.data?.visionAvailable && <details>
            <summary>Фото сметы через ИИ</summary>
            <p className="own-note">Фото отправится провайдеру ИИ ({assistant.data.provider}). Закройте на снимке имя, контакты, VIN и госномер. JPEG, PNG или WebP до 8 МБ. Результат откроется как новая смета.</p>
            <input ref={visionInput} hidden type="file" disabled={busy} aria-label="Фото сметы через ИИ"
              accept="image/jpeg,image/png,image/webp" onChange={event => {
                const file = event.target.files?.[0];
                event.target.value = "";
                if (file) void recognize(file, true);
              }} />
            <button type="button" disabled={busy} onClick={() => visionInput.current?.click()}>
              Выбрать и отправить фото
            </button>
          </details>}
        </>
      )}
      {error && <div role="alert" className="own-error">{error}</div>}
      <label>Строки сметы
        <textarea rows={5} value={text} readOnly={busy} spellCheck={false}
          placeholder="Вставьте строки сметы или введите их вручную"
          onChange={event => edit(event.target.value)} />
      </label>
      <span className="own-note">По одной позиции на строку. В конце укажите цену в рублях. Можно добавить «Итого» для сверки.</span>
      {!editor && <details>
        <summary>Какие работы сравнивает BMW Club</summary>
        <p className="own-note">Используйте название из списка. Перед ценой можно добавить «с материалами» или «без материалов». Для дисков укажите ось, пару и «без колодок».</p>
        <ul className="own-note">{operations.map(item => <li key={item.code}>{item.title}</li>)}</ul>
        <p className="own-note">Сравнение доступно участникам клуба. Проверка сметы не передаёт цены в статистику.</p>
      </details>}
      <div className="own-actions">
        <button type="button" className={review ? undefined : "own-primary"} disabled={busy || !text.trim()} onClick={() => {
          if (!checked) setReviewGeneration((generation) => generation + 1);
          setChecked(true);
          setInviteMoment("estimate_review");
        }}>Проверить смету</button>
        {manageCar && !readOnly && assistant.data?.available && <button type="button"
          disabled={busy || !text.trim() || !!aiItems} onClick={() => void parseWithAI()}>
          {parsing ? "Разбираем смету…" : "Разобрать через ИИ"}
        </button>}
        {text && <button type="button" disabled={busy} onClick={() => openEstimate()}>Очистить</button>}
      </div>
      {manageCar && !readOnly && assistant.data?.available && !aiItems && text.trim() &&
        <p className="own-note">Для разбора отправим текст ИИ, предварительно скрыв распознанные VIN, госномера и контакты.</p>}
      {aiItems && (aiDraft.aiDate || aiDraft.aiOdometerKm != null) && <p className="own-note">{[
        aiDraft.aiDate && formatDateRu(aiDraft.aiDate, 0),
        aiDraft.aiOdometerKm != null && `${aiDraft.aiOdometerKm.toLocaleString("ru-RU")} км`,
      ].filter(Boolean).join(" · ")}</p>}
      {aiDraft?.aiWarnings?.map((warning, index) =>
        <p key={index} className="own-note" role="status">{warning}</p>)}
      {!readOnly && !editor && auditStatus.data?.estimateAuditAvailable && text.trim() && (
        <EstimateAuditPanel key={JSON.stringify([carId, text])} text={text.trim()} provider={auditStatus.data.provider} />
      )}
      {review && (
        <>
          {pending && <p role="status">Загружаем историю машины…</p>}
          {unavailable && <div className="own-stack">
            <span className="own-error" role="alert">Проверка неполная. Недоступны {unavailable}.</span>
            <button type="button" onClick={() => {
              if (book.isError) void book.refetch();
              if (warranties.isError) void warranties.refetch();
              if (parts.isError) void parts.refetch();
            }}>Повторить загрузку</button>
          </div>}
          <EstimateResults review={review} aiItems={aiItems} today={today} onAsk={pending || unavailable || busy ? undefined : onAsk}
            onMaterials={(row, included) => setMaterials(prev => ({ ...prev, [priceKey(row)]: included }))}>
            {unchanged && saved?.expenseId && (visit.isError
              ? <p role="alert">Не удалось открыть визит. <button type="button" onClick={() => void visit.refetch()}>Повторить</button></p>
              : <button type="button" disabled={!visit.data} onClick={() => visit.data && handoff(saved, visit.data)}>Посмотреть сверку и работы</button>)}
            {!readOnly && <>
              <label>Дело ТО или проблема
                <select value={target} disabled={busy} onChange={event => { save.reset(); setTarget(event.target.value); }}>
                  <option value="">Без привязки</option>
                  {missingTarget && <option value={target} disabled>
                    {calendar.isPending || open.isPending ? "Загружаем связь…" : "Связанная запись недоступна"}
                  </option>}
                  {items.length > 0 && <optgroup label="Дела ТО">
                    {items.map(item => <option key={item.id} value={`maintenance:${item.id}`}>{item.title}</option>)}
                  </optgroup>}
                  {issues.length > 0 && <optgroup label="Открытые проблемы">
                    {issues.map(issue => <option key={issue.id} value={`issue:${issue.id}`}>{issue.title}</option>)}
                  </optgroup>}
                </select>
              </label>
              {(calendar.isError || open.isError) && <div className="own-row">
                <span role="alert" className="own-error">Загружены не все дела и проблемы.</span>
                <button type="button" onClick={() => {
                  if (calendar.isError) void calendar.refetch();
                  if (open.isError) void open.refetch();
                }}>Повторить</button>
              </div>}
              {save.isError && <span className="own-error" role="alert">{getErrorMessage(save.error)}</span>}
              {unchanged && saved && <span role="status" className="own-note">
                {saved.expenseId != null ? "Визит по этой смете уже проведён." : "Смета сохранена. Расход не создан."}
              </span>}
              {!unchanged && <button type="button" className="own-primary" disabled={busy || missingTarget}
                onClick={() => persist(false)}>
                {save.isPending ? "Сохраняем…" : saved ? "Сохранить как новую смету" : "Сохранить смету"}
              </button>}
              {(!unchanged || (saved?.expenseId == null && canChangeRecord(saved?.createdBy))) && <>
                <button type="button" className={unchanged ? "own-primary" : undefined}
                  disabled={busy || missingTarget} onClick={() => persist(true)}>Провести визит</button>
                {!unchanged && <span className="own-note">Перед сверкой с заказ-нарядом сохраним смету без расхода.</span>}
              </>}
            </>}
          </EstimateResults>
        </>
      )}
      {review && <FriendInvitePrompt moment={inviteMoment} />}
    </div>
  );
  return (
    <div className="own-stack">
      <div className="own-actions" role="group" aria-label="Режим проверки сметы">
        <button type="button" aria-pressed={!tenderMode} className={!tenderMode ? "own-primary" : undefined}
          onClick={() => setTenderMode(false)}>Одна смета</button>
        <button type="button" disabled={busy} aria-pressed={tenderMode} className={tenderMode ? "own-primary" : undefined}
          onClick={() => {
            setTenderSeed(seed => seed ?? text);
            setTenderMode(true);
          }}>Сравнить 2–3 сметы</button>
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
      setNotice(current => current === "Скопировано для мастера" ? "Скопировано для мастера\u00A0" : "Скопировано для мастера");
      return;
    }
    setManual(message);
    setNotice(current => current === "Выделите текст и скопируйте вручную."
      ? "Выделите текст и скопируйте вручную.\u00A0"
      : "Выделите текст и скопируйте вручную.");
  }
  if (!message) return null;
  return <div className="own-stack">
    <button type="button" disabled={car.isPending && !car.data} onClick={() => void copy()}>Скопировать мастеру</button>
    {notice && <span className="own-note" role="status">{notice}</span>}
    {manual && <textarea readOnly rows={8} value={manual} aria-label="Текст для мастера" />}
  </div>;
}

function WorkshopQuestions({ review, report }: { review: EstimateReview; report?: BmwClubReport }) {
  const [notice, setNotice] = useState("");
  const questions = mechanicQuestions(review, report);
  async function copy() {
    try {
      await navigator.clipboard.writeText(questions.join("\n"));
      setNotice("Вопросы скопированы");
    } catch {
      setNotice("Выделите текст вопросов и скопируйте вручную.");
    }
  }
  return <section className="own-card own-stack" aria-label="Вопросы мастеру">
    <h3>Вопросы мастеру</h3>
    <div style={{ whiteSpace: "pre-line", userSelect: "text", WebkitUserSelect: "text" }}>{questions.join("\n\n")}</div>
    <button type="button" onClick={() => void copy()}>Скопировать вопросы</button>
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
  return <section className="own-stack" aria-label={`Цены BMW Club для строки ${row.line}`}>
    <div>
      <strong>BMW Club · {operationTitle(operation.code)}</strong>
      <p className="own-note">{report.variant.split("/").join(" · ")} · {formatMonthRu(report.from.slice(0, 7))} — {formatMonthRu(report.to.slice(0, 7))}</p>
    </div>
    {operation.withMaterials == null && <label>Состав цены в смете
      <select value={known ? String(row.withMaterials) : ""} onChange={event => {
        const value = event.target.value;
        setLabor("");
        onMaterials(row, value === "" ? undefined : value === "true");
      }}>
        <option value="">Не указан</option>
        <option value="false">Только работа</option>
        <option value="true">С материалами</option>
      </select>
    </label>}
    {!prices.length ? <p className="own-note">
      Пока мало данных. Для этой операции и состава нужны цены от 10 владельцев той же модификации за 12 полных месяцев.
    </p> : <>
      {!known && <p className="own-note">Для расчёта отклонения выберите, что входит в цену этой строки.</p>}
      {prices.map(price => <div key={String(price.withMaterials)}>
        <p className="own-note">{price.city || "По всем городам"} · <span className="club-owners">{price.owners}+ владельцев</span></p>
        <ClubPriceRange label={price.withMaterials ? "Итого с материалами" : "Только работа"}
          range={price.total} quote={known ? row.amountKopecks : undefined} />
        {price.withMaterials && <details>
          <summary>Работа и материалы отдельно</summary>
          <div className="own-stack">
            {known && <label>Из них работа, ₽ (если известна)
              <input inputMode="decimal" value={laborInput} onChange={e => setLabor(e.target.value)} />
              {laborInput.trim() && labor == null && <span className="own-error">Укажите цену работы больше нуля и меньше суммы строки.</span>}
            </label>}
            <ClubPriceRange label="Работа" range={price.labor} quote={labor} />
            <ClubPriceRange label="Материалы" range={price.materials} quote={labor == null ? undefined : row.amountKopecks - labor} />
            <p className="own-note">Средние цены считаем отдельно, поэтому их сумма может немного отличаться.</p>
          </div>
        </details>}
      </div>)}
      <p className="own-note">Обычная вилка — средняя половина оплат владельцев.
        {aboveClubRange(report, row) && (known
          ? " Сумма выше диапазона. Уточните состав работ."
          : " Сумма выше диапазона даже с материалами. Уточните состав работ.")}
      </p>
    </>}
  </section>;
}

function EstimateResults({ review, aiItems, today, onAsk, onMaterials, children }: {
  review: EstimateReview;
  aiItems?: EstimateAIItem[];
  today: string;
  onAsk?: EstimateProps["onAsk"];
  onMaterials: ChooseMaterials;
  children: ReactNode;
}) {
  const byLine = new Map(review.rows.map(row => [row.line, row]));
  const diff = review.quotedKopecks == null ? null : review.quotedKopecks - review.totalKopecks;
  const { editor } = useGarageAccess();
  const compare = useModuleFeatures().bmwClub && !editor && review.rows.some(row => suggestOperation(row.name));
  const club = useBmwClubQuery(compare);
  const report = compare && club.isSuccess && club.data.variant ? club.data : undefined;
  return (
    <>
      <div className="own-card own-stack">
        <div className="own-stack" role="status">
          {review.warning && <p className="own-error">{review.warning}</p>}
          {review.skipped.length > 0 && <p className="own-error">Строки вне расчёта — {review.skipped.slice(0, 10).join(", ")}{review.skipped.length > 10 ? "…" : ""}. Проверьте, все ли позиции учтены.</p>}
          {review.rows.length > 0 && (
            <div>
              <span className="own-note">По распознанным позициям · {review.rows.length}</span>
              <div className="own-value">{money(review.totalKopecks)}</div>
            </div>
          )}
          {review.quotedKopecks != null && <div className="own-row"><span>В смете</span><strong>{money(review.quotedKopecks)}</strong></div>}
          {diff != null && review.rows.length > 0 && (diff === 0 ? <span>Суммы совпадают.</span> :
            <strong className="own-error">Сумма в смете {diff > 0 ? "выше" : "ниже"} на {money(Math.abs(diff))}.</strong>)}
        </div>
        {compare && club.isError && <p className="own-note">Цены BMW Club недоступны.{" "}
          <button type="button" onClick={() => void club.refetch()}>Повторить сравнение</button></p>}
        {compare && club.isSuccess && !club.data.variant &&
          <p className="own-note">Для сравнения с оплатами владельцев такой же BMW можно подключить BMW Club в «Гараже».</p>}
        {(review.rows.length > 0 || review.quotedKopecks != null || aiItems?.length) ? children : null}
        {review.rows.length > 0 && onAsk && <button type="button" onClick={() => onAsk(formatEstimateReview(review))}>Обсудить с помощником</button>}
        {review.rows.length > 0 && <CopyForAdvisor review={review} today={today} />}
      </div>
      {review.rows.length > 0 && <WorkshopQuestions review={review} report={report} />}
      {aiItems?.map((item, index) => {
        const row = byLine.get(index + 1);
        return (
          <div className="own-card own-stack" key={index}>
            <div className="own-row"><strong>{item.name}</strong><span>{money(item.amountKopecks)}</span></div>
            <div className="own-note">{[
              item.kind === "work" ? "Работа" : "Деталь",
              item.sku && `Арт. ${item.sku}`,
              item.quantity != null && `Кол-во: ${item.quantity.toLocaleString("ru-RU")}`,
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
      {review.rows.length > 0 && <p className="own-note">Сравниваем названия работ и артикулы. Разные формулировки могут не совпасть. Покрытие по гарантии уточните в сервисе.</p>}
    </>
  );
}
