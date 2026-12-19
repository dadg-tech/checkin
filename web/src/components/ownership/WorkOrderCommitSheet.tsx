import { useEffect, useRef, useState, type FormEvent } from "react";
import type { AgreedEstimate, Attachment, CommitWorkOrderRequest, WorkOrderLine } from "@shared/types";
import { useQueryClient } from "@tanstack/react-query";
import { ApiError, getErrorMessage } from "../../lib/api.ts";
import { useCarScope } from "../../lib/car-scope.ts";
import { formatDateRu } from "../../lib/date.ts";
import { generateIdempotencyKey } from "../../lib/draft.ts";
import { estimateTextLimit } from "../../lib/estimate.ts";
import { useGarageAccess } from "../../lib/garage-access.tsx";
import { formatWrappableKopecks as money, parseOdometerKm } from "../../lib/money.ts";
import { operationTitle } from "../../lib/operations.ts";
import {
  queryKeys, useAttachmentsQuery, useCommitWorkOrderMutation, useEstimatesQuery, useServiceMapQuery,
  useUploadAttachmentMutation, useWorkOrderQuery,
} from "../../lib/queries.ts";
import { supplementWorks } from "../../lib/visit-works.ts";
import { orderFileError } from "../ReceiptFilePicker.tsx";
import { availablePayments, paymentLabel } from "../WorkPaymentField.tsx";
import { PickupChecklistSheet, usePickupChecklist } from "./PickupChecklistSheet.tsx";
import { OrderComparison } from "./OrderComparison.tsx";
import { orderFiles, type VisitPayment } from "./ServicePayment.tsx";
import { useSuggestVisitWorks, VisitWorks } from "./VisitWorks.tsx";

interface Props {
  payment: VisitPayment;
  estimate?: AgreedEstimate;
  installation?: WorkOrderLine;
  onBusy: (busy: boolean) => void;
  onClose: () => void;
}

function workChecklistId(work: WorkOrderLine, index: number) {
  return `work-${index}-${work.title}`;
}

const seededUploads = new Map<string, Promise<{ error: string }>>();

