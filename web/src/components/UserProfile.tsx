import { t } from "../lib/i18n.ts";
import { LanguageSwitch } from "./LanguageSwitch.tsx";
import { useOfflineQueue } from "../lib/offline-queue-context.tsx";
import { useModuleFeatures } from "../lib/module-features.ts";
import { useAppInfo } from "../lib/app-info.ts";
import { weatherCities } from "@shared/weather-cities";
import { lazy, Suspense, useEffect, useId, useState, useSyncExternalStore, type ReactNode } from "react";
import type { CarOption, SessionAccess, User } from "@shared/types";
import { api, getErrorMessage } from "../lib/api.ts";
import { getTelegramWebApp, isTelegramMiniApp } from "../lib/telegram.ts";
import { draftConsent, observeExpenseDrafts, setDraftConsent } from "../lib/expense-drafts.ts";
import { accountReadOnly } from "../lib/garage-access.tsx";
import { useLogoutMutation, useUpdateNotificationsMutation } from "../lib/queries.ts";
import { weatherAlertsPatch, weatherCitySelection } from "../lib/weather-city.ts";
import { LazyPanel } from "./ChunkBoundary.tsx";
import { DraggableSheet } from "./DraggableSheet.tsx";
import { ChevronRightIcon, Icon, SlidersIcon } from "./Icons.tsx";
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

const switches = [
  ["dueSoon", t("UserProfile.upcomingDeadlines")],
  ["overdue", t("UserProfile.overdueTasks")],
  ["missedFuel", t("UserProfile.missedFillUps")],
  ["monthlyReport", t("UserProfile.monthlyReport")],
  ["weeklyDigest", t("UserProfile.sundayGarageDigest")],
  ["recommendations", t("UserProfile.personalRecommendations")],
  ["aiInsights", t("UserProfile.aiInsightsInReports")],
  ["weatherAlerts", t("UserProfile.weatherReminders5C15C")],
] as const;

