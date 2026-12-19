import { language, t } from "../lib/i18n.ts";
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

function calendarError(error: unknown): string {
  if (language === "ru") return getErrorMessage(error);
  if (error instanceof ApiError) {
    if (error.status === 401 || error.code === "reauth_required") return "Sign in again to manage your calendar subscription.";
    if (error.status === 403) return "Check your garage access before changing calendar sync.";
    if (error.status === 429) return "Too many requests. Wait a moment and try again.";
  }
  return "Could not confirm calendar settings. Check your connection and reopen calendar sync.";
}

interface CalendarFeedSectionProps {
  isOnline: boolean;
  readOnly: boolean;
}

export function CalendarFeedSection(props: CalendarFeedSectionProps) {
  const panelId = useId();
  const [expanded, setExpanded] = useState(false);
  return (
    <section className="profile-notifications" aria-label={t("Синхронизация с календарём", "Calendar sync")}>
      <div className="form-group">
        <button
          type="button"
          className="disclosure-btn mcp-toggle"
          aria-expanded={expanded}
          aria-controls={panelId}
          onClick={() => setExpanded(!expanded)}
        >
          {t("Синхронизация с календарём", "Calendar sync")}
          <span className="chevron" aria-hidden="true"><ChevronRightIcon /></span>
        </button>
      </div>
      <p className="sheet-section-note">{t("ТО, страховки, гарантии, шиномонтаж и налог в Apple Calendar и Google Calendar", "See maintenance, insurance, warranties, tire changes and tax deadlines in Apple Calendar or Google Calendar.")}</p>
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
        if (!controller.signal.aborted) setError(calendarError(err));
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
        setNotice(t("Подписка была отключена на другом устройстве.", "Calendar sync was turned off on another device."));
      } else {
        setDraft((current) => ({ ...current, filters: previousFilters }));
        setError(calendarError(err));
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
      setNotice(t("Подписка создана. Добавьте ссылку в календарь — для безопасности она показывается один раз.", "Subscription created. Add the link to your calendar now. It is shown only once."));
    } catch (err) {
      setError(calendarError(err));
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
      setNotice(t("Ссылка обновлена. Старая ссылка сразу перестала работать.", "Link replaced. The old link no longer works."));
    } catch (err) {
      setError(calendarError(err));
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
      setNotice(t("Синхронизация с календарём отключена.", "Calendar sync is off."));
    } catch (err) {
      setError(calendarError(err));
    } finally {
      setBusy("");
    }
  }

  if (!loaded && !feed) {
    return (
      <div className="mcp-panel automation-panel">
        <p role="status">
          {error ? "" : isOnline ? t("Проверяем подписку…", "Checking subscription…") : t("Нет интернета. Управлять синхронизацией можно только в сети.", "You are offline. Reconnect to manage calendar sync.")}
        </p>
        {error && <div className="sheet-error-box" role="alert">{error}</div>}
      </div>
    );
  }

  const urls = draft.issuedPath ? buildCalendarFeedUrls(window.location.origin, draft.issuedPath) : null;
  const filterLocked = !isOnline || pending || (draft.active && readOnly);

  return (
    <div className="mcp-panel automation-panel">
      <p><strong>{t("Напоминания за 7 и 1 день до события", "Reminders 7 days and 1 day before each event")}</strong></p>
      {!isOnline && <p role="status">{t("Нет интернета. Управлять синхронизацией можно только в сети.", "You are offline. Reconnect to manage calendar sync.")}</p>}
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
              <a className="sheet-primary-btn calendar-feed-link" href={urls.webcalUrl}>{t("Подписать Apple Calendar", "Subscribe in Apple Calendar")}</a>
              <CopyField label={t("Ссылка для Google Calendar", "Google Calendar link")} value={urls.httpsUrl} onFeedback={setNotice} />
              <p>{t("Google Calendar: Другие календари → По URL", "Google Calendar: Other calendars → From URL")}</p>
            </>
          ) : (
            <p role="status">{t("Подписка активна. Ссылка показывается один раз при создании — при необходимости сбросьте её.", "Calendar sync is on. The link is shown only once. Replace it if you need a new one.")}</p>
          )}
          {confirm === "rotate" ? (
            <div className="mcp-confirm">
              <p>{t("Старая ссылка сразу перестанет работать. Выпустить новую?", "The old link will stop working immediately. Create a new one?")}</p>
              <button type="button" className="odo-save-btn" disabled={pending} onClick={() => {
                setConfirm(null);
                clearFeedback();
              }}>{t("Отмена", "Cancel")}</button>
              <button type="button" className="odo-save-btn" disabled={pending || !isOnline || readOnly}
                onClick={() => void rotate()}>
                {busy === "rotate" ? t("Обновляем…", "Replacing…") : t("Подтвердить", "Confirm replacement")}
              </button>
            </div>
          ) : confirm === "delete" ? (
            <div className="mcp-confirm">
              <p>{t("Отключить синхронизацию с календарём?", "Turn off calendar sync?")}</p>
              <button type="button" className="odo-save-btn" disabled={pending} onClick={() => {
                setConfirm(null);
                clearFeedback();
              }}>{t("Отмена", "Cancel")}</button>
              <button type="button" className="inline-danger-btn" disabled={pending || !isOnline}
                onClick={() => void revoke()}>
                {busy === "delete" ? t("Отключаем…", "Disconnecting…") : t("Подтвердить отключение", "Confirm disconnection")}
              </button>
            </div>
          ) : (
            <div className="inbound-address-actions">
              <button type="button" className="sheet-nav-btn" disabled={pending || !isOnline || readOnly}
                onClick={() => { clearFeedback(); setConfirm("rotate"); }}>
                {t("Сбросить ссылку", "Replace link")}
              </button>
              <button type="button" className="inline-danger-btn" disabled={pending || !isOnline}
                onClick={() => { clearFeedback(); setConfirm("delete"); }}>
                {t("Отключить", "Disconnect")}
              </button>
            </div>
          )}
          {readOnly && <p>{t("В режиме просмотра можно отключить синхронизацию, но не изменить настройки.", "In read-only mode you can disconnect the calendar but cannot change its settings.")}</p>}
        </>
      ) : (
        <>
          <p>{t("Подключите календарь, чтобы видеть сроки ТО, страховок и документов, гарантий, сезонного шиномонтажа и уплаты транспортного налога.", "Connect your calendar to see service dates, expiring insurance, documents and warranties, seasonal tire changes and vehicle tax deadlines.")}</p>
          {readOnly ? (
            <p>{t("Подключить календарь можно после восстановления доступа.", "Restore write access to connect a calendar.")}</p>
          ) : (
            <button type="button" className="odo-save-btn" disabled={!isOnline || readOnly || pending}
              onClick={() => void connect()}>
              {busy === "create" ? t("Подключаем…", "Connecting…") : t("Подключить календарь", "Connect calendar")}
            </button>
          )}
        </>
      )}
      {notice && <p role="status">{notice}</p>}
      {error && <div role="alert" className="sheet-error-box">{error}</div>}
    </div>
  );
}
