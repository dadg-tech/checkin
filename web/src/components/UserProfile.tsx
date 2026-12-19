import { t } from "../lib/i18n.ts";
import { LanguageSwitch } from "./LanguageSwitch.tsx";
import { useOfflineQueue } from "../lib/offline-queue-context.tsx";
import { useModuleFeatures } from "../lib/module-features.ts";
import { useAppInfo } from "../lib/app-info.ts";
import { weatherCities } from "@shared/weather-cities";
import { lazy, Suspense, useId, useState, useSyncExternalStore, type ReactNode } from "react";
import type { CarOption, SessionAccess, User } from "@shared/types";
import { getErrorMessage } from "../lib/api.ts";
import { draftConsent, observeExpenseDrafts, setDraftConsent } from "../lib/expense-drafts.ts";
import { accountReadOnly } from "../lib/garage-access.tsx";
import { useLogoutMutation, useUpdateNotificationsMutation } from "../lib/queries.ts";
import { weatherAlertsPatch, weatherCitySelection } from "../lib/weather-city.ts";
import { DraggableSheet } from "./DraggableSheet.tsx";
import { ChevronRightIcon, Icon, SlidersIcon } from "./Icons.tsx";
import { SupportLink, TelegramLink } from "./TelegramLink.tsx";
import "./UserProfile.css";

const DriveInClub = lazy(() => import("./DriveInClub.tsx"));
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
  ["dueSoon", t("Ближайшие сроки", "Upcoming deadlines")],
  ["overdue", t("Просроченные дела", "Overdue tasks")],
  ["missedFuel", t("Пропущенные заправки", "Missed fill-ups")],
  ["monthlyReport", t("Ежемесячный отчёт", "Monthly report")],
  ["weeklyDigest", t("Воскресный «Пульс гаража»", "Sunday garage digest")],
  ["aiInsights", t("Выводы ИИ в отчётах", "AI insights in reports")],
  ["weatherAlerts", t("Погодные напоминания (+5°C / −15°C)", "Weather reminders (+5°C / −15°C)")],
] as const;