export function ProfileAvatar({ user }: { user: User }) {
  const initials = user.displayName.trim().split(/\s+/, 2)
    .map((word) => Array.from(word)[0]).join("").toUpperCase();

  return (
    <span className="profile-avatar" aria-hidden="true">
      {initials || (
        <Icon name="person" size="60%" />
      )}
      {user.avatarUrl && (
        <img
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

export type ProfileSection = "garage" | "family" | "invite" | "reminders" | "language" | "region" | "calendar" | "mail" | "shortcuts" | "mcp" | "security";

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
  onLoggedOut: () => void;
  children: ReactNode;
}

export function UserProfile(props: UserProfileProps) {
  const { onClose } = props;
  const content = <ProfileContent {...props} />;
  if (!onClose || props.section) return content;
  return (
    <DraggableSheet
      open
      title={t("UserProfile.profile")}
      formLayout
      focusOnOpen
      onClose={onClose}
      bottomAction={<button type="button" className="sheet-primary-btn" onClick={onClose}>{t("UserProfile.done")}</button>}
    >
      {content}
    </DraggableSheet>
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

function ExpenseDraftPreference({ userId }: { userId: number }) {
  const enabled = useSyncExternalStore(observeExpenseDrafts, () => draftConsent(userId));
  const [failed, setFailed] = useState(false);
  return (
    <section className="profile-notifications" aria-labelledby="expense-drafts-heading">
      <h3 className="form-group-label" id="expense-drafts-heading">{t("UserProfile.expenseDrafts")}</h3>
      <div className="form-group">
        <button type="button" className="form-cell profile-switch" role="switch"
          aria-checked={enabled === true} aria-disabled={enabled === null} aria-describedby="expense-drafts-note"
          onClick={() => {
            if (enabled !== null) setFailed(!setDraftConsent(userId, !enabled));
          }}>
          {t("UserProfile.saveUnfinishedExpensesOnThisDeviceFor30")}
          <span aria-hidden="true" />
        </button>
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
    <section className="profile-group" aria-labelledby={id}>
      <h2 className="form-group-label" id={id}>{title}</h2>
      {children}
    </section>
  );
}

function ProfileContent({ section, user, access, aiInsightsAvailable, onOpenAdmin, adminButtonRef, isOnline, invitationsEnabled, dadgIdEnabled, dadgLinked, billingEnabled, activeCar, cars, onLoggedOut, onClose, children }:
  UserProfileProps) {
  const update = useUpdateNotificationsMutation(user.id);
  const logout = useLogoutMutation(onLoggedOut);
  const { hasUnsent } = useOfflineQueue();
  const [checking, setChecking] = useState(false);
  const [confirmLogout, setConfirmLogout] = useState<"here" | "all" | null>(null);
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
    const needsConfirmation = await hasUnsent().catch(() => true);
    setChecking(false);
    if (needsConfirmation) setConfirmLogout(scope);
    else logout.mutate(scope === "all" ? "all" : undefined);
  }
  const readOnly = accountReadOnly(access);
  const canInviteFriends = invitationsEnabled && !readOnly && (access?.source === "owner" || access?.source === "channel");
  const locked = readOnly || !isOnline || update.isPending;
  const { notifications } = user;
  const { cityCode, provisionalCityCode } = weatherCitySelection(user.cityCode, user.suggestedCityCode);
  const advancedPanelId = useId();
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const { bmwClub } = useModuleFeatures();
  const communityUrl = useAppInfo()?.communityUrl;
  const show = (name: ProfileSection) => !section || section === name;

  return (
    <div className="profile-content">
      {!onClose && show("garage") && children}
      {show("security") && <div className="profile-identity">
        <ProfileAvatar user={user} />
        <div>
          <h2 dir="auto">{user.displayName.trim() || t("UserProfile.telegramAccount")}</h2>
          <div className="profile-account">
            <strong><span className="sr-only">{t("UserProfile.access")} </span>{accessLabel(access)}</strong>
            {onOpenAdmin && <span>{t("UserProfile.administrator")}</span>}
            <span className="tnum">Telegram ID {user.telegramId}</span>
            <span className="tnum">{t("HistorySelection.accountNumber")} {user.id}</span>
          </div>
        </div>
      </div>}

      {onClose && show("garage") && children}
      {(show("family") || section === "invite") && <section className="profile-access">
        <h2 className="form-group-label">{t("UserProfile.garageAccess")}</h2>
        <Suspense fallback={<div className="sheet-section-note" role="status">{t("UserProfile.loadingAccess")}</div>}>
          {show("family") && <FamilyAccessSection
            userId={user.id}
            cars={cars}
            activeCarId={activeCar?.id}
            invitationsEnabled={invitationsEnabled}
            canInvite={!readOnly}
            isOnline={isOnline}
          />}
          {canInviteFriends && <InviteSection userId={user.id} isOnline={isOnline} />}
        </Suspense>
      </section>}
      {(show("reminders") || section === "calendar") && <ProfileGroup title={t("UserProfile.reminders")}>
        {show("reminders") && <section className="profile-notifications" aria-labelledby="notifications-heading">
          <h3 className="form-group-label" id="notifications-heading">{t("UserProfile.telegramNotifications")}</h3>
          {notifications ? (
            <div className="form-group" aria-busy={update.isPending}>
              {typeof notifications.weatherAlerts === "boolean" && (
                <label className="form-cell profile-weather-city">
                  {t("UserProfile.forecastCity")}
                  <select
                    value={cityCode}
                    disabled={locked}
                    onChange={(event) => update.mutate({ cityCode: event.currentTarget.value })}
                  >
                    <option value="">{t("UserProfile.none")}</option>
                    {weatherCities.map(([code]) => <option key={code} value={code}>{t(`weatherCity.${code}`)}</option>)}
                  </select>
                </label>
              )}
              {bmwClub && provisionalCityCode && (
                <button
                  className="form-cell disclosure-btn"
                  type="button"
                  disabled={locked}
                  onClick={() => update.mutate({ cityCode: provisionalCityCode })}
                >
                  {t("UserProfile.useCityFromBMWClub")}
                </button>
              )}
              {switches.map(([key, label]) => typeof notifications[key] === "boolean" && (key !== "aiInsights" || aiInsightsAvailable) && (
                <button
                  className="form-cell profile-switch"
                  key={key}
                  type="button"
                  role="switch"
                  aria-checked={notifications[key]}
                  aria-disabled={locked || (key === "weatherAlerts" && !notifications.weatherAlerts && !cityCode)}
                  aria-describedby={locked ? "notification-status" : undefined}
                  onClick={() => {
                    if (locked) return;
                    if (key === "weatherAlerts") {
                      if (cityCode || notifications.weatherAlerts) {
                        update.mutate(weatherAlertsPatch(!notifications.weatherAlerts, provisionalCityCode));
                      }
                    } else {
                      update.mutate({ [key]: !notifications[key] });
                    }
                  }}
                >
                  {label}
                  <span aria-hidden="true" />
                </button>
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
        {show("calendar") && <Suspense fallback={<div className="sheet-section-note" role="status">{t("UserProfile.loadingCalendar")}</div>}>
          <CalendarFeedSection isOnline={isOnline} readOnly={readOnly} initiallyOpen={!!section} />
        </Suspense>}
      </ProfileGroup>}
      {(show("language") || section === "region" || section === "security") && <ProfileGroup title={t("UserProfile.deviceSettings")}>
        {section !== "security" && <div className="form-group profile-actions">
          {show("language") && <LanguageSwitch className="disclosure-btn" />}
          {show("region") && <LazyPanel
            load={loadRegionalSettings}
            componentProps={{}}
            loading={<div className="sheet-section-note" role="status">{t("App.loading")}</div>}
            errorMessage={t("UserProfile.couldNotLoadRegionalSettings")}
          />}
        </div>}
        {show("security") && <ExpenseDraftPreference userId={user.id} />}
      </ProfileGroup>}
      {(show("mcp") || show("shortcuts") || section === "mail") && <ProfileGroup title={t("UserProfile.integrations")}>
        <div className="profile-integrations">
          {!section && <><div className="form-group">
            <button
              type="button"
              className="disclosure-btn mcp-toggle"
              aria-expanded={advancedOpen}
              aria-controls={advancedPanelId}
              onClick={() => setAdvancedOpen(!advancedOpen)}
            >
              {t("UserProfile.advanced")}
              <span className="chevron" aria-hidden="true"><ChevronRightIcon /></span>
            </button>
          </div>
          <p className="sheet-section-note">{t("UserProfile.chatAssistantsIPhoneShortcutsAppleWatchAndSmart")}</p>
          </>}
          <div id={advancedPanelId} hidden={!section && !advancedOpen} className="profile-integrations">
            {(section || advancedOpen) && (
              <Suspense fallback={<div className="sheet-section-note" role="status">{t("UserProfile.loadingConnectionSettings")}</div>}>
                {show("shortcuts") && activeCar?.accessRole === "owner" && (
                  <AutomationAccessSection
                    key={`${user.id}:${activeCar.id}`}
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
                {show("mcp") && <WebhookSection key={user.id} userId={user.id} cars={cars} isOnline={isOnline} readOnly={readOnly} />}
                {show("mcp") && <McpAccessSection readOnly={readOnly} />}
              </Suspense>
            )}
          </div>
        </div>
      </ProfileGroup>}
      {show("security") && <ProfileGroup title={t("UserProfile.accountAndHelp")}>
        <div className="form-group profile-actions">
          {communityUrl && <TelegramLink href={communityUrl} className="form-cell disclosure-btn">
            <Icon name="journal" /> {t("UserProfile.checkInChannel")} <ChevronRightIcon />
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
              <Icon name="journal" /> {t("UserProfile.linkDadgId")} <ChevronRightIcon />
            </button>
          ))}
          {dadgHandoffUrl && !dadgLinked && (
            <a
              className="disclosure-btn"
              href={dadgHandoffUrl}
              target="_blank"
              rel="noopener noreferrer"
            >
              <Icon name="journal" /> {t("UserProfile.openDadgIdLink")} <ChevronRightIcon />
            </a>
          )}
          {dadgLinkError && <div className="sheet-error-box" role="alert">{dadgLinkError}</div>}
          {billingEnabled && <LazyPanel
            load={loadBillingSection}
            componentProps={{ isOnline }}
            loading={<div className="sheet-section-note" role="status">{t("App.loading")}</div>}
            errorMessage={t("UserProfile.couldNotLoadBilling")}
          />}
          <SupportLink source="profile" />
          {onOpenAdmin && (
            <button type="button" ref={adminButtonRef} className="disclosure-btn" onClick={onOpenAdmin}>
              <SlidersIcon size={20} /> {t("UserProfile.betaManagement")} <ChevronRightIcon />
            </button>
          )}
        </div>
        {confirmLogout ? (
          <div className="form-group profile-actions">
            <p role="alert" className="sheet-section-note">
              {t("UserProfile.signingOutWillDeleteUnsentEntriesOnThis")}
            </p>
            <button type="button" className="disclosure-btn" disabled={logout.isPending} onClick={() => setConfirmLogout(null)}>
              {t("UserProfile.cancelSignOut")}
            </button>
            <button type="button" className="destructive-cell" disabled={logout.isPending}
              onClick={() => logout.mutate(confirmLogout === "all" ? "all" : undefined)}>
              {confirmLogout === "all" ? t("UserProfile.discardQueueAndSignOutEverywhere")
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
