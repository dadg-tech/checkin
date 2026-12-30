import { ProfileSwitch } from "../ui/Switch.tsx";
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
  useDevLoginMutation,
  useSessionQuery,
  useUpdateCalendarFeedMutation,
} from "../lib/queries.ts";
import { isTelegramMiniApp } from "../lib/telegram.ts";
import { Icon } from "../ui/Icon.tsx";
import { LocalLogin } from "./LocalLogin.tsx";
import { SupportLink, TelegramLink } from "./TelegramLink.tsx";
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

function CalendarSignIn({ onSignedIn }: { onSignedIn: () => void }) {
  const { data: session } = useSessionQuery();
  const login = useDevLoginMutation(session?.user ?? undefined);
  const modes = session?.authModes;
  const mini = isTelegramMiniApp() && modes?.telegramMiniApp;
  const bot = session?.botUsername?.replace(/^@/, "");
  const params = new URLSearchParams({ return_to: window.location.pathname, action: "calendar" });
  const dadg = !mini && modes?.dadgId && session?.dadgLinked;
  const telegram = !mini && modes?.telegramOidc;
  const dev = modes?.devBypass && session?.user && session.user.telegramId > 0;
  const signInAvailable = mini || dadg || telegram || modes?.localKey || dev;
  return <div className="grid gap-2">
    <p role="alert" className="sheet-error-box">{t("CalendarFeedSection.signInAgain")}</p>
    {mini && (bot ? <TelegramLink className="sheet-nav-btn" href={"https://t.me/" + encodeURIComponent(bot) + "?startapp=calendar"}>
      {t("AuthScreen.signInWithTelegram")}
    </TelegramLink> : <p>{t("CalendarFeedSection.reopenMiniApp")}</p>)}
    {dadg && <a className="sheet-nav-btn" href={"/api/v1/auth/dadg/login?reauth=1&" + params}>
      {t("AuthScreen.signInWithDadgId")}
    </a>}
    {telegram && <a className="sheet-nav-btn" href={"/api/v1/auth/telegram/login?" + params}>
      {t("AuthScreen.signInWithTelegram")}
    </a>}
    {modes?.localKey && <LocalLogin returnAction="calendar" />}
    {dev &&
      <button type="button" className="sheet-nav-btn" disabled={login.isPending}
        onClick={() => login.mutate(undefined, { onSuccess: onSignedIn })}>{t("AuthScreen.localSignInDev")}</button>}
    {session && !signInAvailable && <>
      <p>{t("R5Account.calendarRecovery")}</p>
      <SupportLink source="profile" />
    </>}
    {login.error && <p role="alert">{getErrorMessage(login.error)}</p>}
  </div>;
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
      {!props.initiallyOpen && <div className="form-group">
        <button
          type="button"
          className="disclosure-btn mcp-toggle"
          aria-expanded={expanded}
          aria-controls={panelId}
          onClick={() => setExpanded(!expanded)}
        >
          {t("CalendarFeedSection.calendarSync")}
          <span className="chevron" aria-hidden="true"><Icon name="next" size={12} weight="bold" /></span>
        </button>
      </div>}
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
  const [needsLogin, setNeedsLogin] = useState(false);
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

  async function connect(replace = false) {
    if (!isOnline || readOnly || pending || needsLogin) return;
    clearFeedback();
    setBusy(replace ? "rotate" : "create");
    try {
      const response = await createFeed.mutateAsync(
        { filters: draft.filters },
        { onSuccess: (created) => { issuedCreatedAtRef.current = created.createdAt; } },
      );
      setFeed(response);
      setDraft((current) => applyCalendarFeedCreated(current, response));
      setConfirm(null);
      setNotice(replace ? t("CalendarFeedSection.linkReplacedTheOldLinkNoLongerWorks")
        : t("CalendarFeedSection.subscriptionCreatedAddTheLinkToYourCalendar"));
    } catch (err) {
      if (err instanceof ApiError && err.code === "reauth_required") {
        setConfirm(null);
        setNeedsLogin(true);
      } else setError(calendarError(err));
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

  const loadError = isOnline && feedQuery.isError && <div className="sheet-error-box" role="alert">
    <span>{t("CalendarFeedSection.loadFailed")}</span>
    <button type="button" className="sheet-retry-btn min-h-tap shrink-0" disabled={feedQuery.isFetching || pending}
      onClick={() => void feedQuery.refetch()}>{t("App.retry")}</button>
  </div>;
  if (!loaded && !feed) {
    return (
      <div className="mcp-panel automation-panel">
        {loadError || <p role="status">
          {isOnline ? t("CalendarFeedSection.checkingSubscription") : t("CalendarFeedSection.youAreOfflineReconnectToManageCalendarSync")}
        </p>}
      </div>
    );
  }

  const urls = draft.issuedPath ? buildCalendarFeedUrls(window.location.origin, draft.issuedPath) : null;
  const filterLocked = !isOnline || pending || (draft.active && readOnly);

  return (
    <div className="mcp-panel automation-panel">
      {!isOnline && <p role="status">{t("CalendarFeedSection.youAreOfflineReconnectToManageCalendarSync")}</p>}
      {loadError}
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
              <button type="button" className="odo-save-btn min-h-tap shrink-0" disabled={pending} onClick={() => {
                setConfirm(null);
                clearFeedback();
              }}>{t("CalendarFeedSection.cancel")}</button>
              <button type="button" className="odo-save-btn min-h-tap shrink-0" disabled={pending || !isOnline || readOnly}
                onClick={() => void connect(true)}>
                {busy === "rotate" ? t("CalendarFeedSection.replacing") : t("CalendarFeedSection.confirmReplacement")}
              </button>
            </div>
          ) : confirm === "delete" ? (
            <div className="mcp-confirm">
              <p>{t("CalendarFeedSection.turnOffCalendarSync")}</p>
              <button type="button" className="odo-save-btn min-h-tap shrink-0" disabled={pending} onClick={() => {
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
              <button type="button" className="sheet-nav-btn" disabled={pending || !isOnline || readOnly || needsLogin}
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
      ) : readOnly ? (
        <p>{t("CalendarFeedSection.restoreWriteAccessToConnectACalendar")}</p>
      ) : (
        <button type="button" className="sheet-primary-btn calendar-feed-connect" disabled={!isOnline || pending || needsLogin}
          onClick={() => void connect()}>
          {busy === "create" ? t("CalendarFeedSection.connecting") : t("CalendarFeedSection.connectCalendar")}
        </button>
      )}
      {needsLogin && isOnline && !readOnly && <CalendarSignIn onSignedIn={() => setNeedsLogin(false)} />}
      {notice && <p role="status">{notice}</p>}
      {error && <div role="alert" className="sheet-error-box">{error}</div>}
      <p>{t("CalendarFeedSection.reminders7DaysAnd1DayBeforeEach")}</p>
      <details>
        <summary>{t("CalendarFeedSection.chooseEvents")}</summary>
        <div className="form-group" aria-busy={busy.startsWith("filter-")}>
          {CALENDAR_FEED_CATEGORIES.map(({ key, label }) => (
            <ProfileSwitch key={key}
              checked={draft.filters[key]}
              locked={filterLocked}
              onChange={() => void toggleFilter(key)}
            >
              {label}
            </ProfileSwitch>
          ))}
        </div>
      </details>
    </div>
  );
}