function OrderFiles({ expenseId, onText, onBusy, seedFile }: {
  expenseId: number;
  onText: (text: string) => void;
  onBusy: (busy: boolean) => void;
  seedFile?: File;
}) {
  const { api } = useCarScope();
  const { manageCar } = useGarageAccess();
  const files = useAttachmentsQuery({ expenseId }, true);
  const upload = useUploadAttachmentMutation();
  const picker = useRef<HTMLInputElement>(null);
  const scan = useRef<AbortController | null>(null);
  const [reading, setReading] = useState(false);
  const [error, setError] = useState("");
  const [retry, setRetry] = useState<{ file: File; key: string }>();
  useEffect(() => () => scan.current?.abort(), []);

  async function recognize(file: Attachment) {
    if (scan.current) return;
    const controller = new AbortController();
    scan.current = controller;
    setReading(true);
    onBusy(true);
    setError("");
    try {
      const draft = await api.recognizeOrderFile({ expenseId, attachmentId: file.id }, controller.signal);
      if (!controller.signal.aborted) onText(draft.text);
    } catch (error) {
      if (!controller.signal.aborted) setError(getErrorMessage(error) + " Строки можно ввести вручную.");
    } finally {
      scan.current = null;
      setReading(false);
      onBusy(false);
    }
  }

  async function attach(file: File, key: string) {
    setError("");
    onBusy(true);
    setChecking(true);
    try {
      const invalid = await orderFileError(file);
      if (invalid) { setError(invalid); return; }
      const saved = await upload.mutateAsync({ file, target: { expenseId }, idempotencyKey: key });
      setRetry(undefined);
      await recognize(saved);
    } catch (error) {
      if (!(error instanceof ApiError) || error.status >= 500) setRetry({ file, key });
      else setRetry(undefined);
      setError(getErrorMessage(error));
    } finally {
      setChecking(false);
      onBusy(false);
    }
  }

  const [checking, setChecking] = useState(false);
  const sendFile = useRef(upload.mutateAsync);
  sendFile.current = upload.mutateAsync;
  const busy = reading || checking || upload.isPending;
  useEffect(() => {
    if (!seedFile || !manageCar) return undefined;
    const id = `${expenseId}:${seedFile.name}:${seedFile.size}:${seedFile.lastModified}`;
    let job = seededUploads.get(id);
    if (!job) {
      const key = generateIdempotencyKey();
      job = (async () => {
        const invalid = await orderFileError(seedFile);
        if (invalid) return { error: invalid };
        try {
          await sendFile.current({ file: seedFile, target: { expenseId }, idempotencyKey: key });
          return { error: "" };
        } catch (error) {
          return { error: getErrorMessage(error) };
        }
      })().then(result => {
        if (result.error) seededUploads.delete(id);
        return result;
      });
      seededUploads.set(id, job);
    }
    let alive = true;
    onBusy(true);
    setChecking(true);
    void job.then(result => {
      if (alive && result.error) setError(result.error);
    }).finally(() => {
      if (alive) setChecking(false);
      onBusy(false);
    });
    return () => { alive = false; };
  }, [seedFile, expenseId, manageCar, onBusy]);
  return <>
    {files.isError && <p role="alert">Не удалось получить файлы. <button type="button" onClick={() => void files.refetch()}>Повторить</button></p>}
    {files.data?.items.map(file => <div className="own-row" key={file.id}>
      <a href={api.attachmentDownloadUrl(file.id)} download aria-label={`Скачать ${file.originalName}`}>{file.originalName} ↓</a>
      <button type="button" disabled={busy} onClick={() => void recognize(file)}>Распознать наряд</button>
    </div>)}
    {manageCar && <>
      <input hidden ref={picker} type="file" accept={orderFiles} aria-label="Прикрепить наряд к платежу"
        onChange={event => {
          const file = event.target.files?.[0];
          event.target.value = "";
          if (file) void attach(file, generateIdempotencyKey());
        }} />
      {retry
        ? <button type="button" disabled={busy} onClick={() => void attach(retry.file, retry.key)}>Повторить загрузку</button>
        : <button type="button" disabled={busy} onClick={() => picker.current?.click()}>Прикрепить фото или PDF к платежу</button>}
    </>}
    {busy && <p role="status">{reading ? "Распознаём наряд…" : "Прикрепляем файл…"}</p>}
    {error && <p role="alert" className="own-error">{error}</p>}
  </>;
}

