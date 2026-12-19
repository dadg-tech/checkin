import { useEffect, useId, useMemo, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import type {
  CarOption,
  InboundEmailDraft,
  InboundEmailStatusResponse,
} from "@shared/types";
import { createCarApi, getErrorMessage } from "../lib/api.ts";
import { useCarScope } from "../lib/car-scope.ts";
import { getCategoryMeta } from "../lib/categories.ts";
import { formatDateRu } from "../lib/date.ts";
import { formatKopecks, formatLiters } from "../lib/money.ts";
import { queryKeys } from "../lib/queries.ts";
import { ChevronRightIcon } from "./Icons.tsx";
import { CopyField, formatTokenDate } from "./TokenControls.tsx";

interface Props {
  car: CarOption;
  isOnline: boolean;
  readOnly: boolean;
}

export function InboundEmailSection(props: Props) {
  const panelId = useId();
  const [expanded, setExpanded] = useState(false);
  const sectionRef = useRef<HTMLElement>(null);
  const { car, isOnline } = props;
  const carApi = useMemo(() => createCarApi(car.id), [car.id]);
  const { key: carQueryKey } = useCarScope();
  const [status, setStatus] = useState<InboundEmailStatusResponse | null>(null);
  const [confirm, setConfirm] = useState<"rotate" | "delete" | null>(null);
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [refreshTick, setRefreshTick] = useState(0);
  const queryClient = useQueryClient();

  useEffect(() => {
    if (!isOnline) return;
    const controller = new AbortController();
    void carApi.getInboundEmail(controller.signal).then(
      (response) => {
        if (!controller.signal.aborted) setStatus(response);
      },
      (err) => {
        if (!controller.signal.aborted) {
          setError(getErrorMessage(err));
        }
      },
    );
    return () => controller.abort();
  }, [carApi, isOnline, refreshTick]);

  useEffect(() => {
    if (expanded) sectionRef.current?.scrollIntoView({ block: "start" });
  }, [expanded]);

  if (car.accessRole !== "owner") return null;

  if (!status?.available) return null;

  function clearFeedback() {
    setError("");
    setNotice("");
  }

  async function createAddress(rotate: boolean) {
    if (!isOnline || busy || (rotate && props.readOnly)) return;
    clearFeedback();
    setBusy(rotate ? "rotate" : "create");
    try {
      const created = await carApi.createInboundEmailAddress();
      setStatus((current) => current
        ? { ...current, address: created.address, lastReceivedAt: null }
        : current);
      setConfirm(null);
      setNotice(rotate
        ? "Адрес обновлён. Письма на старый адрес больше не принимаются."
        : "Адрес включён. Скопируйте его и настройте пересылку писем.");
    } catch (err) {
      setError(getErrorMessage(err));
    } finally {
      setBusy("");
    }
  }

  async function deleteAddress() {
    if (!isOnline || busy) return;
    clearFeedback();
    setBusy("delete");
    try {
      await carApi.deleteInboundEmailAddress();
      setStatus((current) => current
        ? { ...current, address: "", lastReceivedAt: null }
        : current);
      setConfirm(null);
      setNotice("Адрес отключён. Письма на него больше не принимаются.");
    } catch (err) {
      setError(getErrorMessage(err));
    } finally {
      setBusy("");
    }
  }

  async function confirmDraft(draft: InboundEmailDraft) {
    if (!isOnline || props.readOnly || busy) return;
    clearFeedback();
    setBusy(`save-${draft.id}`);
    try {
      await carApi.confirmInboundEmailDraft(draft.id);
      setStatus((current) => current
        ? { ...current, pendingDrafts: current.pendingDrafts.filter(({ id }) => id !== draft.id) }
        : current);
      setNotice(`Расход на ${formatKopecks(draft.amountKopecks)} сохранён в журнале.`);
      for (const suffix of [
        queryKeys.expenses(),
        ["summary"],
        queryKeys.history,
        ["search"],
        queryKeys.car,
      ] as const) {
        void queryClient.invalidateQueries({ queryKey: carQueryKey(suffix) });
      }
    } catch (err) {
      setError(getErrorMessage(err));
    } finally {
      setBusy("");
    }
  }

  async function dismissDraft(draft: InboundEmailDraft) {
    if (!isOnline || props.readOnly || busy) return;
    clearFeedback();
    setBusy(`hide-${draft.id}`);
    try {
      await carApi.dismissInboundEmailDraft(draft.id);
      setStatus((current) => current
        ? { ...current, pendingDrafts: current.pendingDrafts.filter(({ id }) => id !== draft.id) }
        : current);
      setNotice("Черновик скрыт. Расход не записан.");
    } catch (err) {
      setError(getErrorMessage(err));
    } finally {
      setBusy("");
    }
  }

  const pending = !!busy;
  const drafts = status.pendingDrafts;

  return (
    <section ref={sectionRef} className="form-group" aria-label="Электронные чеки ОФД по почте">
      <button type="button" className="disclosure-btn mcp-toggle" aria-expanded={expanded}
        aria-controls={panelId} onClick={() => {
          const next = !expanded;
          setExpanded(next);
          if (next) setRefreshTick((tick) => tick + 1);
        }}>
        Электронные чеки ОФД по почте
        <span className="chevron" aria-hidden="true"><ChevronRightIcon /></span>
      </button>
      <div id={panelId} hidden={!expanded}>
        {expanded && (
          <div className="mcp-panel automation-panel">
            <p><strong dir="auto">{car.name}</strong> · чеки из почты</p>
            {!isOnline && <p role="status">Нет интернета. Управлять адресом можно только в сети.</p>}
            {status.address ? (
              <>
                <CopyField label="Адрес для пересылки чеков" value={status.address} onFeedback={setNotice} />
                <p>Пересылайте сюда письма от ОФД, Яндекс Заправок и автомагазинов. Каждый чек станет черновиком — сохраните его в один клик.</p>
                <details>
                  <summary>Инструкция для Яндекс.Почты, Gmail и Cloudflare</summary>
                  <p><strong>Яндекс Почта:</strong> Настройки → Правила обработки писем → Создать правило. Укажите отправителя или тему (например, «ОФД»), выберите действие «Переслать копию на адрес» и вставьте адрес выше. Пересылка фильтром работает сразу, подтверждение не требуется.</p>
                  <p><strong>Gmail:</strong> Настройки → Пересылка и POP/IMAP → Добавить адрес пересылки, укажите адрес выше. Gmail пришлёт на адрес чеков письмо с кодом подтверждения: Чек-ин не сохранит его как чек, а пришлёт код в Telegram — введите его в Gmail. Затем в «Фильтры и заблокированные адреса» создайте фильтр с действием «Пересылать».</p>
                  <p><strong>Cloudflare Email Routing:</strong> надёжный вариант для Gmail без подтверждений — направьте домен на Email Routing и задеплойте готовый Worker <code>ops/selfhost/cloudflare-inbound-worker.js</code>.</p>
                </details>
                {status.lastReceivedAt && (
                  <p>Последнее письмо: <time dateTime={status.lastReceivedAt}>{formatTokenDate(status.lastReceivedAt)}</time></p>
                )}
                {confirm === "rotate" ? (
                  <div className="mcp-confirm">
                    <p>Выпустить новый адрес? Старый адрес сразу перестанет работать.</p>
                    <button type="button" className="odo-save-btn" disabled={pending} onClick={() => {
                      setConfirm(null);
                      clearFeedback();
                    }}>Отмена</button>
                    <button type="button" className="odo-save-btn" disabled={pending || !isOnline}
                      onClick={() => void createAddress(true)}>
                      {busy === "rotate" ? "Обновляем…" : "Подтвердить обновление"}
                    </button>
                  </div>
                ) : confirm === "delete" ? (
                  <div className="mcp-confirm">
                    <p>Отключить адрес? Письма на него перестанут приниматься.</p>
                    <button type="button" className="odo-save-btn" disabled={pending} onClick={() => {
                      setConfirm(null);
                      clearFeedback();
                    }}>Отмена</button>
                    <button type="button" className="inline-danger-btn" disabled={pending || !isOnline}
                      onClick={() => void deleteAddress()}>
                      {busy === "delete" ? "Отключаем…" : "Подтвердить отключение"}
                    </button>
                  </div>
                ) : (
                  <div className="inbound-address-actions">
                    {!props.readOnly && (
                      <button type="button" className="sheet-nav-btn" disabled={pending || !isOnline}
                        onClick={() => { clearFeedback(); setConfirm("rotate"); }}>
                        Обновить адрес
                      </button>
                    )}
                    <button type="button" className="inline-danger-btn" disabled={pending || !isOnline}
                      onClick={() => { clearFeedback(); setConfirm("delete"); }}>
                      Отключить
                    </button>
                  </div>
                )}
                {props.readOnly && <p>В режиме просмотра можно скопировать адрес или отключить его.</p>}
              </>
            ) : (
              <>
                <p>Включите адрес для этой машины и пересылайте на него письма от ОФД, Яндекс Заправок и автомагазинов.</p>
                {props.readOnly ? (
                  <p>Включить или обновить адрес можно после восстановления доступа.</p>
                ) : (
                  <button type="button" className="odo-save-btn" disabled={pending || !isOnline}
                    onClick={() => void createAddress(false)}>
                    {busy === "create" ? "Включаем…" : "Включить адрес"}
                  </button>
                )}
              </>
            )}
            {notice && <p role="status">{notice}</p>}
            {error && <div role="alert" className="sheet-error-box">{error}</div>}
            <h3>Ожидают подтверждения</h3>
            {drafts.length === 0 ? (
              <p>Ожидающих черновиков нет.</p>
            ) : (
              <ul className="mcp-tokens">
                {drafts.map((draft) => (
                  <li key={draft.id}>
                    <div className="mcp-token-row">
                      <div className="mcp-token-meta">
                        <strong>{getCategoryMeta(draft.category).label} · <span className="tnum">{formatKopecks(draft.amountKopecks)}</span></strong>
                        <p>
                          {formatDateRu(draft.date)}
                          {draft.merchant ? ` · ${draft.merchant}` : ""}
                          {draft.liters !== null ? ` · ${formatLiters(draft.liters)}` : ""}
                        </p>
                        {draft.sourceLabel && <p>{draft.sourceLabel}</p>}
                      </div>
                      <div className="inbound-draft-actions">
                        <button type="button" className="odo-save-btn"
                          disabled={pending || !isOnline || props.readOnly}
                          onClick={() => void confirmDraft(draft)}>
                          {busy === `save-${draft.id}` ? "Сохраняем…" : "Сохранить"}
                        </button>
                        <button type="button" className="inline-danger-btn"
                          disabled={pending || !isOnline || props.readOnly}
                          onClick={() => void dismissDraft(draft)}>
                          {busy === `hide-${draft.id}` ? "Скрываем…" : "Скрыть"}
                        </button>
                      </div>
                    </div>
                  </li>
                ))}
              </ul>
            )}
            {props.readOnly && drafts.length > 0 && (
              <p>Сохранять и скрывать черновики можно после восстановления доступа.</p>
            )}
          </div>
        )}
      </div>
    </section>
  );
}
