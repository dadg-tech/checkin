import { useEffect, useId, useRef, useState } from "react";
import type { CalendarFeedFilters, CalendarFeedState } from "@shared/types";
import { ApiError, api, getErrorMessage } from "../lib/api.ts";
import {
  applyCalendarFeedCreated,
  applyCalendarFeedRevoked,
  buildCalendarFeedUrls,
  CALENDAR_FEED_CATEGORIES,
  DEFAULT_CALENDAR_FEED_FILTERS,
  toggleCalendarFeedDraft,
  type CalendarFeedDraftState,
} from "../lib/calendar-feed.ts";
import { ChevronRightIcon } from "./Icons.tsx";
import { CopyField } from "./TokenControls.tsx";

interface CalendarFeedSectionProps {
  isOnline: boolean;
  readOnly: boolean;
}

export function CalendarFeedSection(props: CalendarFeedSectionProps) {
  const panelId = useId();
  const [expanded, setExpanded] = useState(false);
  return (
    <section className="profile-notifications" aria-label="Синхронизация с календарём">
      <div className="form-group">
        <button
          type="button"
          className="disclosure-btn mcp-toggle"
          aria-expanded={expanded}
          aria-controls={panelId}
          onClick={() => setExpanded(!expanded)}
        >
          Синхронизация с календарём
          <span className="chevron" aria-hidden="true"><ChevronRightIcon /></span>
        </button>
      </div>
      <p className="sheet-section-note">ТО, страховки, гарантии, шиномонтаж и налог в Apple Calendar и Google Calendar</p>
      <div id={panelId} hidden={!expanded}>
        <div className="form-group">
          <CalendarFeedPanel expanded={expanded} isOnline={props.isOnline} readOnly={props.readOnly} />
        </div>
      </div>
    </section>
  );
}

