import "../styles/records.css";
import "../styles/secondary.css";
import { Select } from "../ui/Select.tsx";
import { ProfileSwitch } from "../ui/Switch.tsx";
import { t } from "../lib/i18n.ts";
import { LanguageSwitch } from "./LanguageSwitch.tsx";
import { ProfileDrafts, useProfileClose } from "./ProfileDrafts.ts";
import { useOfflineQueue } from "../lib/offline-queue-context.tsx";
import { useAppInfo } from "../lib/app-info.ts";
import { weatherCities } from "@shared/weather-cities";
import { lazy, Suspense, useEffect, useId, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import type { CarOption, SessionAccess, User } from "@shared/types";
import { api, getErrorMessage } from "../lib/api.ts";
import { getTelegramWebApp, isTelegramMiniApp } from "../lib/telegram.ts";
import { draftConsent, observeExpenseDrafts, setDraftConsent } from "../lib/expense-drafts.ts";
import { accountReadOnly } from "../lib/garage-access.tsx";
import { useLogoutMutation, useUpdateNotificationsMutation } from "../lib/queries.ts";
import { LazyPanel } from "./ChunkBoundary.tsx";
import { Sheet } from "../ui/Sheet.tsx";
import { Icon } from "../ui/Icon.tsx";
import { SupportLink, TelegramLink } from "./TelegramLink.tsx";
import "./UserProfile.css";

const loadBillingSection = () => import("./BillingSection.tsx").then(m => ({ default: m.BillingSection }));
const loadRegionalSettings = () => import("./RegionalSettings.tsx").then(m => ({ default: m.RegionalSettings }));
const WebhookSection = lazy(() => import("./WebhookSection.tsx"));
const AutomationAccessSection = lazy(() =>
  import("./AutomationAccessSection.tsx").then((m) => ({ default: m.AutomationAccessSection })),
);
const InboundEmailSection = lazy(() =>
  import("./InboundEmailSection.tsx").then((m) => ({ default: m.InboundEmailSection })),
);
const InviteSection = lazy(() =>
  import("./InviteSection.tsx").then((m) => ({ default: m.InviteSection })),
);
const FamilyAccessSection = lazy(() =>
  import("./FamilyAccessSection.tsx").then((m) => ({ default: m.FamilyAccessSection })),
);
const McpAccessSection = lazy(() =>
  import("./McpAccessSection.tsx").then((m) => ({ default: m.McpAccessSection })),
);
const CalendarFeedSection = lazy(() =>
  import("./CalendarFeedSection.tsx").then((m) => ({ default: m.CalendarFeedSection })),
);
const NotificationChannelsSection = lazy(() =>
  import("./NotificationChannelsSection.tsx").then((m) => ({ default: m.NotificationChannelsSection })),
);

const switches = [
  ["weatherAlerts", t("UserProfile.weatherReminders5C15C")],
  ["dueSoon", t("UserProfile.upcomingDeadlines")],
  ["overdue", t("UserProfile.overdueTasks")],
  ["missedFuel", t("UserProfile.missedFillUps")],
  ["monthlyReport", t("UserProfile.monthlyReport")],
  ["weeklyDigest", t("UserProfile.sundayGarageDigest")],
  ["recommendations", t("UserProfile.personalRecommendations")],
  ["aiInsights", t("UserProfile.aiInsightsInReports")],
] as const;

export function ProfileAvatar({ user }: { user: User }) {
  const initials = user.displayName.trim().split(/\s+/, 2)
    .map((word) => Array.from(word)[0]).join("").toUpperCase();

  return (
    <span aria-hidden="true"
      className="profile-avatar relative inline-grid aspect-square w-[clamp(52px,15vw,64px)] flex-none place-items-center overflow-hidden rounded-full bg-(--accent-soft) text-content text-[length:min(var(--text-title),24px)] leading-none tracking-(--tracking-title) [font-weight:var(--weight-bold)] shadow-[inset_0_0_0_1px_var(--line)]">
      {initials || (
        <Icon name="person" size="60%" />
      )}
      {user.avatarUrl && (
        <img
          className="absolute inset-0 size-full object-cover"
          key={user.avatarUrl}
          src={user.avatarUrl}
          referrerPolicy="no-referrer"
          alt=""
          onError={(event) => { event.currentTarget.hidden = true; }}
        />
      )}
    </span>
  );
}

export type ProfileSection = "garage" | "family" | "invite" | "reminders" | "language" | "region" | "calendar" | "mail" | "shortcuts" | "mcp" | "security" | "subscription";

interface UserProfileProps {
  section?: ProfileSection;
  aiInsightsAvailable?: boolean;
  user: User;
  access?: SessionAccess;
  onOpenAdmin?: () => void;
  adminButtonRef?: (button: HTMLButtonElement | null) => void;
  onClose?: () => void;
  isOnline: boolean;
  invitationsEnabled: boolean;
  dadgIdEnabled?: boolean;
  dadgLinked?: boolean;
  billingEnabled?: boolean;
  activeCar: CarOption | null;
  cars: CarOption[];
  onSelectCar: (id: number) => void;
  onLoggedOut: () => void;
  children: ReactNode;
}

export function UserProfile(props: UserProfileProps) {
  const { onClose } = props;
  const content = <ProfileContent key={props.user.id} {...props} />;
  if (!onClose || props.section) return content;
  return <ProfileSheet key={props.user.id} onClose={onClose}>{content}</ProfileSheet>;
}

function ProfileSheet({ onClose, children }: { onClose: () => void; children: ReactNode }) {
  const { register, requestClose, discardDialog } = useProfileClose(onClose, true);
  return (
    <Sheet
      open
      title={t("UserProfile.profile")}
      formLayout
      focusOnOpen
      onClose={requestClose}
      bottomAction={<button type="button" className="sheet-primary-btn" onClick={requestClose}>{t("UserProfile.done")}</button>}
    >
      <ProfileDrafts.Provider value={register}>{children}</ProfileDrafts.Provider>
      {discardDialog}
    </Sheet>
  );
}

function accessLabel(access: SessionAccess | undefined) {
  if (access?.source === "owner") return t("UserProfile.owner");
  if (access?.source === "whitelist") return t("UserProfile.permanentAccess");
  switch (access?.status) {
    case "club_member":
      return t("UserProfile.subscription");
    case "invited_guest":
      return t("UserProfile.invitation");
    case "read_only":
      return t("UserProfile.readOnly");
    default:
      return t("UserProfile.account");
  }
}

export function ExpenseDraftPreference({ userId }: { userId: number }) {
  const enabled = useSyncExternalStore(observeExpenseDrafts, () => draftConsent(userId));
  const [failed, setFailed] = useState(false);
  return (
    <section className="profile-notifications" aria-labelledby="expense-drafts-heading">
      <h3 className="form-group-label" id="expense-drafts-heading">{t("UserProfile.expenseDrafts")}</h3>
      <div className="form-group">
        <ProfileSwitch
          checked={enabled === true} locked={enabled === null} describedBy="expense-drafts-note"
          onChange={next => setFailed(!setDraftConsent(userId, next))}>
          {t("UserProfile.saveUnfinishedExpensesOnThisDeviceFor30")}
        </ProfileSwitch>
      </div>
      <p className="sheet-section-note" id="expense-drafts-note" role="status">
        {enabled === null || failed ? t("UserProfile.deviceStorageUnavailableSettingUnchanged")
          : t("UserProfile.filesAndNotesAreExcludedAFuelGrade")}
      </p>
    </section>
  );
}

function ProfileGroup({ title, children }: { title: string; children: ReactNode }) {
  const id = useId();
  return (
    <section className="profile-group grid grid-cols-1 content-start gap-2" aria-labelledby={id}>
      <h2 className="form-group-label" id={id}>{title}</h2>
      {children}
    </section>
  );
}

function ProfileContent({ section, user, access, aiInsightsAvailable, onOpenAdmin, adminButtonRef, isOnline, invitationsEnabled, dadgIdEnabled, dadgLinked, billingEnabled, activeCar, cars, onSelectCar, onLoggedOut, onClose, children }:
  UserProfileProps) {
  const update = useUpdateNotificationsMutation(user.id);
  const logout = useLogoutMutation(onLoggedOut);
  const { hasUnsent } = useOfflineQueue();
  const [checking, setChecking] = useState(false);
  const [confirmLogout, setConfirmLogout] = useState<{ scope: "here" | "all"; unsent: boolean } | null>(null);
  const cancelLogout = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (confirmLogout) cancelLogout.current?.focus();
  }, [confirmLogout]);
  const [dadgLinking, setDadgLinking] = useState(false);
  const [dadgLinkError, setDadgLinkError] = useState<string | null>(null);
  const [dadgHandoffUrl, setDadgHandoffUrl] = useState<string | null>(null);
  const inMiniApp = isTelegramMiniApp();
  useEffect(() => {
    if (dadgLinked) setDadgHandoffUrl(null);
  }, [dadgLinked]);
  async function linkDADG() {
    if (dadgLinking) return;
    setDadgLinkError(null);
    setDadgLinking(true);
    try {
      if (inMiniApp) {
        const result = await api.startDadgLink(window.location.pathname, true);
        setDadgHandoffUrl(result.url);
        const telegram = getTelegramWebApp();
        if (typeof telegram?.openLink === "function") {
          telegram.openLink(result.url);
        } else {
          window.open(result.url, "_blank", "noopener,noreferrer");
        }
        setDadgLinking(false);
        return;
      }
      const result = await api.startDadgLink(window.location.pathname);
      window.location.assign(result.url);
    } catch (error) {
      setDadgLinkError(getErrorMessage(error));
      setDadgLinking(false);
    }
  }
  async function requestLogout(scope: "here" | "all") {
    if (checking || logout.isPending) return;
    setChecking(true);
    // Another tab may have queued writes without a BroadcastChannel notification.
    const unsent = await hasUnsent().catch(() => true);
    setChecking(false);
    if ((unsent && !confirmLogout?.unsent) || (scope === "all" && !confirmLogout)) {
      setConfirmLogout({ scope, unsent });
    } else {
      logout.mutate(scope === "all" ? "all" : undefined);
    }
  }
  const readOnly = accountReadOnly(access);
  const canInviteFriends = invitationsEnabled && !readOnly && (access?.source === "owner" || access?.source === "channel");
  const locked = readOnly || !isOnline || update.isPending;
  const { notifications } = user;
  const cityCode = user.cityCode ?? "";
  const needsCity = !locked && notifications?.weatherAlerts === false && !cityCode;
  const advancedPanelId = useId();
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [advancedMounted, setAdvancedMounted] = useState(false);
  const communityUrl = useAppInfo()?.communityUrl;
  const show = (name: ProfileSection) => !section || section === name;

  return (
    <div className="profile-content @container grid grid-cols-1 gap-5 wrap-anywhere">
      {!onClose && show("garage") && children}
      {show("security") && <div className="profile-identity flex items-center gap-3 px-1 text-[length:var(--text-meta)] text-secondary">
        <ProfileAvatar user={user} />
        <div>
          <h2 dir="auto" className="m-0 mb-1! text-[length:var(--text-title)] leading-(--leading-tight) tracking-(--tracking-title) text-content text-balance!">{user.displayName.trim() || t("UserProfile.telegramAccount")}</h2>
          <div className="profile-account flex flex-wrap items-center gap-x-3 gap-y-0.5">
            <strong className="text-content [font-weight:var(--weight-semibold)]"><span className="sr-only">{t("UserProfile.access")} </span>{accessLabel(access)}</strong>
            {onOpenAdmin && <span>{t("UserProfile.administrator")}</span>}
            <span className="tnum">Telegram ID {user.telegramId}</span>
            <span className="tnum">{t("HistorySelection.accountNumber")} {user.id}</span>
          </div>
        </div>
      </div>}

      {onClose && show("garage") && children}
      {(show("family") || section === "invite") && <section className="profile-access grid grid-cols-1 content-start gap-2">
        {!section && <h2 className="form-group-label">{t("UserProfile.garageAccess")}</h2>}
        <Suspense fallback={<div className="sheet-section-note" role="status">{t("UserProfile.loadingAccess")}</div>}>
          {show("family") && <FamilyAccessSection
            key={`${user.id}:${activeCar?.id}`}
            initiallyOpen={section === "family"}
            userId={user.id}
            cars={cars}
            onSelectCar={onSelectCar}
            activeCarId={activeCar?.id}
            invitationsEnabled={invitationsEnabled}
            canInvite={!readOnly}
            isOnline={isOnline}
          />}
          {canInviteFriends && show("invite") && <InviteSection userId={user.id} isOnline={isOnline} />}
        </Suspense>
      </section>}
      {(show("reminders") || section === "calendar") && <ProfileGroup title={t("UserProfile.reminders")}>
        {show("reminders") && <section className="profile-notifications" aria-labelledby="notifications-heading">
          <h3 className="form-group-label" id="notifications-heading">{t("UserProfile.notificationTypes")}</h3>
          {notifications ? (
            <div className="form-group" aria-busy={update.isPending}>
              {typeof notifications.weatherAlerts === "boolean" && (
                <Select label={t("UserProfile.forecastCity")} value={cityCode} disabled={locked}
                  onChange={cityCode => update.mutate({ cityCode })}
                  items={[{ value: "", label: t("UserProfile.none") },
                    ...weatherCities.map(([code]) => ({ value: code, label: t(`weatherCity.${code}`) }))]} />
              )}
              {needsCity && <p id="weather-city-first" className="sheet-section-note">{t("UserProfile.weatherCityFirst")}</p>}
              {switches.map(([key, label]) => typeof notifications[key] === "boolean" && (key !== "aiInsights" || aiInsightsAvailable) && (
                <ProfileSwitch key={key}
                  checked={notifications[key]}
                  locked={locked || (key === "weatherAlerts" && needsCity)}
                  describedBy={locked ? "notification-status" : key === "weatherAlerts" && needsCity ? "weather-city-first" : undefined}
                  onChange={next => update.mutate({ [key]: next })}
                >
                  {label}
                </ProfileSwitch>
              ))}
            </div>
          ) : null}
          {typeof notifications?.monthlyReport === "boolean" && (
            <p className="sheet-section-note">{t("UserProfile.monthlyReportNote")}</p>
          )}
          {typeof notifications?.recommendations === "boolean" && (
            <p className="sheet-section-note">{t("UserProfile.personalRecommendationsNote")}</p>
          )}
          {aiInsightsAvailable && <p className="sheet-section-note">{t("UserProfile.whenEnabledAIReceivesSpendingTotalsUpcomingService")}</p>}
          <p className="sheet-section-note" role="status" id="notification-status">
            {!notifications ? t("UserProfile.settingsUnavailable")
              : readOnly ? t("UserProfile.theseSettingsAreUnavailableInReadOnlyMode")
              : !isOnline ? t("UserProfile.connectToChangeSettings")
              : update.isPending ? t("UserProfile.saving")
              : update.isSuccess ? t("UserProfile.settingsSaved")
              : t("UserProfile.appliesToAllActiveCars")}
          </p>
          {update.error && <div className="sheet-error-box" role="alert">{getErrorMessage(update.error)}</div>}
        </section>}
        {show("reminders") && <Suspense fallback={<div className="sheet-section-note" role="status">{t("UserProfile.loadingNotifications")}</div>}>
          <NotificationChannelsSection userId={user.id} isOnline={isOnline} readOnly={readOnly}
            topicCount={notifications && switches.filter(([key]) => key !== "aiInsights" && notifications[key]).length} />
        </Suspense>}
        {show("calendar") && <Suspense fallback={<div className="sheet-section-note" role="status">{t("UserProfile.loadingCalendar")}</div>}>
          <CalendarFeedSection isOnline={isOnline} readOnly={readOnly} initiallyOpen={!!section} />
        </Suspense>}
      </ProfileGroup>}
      {(show("language") || section === "region") && <ProfileGroup title={t("UserProfile.deviceSettings")}>
        <div className="form-group profile-actions">
          {show("language") && <LanguageSwitch className="disclosure-btn" />}
          {show("region") && <LazyPanel
            load={loadRegionalSettings}
            componentProps={{ initiallyOpen: section === "region" }}
            loading={<div className="sheet-section-note" role="status">{t("App.loading")}</div>}
            errorMessage={t("UserProfile.couldNotLoadRegionalSettings")}
          />}
        </div>
        {!section && <ExpenseDraftPreference userId={user.id} />}
      </ProfileGroup>}
      {(show("mcp") || show("shortcuts") || section === "mail") && <ProfileGroup title={t("UserProfile.integrations")}>
        <div className="profile-integrations">
          {!section && <><div className="form-group">
            <button
              type="button"
              className="disclosure-btn mcp-toggle"
              aria-expanded={advancedOpen}
              aria-controls={advancedPanelId}
              onClick={() => { setAdvancedOpen(!advancedOpen); setAdvancedMounted(true); }}
            >
              {t("UserProfile.advanced")}
              <span className="chevron" aria-hidden="true"><Icon name="next" size={12} weight="bold" /></span>
            </button>
          </div>
          <p className="sheet-section-note">{t("UserProfile.chatAssistantsIPhoneShortcutsAppleWatchAndSmart")}</p>
          </>}
          <div id={advancedPanelId} hidden={!section && !advancedOpen} className="profile-integrations">
            {(section || advancedMounted) && (
              <Suspense fallback={<div className="sheet-section-note" role="status">{t("UserProfile.loadingConnectionSettings")}</div>}>
                {show("shortcuts") && activeCar?.accessRole === "owner" && (
                  <AutomationAccessSection
                    key={`${user.id}:${activeCar.id}`}
                    initiallyOpen={section === "shortcuts"}
                    car={activeCar}
                    isOnline={isOnline}
                    readOnly={readOnly || !activeCar.writesAllowed}
                  />
                )}
                {show("mail") && activeCar?.accessRole === "owner" && (
                  <InboundEmailSection initiallyOpen={!!section}
                    key={`inbound:${user.id}:${activeCar.id}`}
                    car={activeCar}
                    isOnline={isOnline}
                    readOnly={readOnly || !activeCar.writesAllowed}
                  />
                )}
                {show("mcp") && <McpAccessSection initiallyOpen={section === "mcp"} isOnline={isOnline} readOnly={readOnly} />}
                {show("mcp") && <WebhookSection initiallyOpen={section === "mcp"} key={user.id} userId={user.id} cars={cars} isOnline={isOnline} readOnly={readOnly} />}
              </Suspense>
            )}
          </div>
        </div>
      </ProfileGroup>}
      {billingEnabled && show("subscription") && <ProfileGroup title={t("More.subscription")}>
        <LazyPanel
          load={loadBillingSection}
          componentProps={{ isOnline }}
          loading={<div className="sheet-section-note" role="status">{t("App.loading")}</div>}
          errorMessage={t("UserProfile.couldNotLoadBilling")}
        />
      </ProfileGroup>}
      {show("security") && <ProfileGroup title={section ? t("More.signInAndSessions") : t("UserProfile.accountAndHelp")}>
        {(!section || dadgIdEnabled || onOpenAdmin) && <div className="form-group profile-actions">
          {!section && communityUrl && <TelegramLink href={communityUrl} className="form-cell disclosure-btn">
            <Icon name="journal" /> {t("UserProfile.checkInChannel")} <Icon name="next" size={12} weight="bold" />
          </TelegramLink>}
          {dadgIdEnabled && (dadgLinked ? (
            <div className="form-cell" role="status">
              <Icon name="journal" /> {t("UserProfile.dadgIdConnected")}
            </div>
          ) : (
            <button
              type="button"
              className="disclosure-btn"
              disabled={dadgLinking || !isOnline}
              onClick={() => void linkDADG()}
            >
              <Icon name="journal" /> {t("UserProfile.linkDadgId")} <Icon name="next" size={12} weight="bold" />
            </button>
          ))}
          {dadgHandoffUrl && !dadgLinked && (
            <a
              className="disclosure-btn"
              href={dadgHandoffUrl}
              target="_blank"
              rel="noopener noreferrer"
            >
              <Icon name="journal" /> {t("UserProfile.openDadgIdLink")} <Icon name="next" size={12} weight="bold" />
            </a>
          )}
          {dadgLinkError && <div className="sheet-error-box" role="alert">{dadgLinkError}</div>}
          {!section && <SupportLink source="profile" />}
          {onOpenAdmin && (
            <button type="button" ref={adminButtonRef} className="disclosure-btn" onClick={onOpenAdmin}>
              <Icon name="sliders" size={20} /> {t("UserProfile.betaManagement")} <Icon name="next" size={12} weight="bold" />
            </button>
          )}
        </div>}
        {confirmLogout ? (
          <div className="form-group profile-actions">
            <p role="alert" className="sheet-section-note">
              {confirmLogout.scope === "all" && t("UserProfile.allDevicesWarning")}
              {confirmLogout.unsent && <> {t("UserProfile.signingOutWillDeleteUnsentEntriesOnThis")}</>}
            </p>
            <button ref={cancelLogout} type="button" className="disclosure-btn" disabled={checking || logout.isPending} onClick={() => setConfirmLogout(null)}>
              {t("UserProfile.cancelSignOut")}
            </button>
            <button type="button" className="destructive-cell" disabled={checking || logout.isPending}
              onClick={() => requestLogout(confirmLogout.scope)}>
              {!confirmLogout.unsent ? t("UserProfile.endAllSessions")
                : confirmLogout.scope === "all" ? t("UserProfile.discardQueueAndSignOutEverywhere")
                : t("UserProfile.discardQueueAndSignOut")}
            </button>
          </div>
        ) : (
          <div className="form-group profile-actions">
            <button
              type="button"
              className="destructive-cell"
              disabled={checking || logout.isPending}
              onClick={() => requestLogout("here")}
            >
              {logout.isPending ? t("UserProfile.signingOut") : t("UserProfile.signOut")}
            </button>
            <button
              type="button"
              className="destructive-cell"
              disabled={checking || logout.isPending}
              onClick={() => requestLogout("all")}
            >
              {t("UserProfile.signOutEverywhere")}
            </button>
          </div>
        )}
        {logout.error ? <div className="sheet-error-box" role="alert">{getErrorMessage(logout.error)}</div> : null}
      </ProfileGroup>}
    </div>
  );
}