export function ProfileAvatar({ user }: { user: User }) {
  const initials = user.displayName.trim().split(/\s+/, 2)
    .map((word) => Array.from(word)[0]).join("").toUpperCase();

  return (
    <span className="profile-avatar" aria-hidden="true">
      {initials || (
        <svg width="60%" height="60%" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="1.8" fill="none">
          <circle cx="12" cy="8" r="4" />
          <path d="M4 21a8 7 0 0 1 16 0" strokeLinecap="round" />
        </svg>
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

interface UserProfileProps {
  aiInsightsAvailable?: boolean;
  user: User;
  access?: SessionAccess;
  onOpenAdmin?: () => void;
  adminButtonRef?: (button: HTMLButtonElement | null) => void;
  onClose?: () => void;
  isOnline: boolean;
  invitationsEnabled: boolean;
  activeCar: CarOption | null;
  cars: CarOption[];
  onLoggedOut: () => void;
  children: ReactNode;
}

export function UserProfile(props: UserProfileProps) {
  const { onClose } = props;
  const { club } = useModuleFeatures();
  const [showClub, setClubOpen] = useState(false);
  const clubOpen = club && showClub;
  const back = <button type="button" className="sheet-nav-btn left" onClick={() => setClubOpen(false)}>{t("Назад", "Back")}</button>;
  const content = clubOpen ? (
    <Suspense fallback={<div role="status">{t("Загружаем клуб…", "Loading club…")}</div>}>
      <DriveInClub access={props.access} userId={props.user.id} isOnline={props.isOnline} />
    </Suspense>
  ) : (
    <ProfileContent {...props} onOpenClub={club ? () => setClubOpen(true) : undefined} />
  );
  if (!onClose) return <>{clubOpen && <div className="form-cell">{back}</div>}{content}</>;
  return (
    <DraggableSheet
      key={clubOpen ? "club" : "profile"}
      open
      title={clubOpen ? t("Клуб Чек-ин", "Check-in Club") : t("Профиль", "Profile")}
      formLayout
      focusOnOpen
      onClose={onClose}
      leftAction={clubOpen && back}
      bottomAction={<button type="button" className="sheet-primary-btn" onClick={onClose}>{t("Готово", "Done")}</button>}
    >
      {content}
    </DraggableSheet>
  );
}

function accessLabel(access: SessionAccess | undefined) {
  if (access?.source === "owner") return t("Владелец", "Owner");
  if (access?.source === "whitelist") return t("Постоянный доступ", "Permanent access");
  switch (access?.status) {
    case "club_member":
      return t("По подписке", "Subscription");
    case "invited_guest":
      return t("По приглашению", "Invitation");
    case "read_only":
      return t("Только просмотр", "Read only");
    default:
      return t("Аккаунт", "Account");
  }
}

function ExpenseDraftPreference({ userId }: { userId: number }) {
  const enabled = useSyncExternalStore(observeExpenseDrafts, () => draftConsent(userId));
  const [failed, setFailed] = useState(false);
  return (
    <section className="profile-notifications" aria-labelledby="expense-drafts-heading">
      <h2 className="form-group-label" id="expense-drafts-heading">{t("Черновики расходов", "Expense drafts")}</h2>
      <div className="form-group">
        <button type="button" className="form-cell profile-switch" role="switch"
          aria-checked={enabled === true} aria-disabled={enabled === null} aria-describedby="expense-drafts-note"
          onClick={() => {
            if (enabled !== null) setFailed(!setDraftConsent(userId, !enabled));
          }}>
          {t("Сохранять незавершённые расходы на этом устройстве в течение 30 минут?", "Save unfinished expenses on this device for 30 minutes?")}
          <span aria-hidden="true" />
        </button>
      </div>
      <p className="sheet-section-note" id="expense-drafts-note" role="status">
        {enabled === null || failed ? t("Хранилище устройства недоступно. Не удалось изменить настройку.", "Device storage unavailable. Setting unchanged.")
          : t("Без файлов и текста заметок. Марку топлива запомним, если в заметке только она, например АИ-95. При отключении удалим черновики всех машин.", "Files and notes are excluded. A fuel grade such as AI-95 is saved if it is the entire note. Turning this off removes drafts for all cars.")}
      </p>
    </section>
  );
}

function ProfileContent({ user, access, aiInsightsAvailable, onOpenAdmin, adminButtonRef, onOpenClub, isOnline, invitationsEnabled, activeCar, cars, onLoggedOut, children }:
  UserProfileProps & { onOpenClub?: () => void }) {
  const update = useUpdateNotificationsMutation(user.id);
  const logout = useLogoutMutation(onLoggedOut);
  const { hasUnsent } = useOfflineQueue();
  const [checking, setChecking] = useState(false);
  const [confirmLogout, setConfirmLogout] = useState<"here" | "all" | null>(null);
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

  return (
    <div className="profile-content">
      <div className="profile-identity">
        <ProfileAvatar user={user} />
        <div>
          <h2 dir="auto">{user.displayName.trim() || t("Аккаунт Telegram", "Telegram account")}</h2>
          <div className="profile-account">
            <strong><span className="sr-only">{t("Доступ", "Access")} </span>{accessLabel(access)}</strong>
            {onOpenAdmin && <span>{t("Администратор", "Administrator")}</span>}
            <span className="tnum">Telegram ID {user.telegramId}</span>
          </div>
        </div>
      </div>

      <div className="form-group profile-actions">
        {onOpenClub && communityUrl && <TelegramLink href={communityUrl} className="form-cell disclosure-btn">
          <Icon name="journal" /> {t("Канал Чек-ин", "Check-in channel")} <ChevronRightIcon />
        </TelegramLink>}
        {onOpenClub && <button type="button" className="disclosure-btn" onClick={onOpenClub}>
          <Icon name="people" /> {t("Клуб Чек-ин", "Check-in Club")} <ChevronRightIcon />
        </button>}
        <SupportLink source="profile" />
        {onOpenAdmin && (
          <button type="button" ref={adminButtonRef} className="disclosure-btn" onClick={onOpenAdmin}>
            <SlidersIcon size={20} /> {t("Управление бетой", "Beta management")} <ChevronRightIcon />
          </button>
        )}
      </div>

      <section className="profile-notifications" aria-labelledby="notifications-heading">
        <h2 className="form-group-label" id="notifications-heading">{t("Уведомления в Telegram", "Telegram notifications")}</h2>
        {notifications ? (
          <div className="form-group" aria-busy={update.isPending}>
            {typeof notifications.weatherAlerts === "boolean" && (
              <label className="form-cell profile-weather-city">
                {t("Город для прогноза", "Forecast city")}
                <select
                  value={cityCode}
                  disabled={locked}
                  onChange={(event) => update.mutate({ cityCode: event.currentTarget.value })}
                >
                  <option value="">{t("Не выбран", "None")}</option>
                  {weatherCities.map(([code, name]) => <option key={code} value={code}>{name}</option>)}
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
                {t("Сохранить город из BMW Club", "Use city from BMW Club")}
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
        {aiInsightsAvailable && <p className="sheet-section-note">{t("При включении ИИ получает сводные расходы, данные о ближайшем ТО и статистику расхода топлива для отчётов.", "When enabled, AI receives spending totals, upcoming service data and fuel consumption statistics for reports.")}</p>}
        <p className="sheet-section-note" role="status" id="notification-status">
          {!notifications ? t("Настройки пока недоступны.", "Settings unavailable.")
            : readOnly ? t("В режиме просмотра эти настройки недоступны.", "These settings are unavailable in read-only mode.")
            : !isOnline ? t("Для изменения настроек нужен интернет.", "Connect to change settings.")
            : update.isPending ? t("Сохраняем…", "Saving…")
            : update.isSuccess ? t("Настройки сохранены.", "Settings saved.")
            : t("Для всех активных машин в гараже.", "Applies to all active cars.")}
        </p>
        {update.error && <div className="sheet-error-box" role="alert">{getErrorMessage(update.error)}</div>}
      </section>

      <Suspense fallback={<div className="sheet-section-note" role="status">{t("Загружаем календарь…", "Loading calendar…")}</div>}>
        <CalendarFeedSection isOnline={isOnline} readOnly={readOnly} />
      </Suspense>

      <ExpenseDraftPreference userId={user.id} />
      {children}
      <section className="profile-access">
        <h2 className="form-group-label">{t("Доступ к гаражу", "Garage access")}</h2>
        <Suspense fallback={<div className="sheet-section-note" role="status">{t("Загружаем доступ…", "Loading access…")}</div>}>
          <FamilyAccessSection
            userId={user.id}
            cars={cars}
            activeCarId={activeCar?.id}
            invitationsEnabled={invitationsEnabled}
            canInvite={!readOnly}
            isOnline={isOnline}
          />
          {canInviteFriends && <InviteSection userId={user.id} isOnline={isOnline} />}
        </Suspense>
      </section>
      <section className="profile-integrations" aria-label={t("Для продвинутых", "Advanced")}>
        <div className="form-group">
          <button
            type="button"
            className="disclosure-btn mcp-toggle"
            aria-expanded={advancedOpen}
            aria-controls={advancedPanelId}
            onClick={() => setAdvancedOpen(!advancedOpen)}
          >
            {t("Для продвинутых", "Advanced")}
            <span className="chevron" aria-hidden="true"><ChevronRightIcon /></span>
          </button>
        </div>
        <p className="sheet-section-note">{t("Помощники в чате, команды iPhone, Apple Watch и умный дом.", "Chat assistants, iPhone shortcuts, Apple Watch and smart home.")}</p>
        <div id={advancedPanelId} hidden={!advancedOpen} className="profile-integrations">
          {advancedOpen && (
            <Suspense fallback={<div className="sheet-section-note" role="status">{t("Загружаем настройки подключений…", "Loading connection settings…")}</div>}>
              {activeCar && (
                <AutomationAccessSection
                  key={`${user.id}:${activeCar.id}`}
                  car={activeCar}
                  isOnline={isOnline}
                  readOnly={readOnly || !activeCar.writesAllowed}
                />
              )}
              {activeCar && activeCar.accessRole === "owner" && (
                <InboundEmailSection
                  key={`inbound:${user.id}:${activeCar.id}`}
                  car={activeCar}
                  isOnline={isOnline}
                  readOnly={readOnly || !activeCar.writesAllowed}
                />
              )}
              <McpAccessSection readOnly={readOnly} />
            </Suspense>
          )}
        </div>
      </section>
      <div className="form-group profile-actions">
        <LanguageSwitch className="disclosure-btn" />
      </div>
      {confirmLogout ? (
        <div className="form-group profile-actions">
          <p role="alert" className="sheet-section-note">
            {t("При выходе с устройства удалятся неотправленные записи. Отмените выход и проверьте очередь.",
              "Signing out will delete unsent entries on this device. Cancel and review the queue to keep them.")}
          </p>
          <button type="button" className="disclosure-btn" disabled={logout.isPending} onClick={() => setConfirmLogout(null)}>
            {t("Отменить выход", "Cancel sign-out")}
          </button>
          <button type="button" className="destructive-cell" disabled={logout.isPending}
            onClick={() => logout.mutate(confirmLogout === "all" ? "all" : undefined)}>
            {confirmLogout === "all" ? t("Удалить очередь и выйти везде", "Discard queue and sign out everywhere")
              : t("Удалить очередь и выйти", "Discard queue and sign out")}
          </button>
        </div>
      ) : (
        <>
          <button
            type="button"
            className="destructive-cell"
            disabled={checking || logout.isPending}
            onClick={() => requestLogout("here")}
          >
            {logout.isPending ? t("Выходим…", "Signing out…") : t("Выйти", "Sign out")}
          </button>
          <button
            type="button"
            className="destructive-cell"
            disabled={checking || logout.isPending}
            onClick={() => requestLogout("all")}
          >
            {t("Выйти на всех устройствах", "Sign out everywhere")}
          </button>
        </>
      )}
      {logout.error ? <div className="sheet-error-box" role="alert">{getErrorMessage(logout.error)}</div> : null}
    </div>
  );
}