export default function WorkOrderCommitSheet({ payment, estimate, installation, onBusy, onClose }: Props) {
  const { expense, text: initialText } = payment;
  const { canChangeRecord, manageCar } = useGarageAccess();
  const { key: carKey } = useCarScope();
  const client = useQueryClient();
  const estimates = useEstimatesQuery();
  const map = useServiceMapQuery();
  const record = useWorkOrderQuery(expense.id);
  const commit = useCommitWorkOrderMutation();
  const checklist = usePickupChecklist();
  const { suggest, ready } = useSuggestVisitWorks();
  const [selected, setSelected] = useState(estimate);
  const handedText = payment.fromEstimate ? (initialText?.trim() || estimate?.text.trim() || "") : "";
  const [text, setText] = useState(() => initialText?.trim() ? initialText ?? "" : handedText);
  const [replacement, setReplacement] = useState<string>();
  const source = text.trim() || selected?.text || "";
  const [edits, setEdits] = useState<{ works: WorkOrderLine[]; source: string; estimateId?: number } | undefined>(
    installation && { works: [installation], source, estimateId: selected?.id });
  const changed = edits && (edits.source !== source || edits.estimateId !== selected?.id);
  function editWorks(works: WorkOrderLine[]) {
    setEdits({ works, source, estimateId: selected?.id });
  }
  const [km, setKm] = useState(String(expense.odometerKm ?? payment.odometerKm ?? ""));
  const [months, setMonths] = useState("");
  const [distance, setDistance] = useState("");
  const [reading, setReading] = useState(false);
  const [retry, setRetry] = useState<CommitWorkOrderRequest>();
  const [key] = useState(generateIdempotencyKey);
  const submitting = useRef(false);
  const paid = expense.amountKopecks;
  const choices = (estimates.data?.items ?? []).filter(saved => !saved.expenseId && canChangeRecord(saved.createdBy));
  const linked = (map.data?.logs ?? []).filter(log => (log.receipt?.expenseId ?? log.expenseId) === expense.id)
    .sort((a, b) => a.id - b.id);
  const intake = linked.length > 0 && linked.every(log => log.expenseId == null && !log.issueId && canChangeRecord(log.createdBy));
  const aiWorks = !intake && selected?.id === estimate?.id && text.trim() === handedText ? payment.aiWorks : undefined;
  const proposed = edits ? [] : aiWorks ?? suggest(source, paid, selected);
  const works = edits?.works ?? (intake ? supplementWorks(linked, proposed) : proposed);
  const unavailable = selected && estimates.data?.items.some(item => item.id === selected.id && item.expenseId != null);
  const subtotal = works.reduce((sum, line) => sum + (line.amountKopecks ?? 0), 0);
  const odometerKm = parseOdometerKm(km);
  const distanceKm = months ? parseOdometerKm(distance) : null;
  const validation = unavailable ? "По смете уже проведён другой визит. Выберите другую смету или продолжите без неё." :
    changed ? "Строки или смета изменились. Выберите, какие работы сохранить." :
    replacement ? "Выберите, какие строки наряда сохранить." :
    works.length > 100 ? "Оставьте в наряде до 100 работ." :
    km.trim() && !odometerKm ? "Проверьте пробег автомобиля." :
    months && distance.trim() && (!distanceKm || distanceKm > 1_000_000 || !odometerKm) ? "Для гарантии укажите пробег и лимит до 1 000 000 км." :
    subtotal > paid ? "Стоимость работ превышает платёж на " + money(subtotal - paid) + ". Проверьте скидки и цены." : "";

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (submitting.current || reading || (!retry && validation)) return;
    const body: CommitWorkOrderRequest = retry ?? {
      expenseId: expense.id, paidKopecks: paid, paidDate: expense.date,
      aiMetricId: aiWorks ? payment.aiMetricId : undefined,
      estimateId: selected?.id, odometerKm: intake ? undefined : odometerKm, text, works,
      warranty: months ? { title: "Заказ-наряд от " + formatDateRu(expense.date, 0), months: Number(months), distanceKm } : undefined,
    };
    submitting.current = true;
    onBusy(true);
    try {
      const result = await commit.mutateAsync({ body, idempotencyKey: key });
      checklist.setChecked(previous => {
        const checked = { ...previous };
        result.logIds.forEach((id, index) => {
          const work = body.works[index];
          if (work && previous[workChecklistId(work, index)]) checked[`log-${id}`] = true;
        });
        return checked;
      });
    } catch (error) {
      setRetry(!(error instanceof ApiError) || error.status >= 500 ? body : undefined);
      if (error instanceof ApiError && error.status === 400 && works.some(work => work.supplies?.length)) {
        void client.invalidateQueries({ queryKey: carKey(queryKeys.supplies) });
      }
      if (error instanceof ApiError && error.status === 409) {
        void record.refetch();
        void map.refetch();
        void estimates.refetch();
      }
    } finally {
      submitting.current = false;
      onBusy(false);
    }
  }

  const pickup = {
    checklist,
    target: { expenseId: expense.id },
    label: "Чек-лист приёмки (1 мин)",
    title: "Заказ-наряд от " + formatDateRu(expense.date, 0),
    date: expense.date,
    odometerKm,
    canChange: canChangeRecord(expense.createdBy),
  };
  const saved = record.data ?? commit.data;
  if (saved) {
    const agreed = record.data ? estimates.data?.items.find(e => e.id === record.data?.estimateId) : selected;
    return <div className="own-stack">
      <h3 role="status">Визит проведён</h3>
      <p>{paymentLabel(expense)}</p>
      <OrderComparison estimateText={agreed?.text} orderText={record.data?.text ?? text} paidKopecks={paid} />
      {map.data?.logs.filter(log => saved.logIds.includes(log.id)).map(log => {
        const price = saved.priceBreakdowns?.[log.id];
        return <div key={log.id}>
          <div className="own-row">
            <span>{log.title}</span>{log.amountKopecks != null && <strong>{money(log.amountKopecks)}</strong>}
          </div>
          {price && <>
            <p className="own-note">{operationTitle(price.operation)}{manageCar && (price.share ? " · Для статистики BMW Club" : " · Только в гараже")}</p>
            <p>Работа · {money(price.laborKopecks)}<br />Материалы · {money(price.materialsKopecks)}</p>
          </>}
        </div>;
      })}
      <PickupChecklistSheet {...pickup} workItems={saved.logIds.flatMap(id => {
        const log = map.data?.logs.find(log => log.id === id);
        return log ? [{ id: `log-${log.id}`, title: log.title }] : [];
      })} />
      {record.data?.text && <details><summary>Строки наряда</summary><p style={{ whiteSpace: "pre-wrap" }}>{record.data.text}</p></details>}
      <button type="button" className="own-primary" onClick={onClose}>Готово</button>
    </div>;
  }
  if (!map.data || record.data === undefined) {
    if (map.isError || record.isError) return <p role="alert">Не удалось проверить платёж.{" "}
      <button type="button" onClick={() => { void map.refetch(); void record.refetch(); }}>Повторить</button>
    </p>;
    return <p role="status">Проверяем платёж…</p>;
  }
  const available = availablePayments(map.data).find(e => e.id === expense.id);
  if (!commit.isPending && !retry && (!canChangeRecord(expense.createdBy) || (!available && !intake))) {
    return <div className="own-stack">
      <h3>{paymentLabel(expense)}</h3>
      <p role="status">{linked.length ? "Работы по этому платежу" : "Платёж недоступен для привязки к визиту."}</p>
      {linked.map(log => <div className="own-row" key={log.id}>
        <span>{log.title}</span>{log.amountKopecks != null && <strong>{money(log.amountKopecks)}</strong>}
      </div>)}
      {linked.length > 0 && <PickupChecklistSheet {...pickup}
        workItems={linked.map(log => ({ id: `log-${log.id}`, title: log.title }))} />}
      <button type="button" onClick={onClose}>Готово</button>
    </div>;
  }
  if (!retry && available && (available.date !== expense.date || available.amountKopecks !== paid)) {
    return <p role="alert">Дата или сумма платежа изменилась. Откройте обновлённую запись из журнала.</p>;
  }

  return <form className="own-stack" onSubmit={submit}>
    <div>
      <h3>Оплачено · {money(paid)}</h3>
      <p className="own-note">{formatDateRu(expense.date, 0)} · {expense.comment || "Сервис"} · №{expense.id}</p>
    </div>
    <fieldset className="own-stack" disabled={commit.isPending || !!retry}>
      {estimates.isError && <p role="alert">Сметы не загрузились. <button type="button" onClick={() => void estimates.refetch()}>Повторить</button></p>}
      {(choices.length > 0 || selected) && <label>Согласованная смета
        <select value={selected?.id ?? ""} onChange={event => setSelected(choices.find(e => e.id === Number(event.target.value)))}>
          <option value="">Без сметы</option>
          {selected && !choices.some(e => e.id === selected.id) && <option disabled value={selected.id}>Смета №{selected.id}</option>}
          {choices.map(e => <option key={e.id} value={e.id}>
            {formatDateRu(e.createdAt.slice(0, 10), 0)} · №{e.id} · {e.text.split("\n", 1)[0]?.slice(0, 80)}
          </option>)}
        </select>
      </label>}
      <div className="own-card own-stack">
        <h3>Заказ-наряд</h3>
        <OrderFiles expenseId={expense.id} seedFile={payment.sourceFile} onBusy={setReading} onText={value => {
          if (!text.trim()) setText(value);
          setReplacement(text.trim() && value.trim() !== text.trim() ? value : undefined);
        }} />
        {replacement && <div className="own-stack">
          <p>В файле другие строки. Заменить введённый текст?</p>
          <button type="button" onClick={() => { setText(replacement); setReplacement(undefined); }}>Заменить строки</button>
          <button type="button" onClick={() => setReplacement(undefined)}>Оставить введённый текст</button>
        </div>}
        {handedText && text.trim() === handedText && <p className="own-note">Строки перенесены из проверенной сметы. Поправьте состав, цены и пробег — тот же документ распознавать ещё раз не нужно.</p>}
        <label>Строки наряда
          <textarea value={text} rows={4} spellCheck={false} maxLength={estimateTextLimit} readOnly={reading}
            placeholder="Введите работы и детали из оплаченного наряда"
            onChange={event => setText(event.target.value)} />
        </label>
        <p className="own-note">Проверьте распознанные строки. Цена в рублях в конце каждой строки.</p>
      </div>
      <OrderComparison estimateText={selected?.text} orderText={text} paidKopecks={paid} />
      {!intake && <label>Пробег при визите, км
        <input inputMode="numeric" value={km} onChange={event => setKm(event.target.value)} placeholder="Необязательно" />
      </label>}
      {ready ? <>
        {!intake && !text.trim() && selected && !edits && <p className="own-note">Работы предложены по смете. Проверьте, что выполнил сервис.</p>}
        {!intake && !edits && works.some(work => work.amountKopecks === null) &&
          <p className="own-note">Цены строк до скидок превышают платёж. {works.length === 1
            ? "Для работы возьмём сумму платежа." : "При необходимости укажите цены после скидок."}</p>}
        {changed && <div className="own-stack" role="alert">
          <p>После правок изменилась смета или строки наряда. Проверьте привязки к ТО и проблемам.</p>
          <button type="button" onClick={() => editWorks(works)}>Оставить мои работы и привязки</button>
        </div>}
        {edits && (source || changed) && <button type="button" onClick={() => setEdits(undefined)}>
          {aiWorks ? "Сбросить правки к разбору ИИ" : intake ? "Обновить дополнения" : source ? "Заменить работы строками " + (text.trim() ? "наряда" : "сметы") : "Сбросить работы"}
        </button>}
        <fieldset disabled={!!changed}>
          <VisitWorks works={works} onChange={editWorks} existingLogs={intake ? linked : undefined} />
        </fieldset>
      </> : <p role="status">Загружаем дела и детали…</p>}
      <PickupChecklistSheet {...pickup} workItems={works.map((work, index) => ({
        id: workChecklistId(work, index), title: work.title,
      }))}
        warranty={{ months, distance, onMonths: setMonths, onDistance: setDistance, distanceAllowed: !intake || !!odometerKm }} />
      {manageCar && <div className="own-stack">
        <label>Гарантия на весь наряд
          <select value={months} onChange={event => setMonths(event.target.value)}>
            <option value="">Без гарантии</option>
            {[1, 3, 6, 12, 24, 36].map(n => <option value={n} key={n}>{n} мес.</option>)}
          </select>
        </label>
        {months && (!intake || odometerKm) && <label>Лимит гарантии, км
          <input inputMode="numeric" placeholder="Необязательно" value={distance} onChange={event => setDistance(event.target.value)} />
        </label>}
      </div>}
    </fieldset>
    {validation && <p role="alert" className="own-error">{validation}</p>}
    {commit.isError && <p role="alert" className="own-error">{getErrorMessage(commit.error)} {retry && "Повторите подтверждение с теми же данными."}</p>}
    <p className="own-note">Работ в журнале · {works.length}. Сумма расходов не изменится.</p>
    <button type="submit" className="own-primary" disabled={commit.isPending || reading || !ready || (!retry && !!validation)}>
      {commit.isPending ? "Сохраняем…" : retry ? "Повторить подтверждение" : "Подтвердить визит"}
    </button>
  </form>;
}
