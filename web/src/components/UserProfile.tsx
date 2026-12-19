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
  ["dueSoon", "Ближайшие сроки"],
  ["overdue", "Просроченные дела"],
  ["missedFuel", "Пропущенные заправки"],
  ["monthlyReport", "Ежемесячный отчёт"],
  ["weeklyDigest", "Воскресный «Пульс гаража»"],
  ["aiInsights", "Выводы ИИ в отчётах"],
  ["weatherAlerts", "Погодные напоминания (+5°C / −15°C)"],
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
  const back = <button type="button" className="sheet-nav-btn left" onClick={() => setClubOpen(false)}>Назад</button>;
  const content = clubOpen ? (
    <Suspense fallback={<div role="status">Загружаем клуб…</div>}>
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
      title={clubOpen ? "DriveIn Club" : "Профиль"}
      formLayout
      focusOnOpen
      onClose={onClose}
      leftAction={clubOpen && back}
      bottomAction={<button type="button" className="sheet-primary-btn" onClick={onClose}>Готово</button>}
    >
      {content}
    </DraggableSheet>
  );
}

function accessLabel(access: SessionAccess | undefined) {
  if (access?.source === "owner") return "Владелец";
  if (access?.source === "whitelist") return "Постоянный доступ";
  switch (access?.status) {
    case "club_member":
      return "По подписке";
    case "invited_guest":
      return "По приглашению";
    case "read_only":
      return "Только просмотр";
    default:
      return "Аккаунт";
  }
}

function ExpenseDraftPreference({ userId }: { userId: number }) {
  const enabled = useSyncExternalStore(observeExpenseDrafts, () => draftConsent(userId));
  const [failed, setFailed] = useState(false);
  return (
    <section className="profile-notifications" aria-labelledby="expense-drafts-heading">
      <h2 className="form-group-label" id="expense-drafts-heading">Черновики расходов</h2>
      <div className="form-group">
        <button type="button" className="form-cell profile-switch" role="switch"
          aria-checked={enabled === true} aria-disabled={enabled === null} aria-describedby="expense-drafts-note"
          onClick={() => {
            if (enabled !== null) setFailed(!setDraftConsent(userId, !enabled));
          }}>
          Сохранять незавершённые расходы на этом устройстве в течение 30 минут?
          <span aria-hidden="true" />
        </button>
      </div>
      <p className="sheet-section-note" id="expense-drafts-note" role="status">
        {enabled === null || failed ? "Хранилище устройства недоступно. Не удалось изменить настройку."
          : "Без файлов и текста заметок. Марку топлива запомним, если в заметке только она, например АИ-95. При отключении удалим черновики всех машин."}
      </p>
    </section>
  );
}

function ProfileContent({ user, access, aiInsightsAvailable, onOpenAdmin, adminButtonRef, onOpenClub, isOnline, invitationsEnabled, activeCar, cars, onLoggedOut, children }:
  UserProfileProps & { onOpenClub?: () => void }) {
  const update = useUpdateNotificationsMutation(user.id);
  const logout = useLogoutMutation(onLoggedOut);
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
          <h2 dir="auto">{user.displayName.trim() || "Аккаунт Telegram"}</h2>
          <div className="profile-account">
            <strong><span className="sr-only">Доступ </span>{accessLabel(access)}</strong>
            {onOpenAdmin && <span>Администратор</span>}
            <span className="tnum">Telegram ID {user.telegramId}</span>
          </div>
        </div>
      </div>

      <div className="form-group profile-actions">
        {onOpenClub && communityUrl && <TelegramLink href={communityUrl} className="form-cell disclosure-btn">
          <Icon name="journal" /> Канал DriveIn <ChevronRightIcon />
        </TelegramLink>}
        {onOpenClub && <button type="button" className="disclosure-btn" onClick={onOpenClub}>
          <Icon name="people" /> DriveIn Club <ChevronRightIcon />
        </button>}
        <SupportLink source="profile" />
        {onOpenAdmin && (
          <button type="button" ref={adminButtonRef} className="disclosure-btn" onClick={onOpenAdmin}>
            <SlidersIcon size={20} /> Управление бетой <ChevronRightIcon />
          </button>
        )}
      </div>

      <section className="profile-notifications" aria-labelledby="notifications-heading">
        <h2 className="form-group-label" id="notifications-heading">Уведомления в Telegram</h2>
        {notifications ? (
          <div className="form-group" aria-busy={update.isPending}>
            {typeof notifications.weatherAlerts === "boolean" && (
              <label className="form-cell profile-weather-city">
                Город для прогноза
                <select
                  value={cityCode}
                  disabled={locked}
                  onChange={(event) => update.mutate({ cityCode: event.currentTarget.value })}
                >
                  <option value="">Не выбран</option>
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
                Сохранить город из BMW Club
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
        {aiInsightsAvailable && <p className="sheet-section-note">При включении ИИ получает сводные расходы, данные о ближайшем ТО и статистику расхода топлива для отчётов.</p>}
        <p className="sheet-section-note" role="status" id="notification-status">
          {!notifications ? "Настройки пока недоступны."
            : readOnly ? "В режиме просмотра эти настройки недоступны."
            : !isOnline ? "Для изменения настроек нужен интернет."
            : update.isPending ? "Сохраняем…"
            : update.isSuccess ? "Настройки сохранены."
            : "Для всех активных машин в гараже."}
        </p>
        {update.error && <div className="sheet-error-box" role="alert">{getErrorMessage(update.error)}</div>}
      </section>

      <Suspense fallback={<div className="sheet-section-note" role="status">Загружаем календарь…</div>}>
        <CalendarFeedSection isOnline={isOnline} readOnly={readOnly} />
      </Suspense>

      <ExpenseDraftPreference userId={user.id} />
      {children}
      <section className="profile-access">
        <h2 className="form-group-label">Доступ к гаражу</h2>
        <Suspense fallback={<div className="sheet-section-note" role="status">Загружаем доступ…</div>}>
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
      <section className="profile-integrations" aria-label="Для продвинутых">
        <div className="form-group">
          <button
            type="button"
            className="disclosure-btn mcp-toggle"
            aria-expanded={advancedOpen}
            aria-controls={advancedPanelId}
            onClick={() => setAdvancedOpen(!advancedOpen)}
          >
            Для продвинутых
            <span className="chevron" aria-hidden="true"><ChevronRightIcon /></span>
          </button>
        </div>
        <p className="sheet-section-note">Помощники в чате, команды iPhone, Apple Watch и умный дом.</p>
        <div id={advancedPanelId} hidden={!advancedOpen} className="profile-integrations">
          {advancedOpen && (
            <Suspense fallback={<div className="sheet-section-note" role="status">Загружаем настройки подключений…</div>}>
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
      <button
        type="button"
        className="destructive-cell"
        disabled={logout.isPending}
        onClick={() => logout.mutate()}
      >
        {logout.isPending ? "Выходим…" : "Выйти"}
      </button>
      <button
        type="button"
        className="destructive-cell"
        disabled={logout.isPending}
        onClick={() => logout.mutate("all")}
      >
        Выйти на всех устройствах
      </button>
      {logout.error ? <div className="sheet-error-box" role="alert">{getErrorMessage(logout.error)}</div> : null}
    </div>
  );
}