function CalendarFeedPanel({
  expanded,
  isOnline,
  readOnly,
}: CalendarFeedSectionProps & { expanded: boolean }) {
  const [feed, setFeed] = useState<CalendarFeedState | null>(null);
  const [draft, setDraft] = useState<CalendarFeedDraftState>({
    active: false,
    filters: DEFAULT_CALENDAR_FEED_FILTERS,
    issuedPath: "",
  });
  const issuedCreatedAtRef = useRef<string | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [busy, setBusy] = useState("");
  const [confirm, setConfirm] = useState<"rotate" | "delete" | null>(null);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  useEffect(() => {
    if (!expanded || !isOnline) return;
    const controller = new AbortController();
    void api.getCalendarFeed(controller.signal).then(
      (state) => {
        if (controller.signal.aborted) return;
        setFeed(state);
        const keepIssued = state.active &&
          issuedCreatedAtRef.current !== null &&
          state.createdAt === issuedCreatedAtRef.current;
        if (!keepIssued) {
          issuedCreatedAtRef.current = null;
        }
        setDraft((current) => ({
          active: state.active,
          filters: { ...DEFAULT_CALENDAR_FEED_FILTERS, ...state.filters },
          issuedPath: keepIssued ? current.issuedPath : "",
        }));
        setLoaded(true);
        setError("");
      },
      (err) => {
        if (!controller.signal.aborted) setError(getErrorMessage(err));
      },
    );
    return () => controller.abort();
  }, [expanded, isOnline]);

  function clearFeedback() {
    setError("");
    setNotice("");
  }

  const pending = busy !== "";

  async function toggleFilter(key: keyof CalendarFeedFilters) {
    if (!isOnline || pending) return;
    const locked = draft.active && readOnly;
    if (locked) return;
    const transition = toggleCalendarFeedDraft(draft, key);
    if (!transition.persist) {
      setDraft(transition.state);
      return;
    }
    clearFeedback();
    setBusy(`filter-${key}`);
    const previousFilters = draft.filters;
    setDraft((current) => ({ ...current, filters: transition.state.filters }));
    try {
      const updated = await api.updateCalendarFeed({
        filters: { [key]: transition.state.filters[key] },
      });
      setFeed(updated);
      setDraft((current) => ({
        ...current,
        active: updated.active,
        filters: { ...DEFAULT_CALENDAR_FEED_FILTERS, ...updated.filters },
        issuedPath: current.issuedPath,
      }));
    } catch (err) {
      if (err instanceof ApiError && err.status === 404) {
        setFeed((current) => current
          ? { ...current, active: false, createdAt: null, updatedAt: null }
          : current);
        issuedCreatedAtRef.current = null;
        setDraft((current) => applyCalendarFeedRevoked({ ...current, filters: previousFilters }));
        setConfirm(null);
        setNotice("Подписка была отключена на другом устройстве.");
      } else {
        setDraft((current) => ({ ...current, filters: previousFilters }));
        setError(getErrorMessage(err));
      }
    } finally {
      setBusy("");
    }
  }

  async function connect() {
    if (!isOnline || readOnly || pending) return;
    clearFeedback();
    setBusy("create");
    try {
      const response = await api.createCalendarFeed({ filters: draft.filters });
      setFeed(response);
      issuedCreatedAtRef.current = response.createdAt;
      setDraft((current) => applyCalendarFeedCreated(current, response));
      setNotice("Подписка создана. Добавьте ссылку в календарь — для безопасности она показывается один раз.");
    } catch (err) {
      setError(getErrorMessage(err));
    } finally {
      setBusy("");
    }
  }

  async function rotate() {
    if (!isOnline || readOnly || pending) return;
    clearFeedback();
    setBusy("rotate");
    try {
      const response = await api.createCalendarFeed({ filters: draft.filters });
      setFeed(response);
      issuedCreatedAtRef.current = response.createdAt;
      setDraft((current) => applyCalendarFeedCreated(current, response));
      setConfirm(null);
      setNotice("Ссылка обновлена. Старая ссылка сразу перестала работать.");
    } catch (err) {
      setError(getErrorMessage(err));
    } finally {
      setBusy("");
    }
  }

  async function revoke() {
    if (!isOnline || pending) return;
    clearFeedback();
    setBusy("delete");
    try {
      await api.deleteCalendarFeed();
      setFeed((current) => current
        ? { ...current, active: false, createdAt: null, updatedAt: null }
        : current);
      issuedCreatedAtRef.current = null;
      setDraft((current) => applyCalendarFeedRevoked(current));
      setConfirm(null);
      setNotice("Синхронизация с календарём отключена.");
    } catch (err) {
      setError(getErrorMessage(err));
    } finally {
      setBusy("");
    }
  }

  if (!loaded && !feed) {
    return (
      <div className="mcp-panel automation-panel">
        <p role="status">
          {error ? "" : isOnline ? "Проверяем подписку…" : "Нет интернета. Управлять синхронизацией можно только в сети."}
        </p>
        {error && <div className="sheet-error-box" role="alert">{error}</div>}
      </div>
    );
  }

  const urls = draft.issuedPath ? buildCalendarFeedUrls(window.location.origin, draft.issuedPath) : null;
  const filterLocked = !isOnline || pending || (draft.active && readOnly);

  return (
    <div className="mcp-panel automation-panel">
      <p><strong>Напоминания за 7 и 1 день до события</strong></p>
      {!isOnline && <p role="status">Нет интернета. Управлять синхронизацией можно только в сети.</p>}
      <div className="form-group" aria-busy={busy.startsWith("filter-")}>
        {CALENDAR_FEED_CATEGORIES.map(({ key, label }) => (
          <button
            key={key}
            type="button"
            className="form-cell profile-switch"
            role="switch"
            aria-checked={draft.filters[key]}
            aria-disabled={filterLocked}
            onClick={() => void toggleFilter(key)}
          >
            {label}
            <span aria-hidden="true" />
          </button>
        ))}
      </div>
      {draft.active ? (
        <>
          {urls ? (
            <>
              <a className="sheet-primary-btn calendar-feed-link" href={urls.webcalUrl}>Подписать Apple Calendar</a>
              <CopyField label="Ссылка для Google Calendar" value={urls.httpsUrl} onFeedback={setNotice} />
              <p>Google Calendar: Другие календари → По URL</p>
            </>
          ) : (
            <p role="status">Подписка активна. Ссылка показывается один раз при создании — при необходимости сбросьте её.</p>
          )}
          {confirm === "rotate" ? (
            <div className="mcp-confirm">
              <p>Старая ссылка сразу перестанет работать. Выпустить новую?</p>
              <button type="button" className="odo-save-btn" disabled={pending} onClick={() => {
                setConfirm(null);
                clearFeedback();
              }}>Отмена</button>
              <button type="button" className="odo-save-btn" disabled={pending || !isOnline || readOnly}
                onClick={() => void rotate()}>
                {busy === "rotate" ? "Обновляем…" : "Подтвердить"}
              </button>
            </div>
          ) : confirm === "delete" ? (
            <div className="mcp-confirm">
              <p>Отключить синхронизацию с календарём?</p>
              <button type="button" className="odo-save-btn" disabled={pending} onClick={() => {
                setConfirm(null);
                clearFeedback();
              }}>Отмена</button>
              <button type="button" className="inline-danger-btn" disabled={pending || !isOnline}
                onClick={() => void revoke()}>
                {busy === "delete" ? "Отключаем…" : "Подтвердить отключение"}
              </button>
            </div>
          ) : (
            <div className="inbound-address-actions">
              <button type="button" className="sheet-nav-btn" disabled={pending || !isOnline || readOnly}
                onClick={() => { clearFeedback(); setConfirm("rotate"); }}>
                Сбросить ссылку
              </button>
              <button type="button" className="inline-danger-btn" disabled={pending || !isOnline}
                onClick={() => { clearFeedback(); setConfirm("delete"); }}>
                Отключить
              </button>
            </div>
          )}
          {readOnly && <p>В режиме просмотра можно отключить синхронизацию, но не изменить настройки.</p>}
        </>
      ) : (
        <>
          <p>Подключите календарь, чтобы видеть сроки ТО, страховок и документов, гарантий, сезонного шиномонтажа и уплаты транспортного налога.</p>
          {readOnly ? (
            <p>Подключить календарь можно после восстановления доступа.</p>
          ) : (
            <button type="button" className="odo-save-btn" disabled={!isOnline || readOnly || pending}
              onClick={() => void connect()}>
              {busy === "create" ? "Подключаем…" : "Подключить календарь"}
            </button>
          )}
        </>
      )}
      {notice && <p role="status">{notice}</p>}
      {error && <div role="alert" className="sheet-error-box">{error}</div>}
    </div>
  );
}
