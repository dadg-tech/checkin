import { language, t } from "../lib/i18n.ts";
import { useEffect, useId, useRef, useState } from "react";
import type { CalendarFeedFilters, CalendarFeedState } from "@shared/types";
import { ApiError, getErrorMessage } from "../lib/api.ts";
import {
  applyCalendarFeedCreated,
  applyCalendarFeedRevoked,
  buildCalendarFeedUrls,
  CALENDAR_FEED_CATEGORIES,
  DEFAULT_CALENDAR_FEED_FILTERS,
  toggleCalendarFeedDraft,
  type CalendarFeedDraftState,
} from "../lib/calendar-feed.ts";
import {
  useCalendarFeedQuery,
  useCreateCalendarFeedMutation,
  useDeleteCalendarFeedMutation,
  useUpdateCalendarFeedMutation,
} from "../lib/queries.ts";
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
  initiallyOpen?: boolean;
  isOnline: boolean;
  readOnly: boolean;
}

export function CalendarFeedSection(props: CalendarFeedSectionProps) {
  const panelId = useId();
  const [expanded, setExpanded] = useState(props.initiallyOpen ?? false);
  return (
    <section className="profile-notifications" aria-label={t("CalendarFeedSection.calendarSync")}>
      <div className="form-group">
        <button
          type="button"
          className="disclosure-btn mcp-toggle"
          aria-expanded={expanded}
          aria-controls={panelId}
          onClick={() => setExpanded(!expanded)}
        >
          {t("CalendarFeedSection.calendarSync")}
          <span className="chevron" aria-hidden="true"><ChevronRightIcon /></span>
        </button>
      </div>
      <p className="sheet-section-note">{t("CalendarFeedSection.seeMaintenanceInsuranceWarrantiesTireChangesAndTax")}</p>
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
  const feedQuery = useCalendarFeedQuery(expanded && isOnline);
  const createFeed = useCreateCalendarFeedMutation();
  const updateFeed = useUpdateCalendarFeedMutation();
  const deleteFeed = useDeleteCalendarFeedMutation();

  useEffect(() => {
    if (!expanded || !isOnline) return;
    const state = feedQuery.data;
    if (!state) return;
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
  }, [expanded, isOnline, feedQuery.data, feedQuery.dataUpdatedAt]);

  useEffect(() => {
    if (!expanded || !isOnline) return;
    if (feedQuery.error) setError(calendarError(feedQuery.error));
  }, [expanded, isOnline, feedQuery.error]);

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
      const updated = await updateFeed.mutateAsync({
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
        setNotice(t("CalendarFeedSection.calendarSyncWasTurnedOffOnAnotherDevice"));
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
      const response = await createFeed.mutateAsync(
        { filters: draft.filters },
        { onSuccess: (created) => { issuedCreatedAtRef.current = created.createdAt; } },
      );
      setFeed(response);
      setDraft((current) => applyCalendarFeedCreated(current, response));
      setNotice(t("CalendarFeedSection.subscriptionCreatedAddTheLinkToYourCalendar"));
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
      const response = await createFeed.mutateAsync(
        { filters: draft.filters },
        { onSuccess: (created) => { issuedCreatedAtRef.current = created.createdAt; } },
      );
      setFeed(response);
      setDraft((current) => applyCalendarFeedCreated(current, response));
      setConfirm(null);
      setNotice(t("CalendarFeedSection.linkReplacedTheOldLinkNoLongerWorks"));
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
      await deleteFeed.mutateAsync();
      setFeed((current) => current
        ? { ...current, active: false, createdAt: null, updatedAt: null }
        : current);
      issuedCreatedAtRef.current = null;
      setDraft((current) => applyCalendarFeedRevoked(current));
      setConfirm(null);
      setNotice(t("CalendarFeedSection.calendarSyncIsOff"));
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
          {error ? "" : isOnline ? t("CalendarFeedSection.checkingSubscription") : t("CalendarFeedSection.youAreOfflineReconnectToManageCalendarSync")}
        </p>
        {error && <div className="sheet-error-box" role="alert">{error}</div>}
      </div>
    );
  }

  const urls = draft.issuedPath ? buildCalendarFeedUrls(window.location.origin, draft.issuedPath) : null;
  const filterLocked = !isOnline || pending || (draft.active && readOnly);

  return (
    <div className="mcp-panel automation-panel">
      <p><strong>{t("CalendarFeedSection.reminders7DaysAnd1DayBeforeEach")}</strong></p>
      {!isOnline && <p role="status">{t("CalendarFeedSection.youAreOfflineReconnectToManageCalendarSync")}</p>}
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
              <a className="sheet-primary-btn calendar-feed-link" href={urls.webcalUrl}>{t("CalendarFeedSection.subscribeInAppleCalendar")}</a>
              <CopyField label={t("CalendarFeedSection.googleCalendarLink")} value={urls.httpsUrl} onFeedback={setNotice} />
              <p>{t("CalendarFeedSection.googleCalendarOtherCalendarsFromURL")}</p>
            </>
          ) : (
            <p role="status">{t("CalendarFeedSection.calendarSyncIsOnTheLinkIsShown")}</p>
          )}
          {confirm === "rotate" ? (
            <div className="mcp-confirm">
              <p>{t("CalendarFeedSection.theOldLinkWillStopWorkingImmediatelyCreate")}</p>
              <button type="button" className="odo-save-btn" disabled={pending} onClick={() => {
                setConfirm(null);
                clearFeedback();
              }}>{t("CalendarFeedSection.cancel")}</button>
              <button type="button" className="odo-save-btn" disabled={pending || !isOnline || readOnly}
                onClick={() => void rotate()}>
                {busy === "rotate" ? t("CalendarFeedSection.replacing") : t("CalendarFeedSection.confirmReplacement")}
              </button>
            </div>
          ) : confirm === "delete" ? (
            <div className="mcp-confirm">
              <p>{t("CalendarFeedSection.turnOffCalendarSync")}</p>
              <button type="button" className="odo-save-btn" disabled={pending} onClick={() => {
                setConfirm(null);
                clearFeedback();
              }}>{t("CalendarFeedSection.cancel")}</button>
              <button type="button" className="inline-danger-btn" disabled={pending || !isOnline}
                onClick={() => void revoke()}>
                {busy === "delete" ? t("CalendarFeedSection.disconnecting") : t("CalendarFeedSection.confirmDisconnection")}
              </button>
            </div>
          ) : (
            <div className="inbound-address-actions">
              <button type="button" className="sheet-nav-btn" disabled={pending || !isOnline || readOnly}
                onClick={() => { clearFeedback(); setConfirm("rotate"); }}>
                {t("CalendarFeedSection.replaceLink")}
              </button>
              <button type="button" className="inline-danger-btn" disabled={pending || !isOnline}
                onClick={() => { clearFeedback(); setConfirm("delete"); }}>
                {t("CalendarFeedSection.disconnect")}
              </button>
            </div>
          )}
          {readOnly && <p>{t("CalendarFeedSection.inReadOnlyModeYouCanDisconnectThe")}</p>}
        </>
      ) : (
        <>
          <p>{t("CalendarFeedSection.connectYourCalendarToSeeServiceDatesExpiring")}</p>
          {readOnly ? (
            <p>{t("CalendarFeedSection.restoreWriteAccessToConnectACalendar")}</p>
          ) : (
            <button type="button" className="odo-save-btn" disabled={!isOnline || readOnly || pending}
              onClick={() => void connect()}>
              {busy === "create" ? t("CalendarFeedSection.connecting") : t("CalendarFeedSection.connectCalendar")}
            </button>
          )}
        </>
      )}
      {notice && <p role="status">{notice}</p>}
      {error && <div role="alert" className="sheet-error-box">{error}</div>}
    </div>
  );
}
