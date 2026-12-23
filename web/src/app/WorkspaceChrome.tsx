import {
  useCallback,
  type CSSProperties,
  type KeyboardEvent as ReactKeyboardEvent,
  type RefObject,
} from "react";
import type { CarOption, CarResponse, User } from "@shared/types";
import { displayCarName } from "../lib/car-name.ts";
import { t } from "../lib/i18n.ts";
import { carChoiceLabel } from "../lib/garage-access.tsx";
import { formatOdometerKm } from "../lib/money.ts";
import type { TabId } from "../lib/tab-memory.ts";
import type { ThemePreference } from "../lib/theme.ts";
import type { CarSheetFocus } from "../features/garage/useCarDetails.ts";
import {
  BrandMark,
  CarIcon,
  ChartIcon,
  Icon,
  MicIcon,
  PlusIcon,
  SlidersIcon,
  WrenchIcon,
} from "../components/Icons.tsx";
import { ProfileAvatar } from "../components/UserProfile.tsx";

export type PrimaryTabId = Exclude<TabId, "journal" | "car">;

export const TABS: ReadonlyArray<{ id: PrimaryTabId; label: string; pageTitle?: string }> = [
  { id: "overview", label: t("App.carTab") },
  { id: "maintenance", label: t("App.service"), pageTitle: t("App.serviceMaintenance") },
  { id: "expenses", label: t("App.expenses"), pageTitle: t("App.expenses") },
];

export function renderTabIcon(id: PrimaryTabId) {
  switch (id) {
    case "overview":
      return <CarIcon size={22} />;
    case "maintenance":
      return <WrenchIcon size={22} />;
    case "expenses":
      return <ChartIcon size={22} />;
  }
}

interface TabControls {
  primaryTab: PrimaryTabId;
  maintenanceUrgency: string | null;
  maintenanceBadgeCount: number;
  useBottomNav: boolean;
  tabRefs: RefObject<Partial<Record<PrimaryTabId, HTMLButtonElement | null>>>;
  onPrimaryTabChange: (nextTab: PrimaryTabId) => void;
}

function TabSwitcher({
  primaryTab,
  maintenanceUrgency,
  maintenanceBadgeCount,
  useBottomNav,
  tabRefs,
  onPrimaryTabChange,
}: TabControls) {
  const activeTabIndex = Math.max(0, TABS.findIndex((item) => item.id === primaryTab));
  const handleTabKeyDown = useCallback(
    (event: ReactKeyboardEvent<HTMLButtonElement>, currentIndex: number) => {
      let nextIndex: number | null = null;
      if (event.key === "ArrowRight" || event.key === "ArrowDown") {
        nextIndex = (currentIndex + 1) % TABS.length;
      } else if (event.key === "ArrowLeft" || event.key === "ArrowUp") {
        nextIndex = (currentIndex - 1 + TABS.length) % TABS.length;
      } else if (event.key === "Home") {
        nextIndex = 0;
      } else if (event.key === "End") {
        nextIndex = TABS.length - 1;
      }
      if (nextIndex === null) {
        return;
      }
      event.preventDefault();
      const nextTab = TABS[nextIndex];
      if (nextTab) {
        onPrimaryTabChange(nextTab.id);
        tabRefs.current[nextTab.id]?.focus();
      }
    },
    [onPrimaryTabChange, tabRefs],
  );

  return (
    <div
      className={useBottomNav ? "mini-app-tabs" : "ios-seg"}
      role="tablist"
      aria-label={t("App.garageSections")}
      style={useBottomNav ? ({ "--tab-index": activeTabIndex, "--tab-count": TABS.length } as CSSProperties) : undefined}
    >
      {useBottomNav ? <span className="nav-tab-lens" aria-hidden="true" /> : null}
      {TABS.map((item, index) => {
        const isMaintenance = item.id === "maintenance";
        const showMaintenanceBadge = isMaintenance && maintenanceUrgency !== null;
        const isSelected = primaryTab === item.id;
        return (
          <button
            key={item.id}
            ref={(el) => {
              tabRefs.current[item.id] = el;
            }}
            id={`tab-${item.id}`}
            type="button"
            role="tab"
            aria-selected={isSelected}
            aria-controls={isSelected ? `panel-${item.id}` : undefined}
            aria-describedby={showMaintenanceBadge ? "tab-maintenance-urgency" : undefined}
            tabIndex={isSelected ? 0 : -1}
            onClick={() => onPrimaryTabChange(item.id)}
            onKeyDown={(e) => handleTabKeyDown(e, index)}
          >
            <span className="tab-icon" aria-hidden="true">{renderTabIcon(item.id)}</span>
            <span className="tab-label">{item.label}</span>
            {showMaintenanceBadge ? (
              <span className="tab-badge tnum" data-level={maintenanceUrgency} aria-hidden="true">
                {maintenanceBadgeCount > 9 ? "9+" : maintenanceBadgeCount}
              </span>
            ) : null}
          </button>
        );
      })}
    </div>
  );
}

interface ExpenseActions {
  car: CarResponse | undefined;
  selectedCar: CarOption;
  readOnly: boolean;
  freshId: number | null;
  useBottomNav: boolean;
  onAddExpense: () => void;
  onOpenVoice: () => void;
}

interface ChromeActions extends ExpenseActions {
  user: User;
  profileRef: (button: HTMLButtonElement | null) => void;
  onOpenProfile: () => void;
}

function AddExpenseButton({ car, readOnly, freshId, useBottomNav, onAddExpense }: ExpenseActions) {
  return (
    <button
      type="button"
      className="chrome-add-btn"
      onClick={onAddExpense}
      disabled={readOnly || !car}
      aria-label={t("App.addExpense")}
    >
      {useBottomNav && freshId !== null ? (
        <span className="just-saved-icon"><Icon name="check" size={22} /></span>
      ) : (
        <PlusIcon size={useBottomNav ? 22 : 15} />
      )}
      <span className="chrome-add-label">{t("App.addExpense")}</span>
    </button>
  );
}

function VoiceDictationButton({ car, selectedCar, readOnly, useBottomNav, onOpenVoice }: ExpenseActions) {
  return (selectedCar.currency ?? "RUB") === "RUB" && (
    <button
      type="button"
      className="chrome-mic-btn"
      onClick={onOpenVoice}
      disabled={readOnly || !car}
      aria-label={t("App.voiceInput")}
    >
      <MicIcon size={useBottomNav ? 22 : 20} />
    </button>
  );
}

function PrimaryActions(props: ExpenseActions) {
  return (
    <div className="chrome-primary-actions">
      <VoiceDictationButton {...props} />
      <AddExpenseButton {...props} />
    </div>
  );
}

function ProfileButton({
  user, useDesktopSidebar, profileRef, onOpenProfile,
}: ChromeActions & { useDesktopSidebar: boolean }) {
  return (
    <button
      type="button"
      className="circle-icon-btn chrome-profile-btn"
      ref={profileRef}
      aria-label={t("App.profile")}
      aria-haspopup="dialog"
      onClick={onOpenProfile}
    >
      <ProfileAvatar user={user} />
      {useDesktopSidebar && (
        <>
          <span className="sidebar-profile-name" dir="auto">{user.displayName.trim() || t("App.profile")}</span>
          <Icon name="next" size={16} />
        </>
      )}
    </button>
  );
}

interface WorkspaceSidebarProps extends TabControls, ChromeActions {
  cars: CarOption[];
  activeCars: CarOption[];
  isArchived: boolean;
  scrolled: boolean;
  useDesktopSidebar: boolean;
  themePref: ThemePreference;
  onChangeTheme: (pref: ThemePreference) => void;
  onSelectCar: (id: number, focusSwitcher?: boolean) => void;
  onOpenPortfolio: () => void;
  onOpenCarSheet: (focus: CarSheetFocus) => void;
  openMaintenanceSheet: (sheet: { kind: "trips" } | { kind: "ownership"; section: "assistant" }) => void;
  switcherRef: RefObject<HTMLSelectElement | null>;
}

export function WorkspaceSidebar({
  user,
  car,
  selectedCar,
  cars,
  activeCars,
  isArchived,
  readOnly,
  scrolled,
  freshId,
  useBottomNav,
  useDesktopSidebar,
  primaryTab,
  maintenanceUrgency,
  maintenanceBadgeCount,
  tabRefs,
  profileRef,
  themePref,
  onChangeTheme,
  onPrimaryTabChange,
  onAddExpense,
  onOpenVoice,
  onOpenProfile,
  onSelectCar,
  onOpenPortfolio,
  onOpenCarSheet,
  openMaintenanceSheet,
  switcherRef,
}: WorkspaceSidebarProps) {
  const actionProps: ChromeActions = {
    user, car, selectedCar, readOnly, freshId, useBottomNav,
    profileRef, onAddExpense, onOpenVoice, onOpenProfile,
  };

  return (
    <aside className="app-chrome" data-scrolled={scrolled}>
      <div className="chrome-brand-row">
        <div className="chrome-brand">
          <span className="chrome-brand-icon" aria-hidden="true">
            <BrandMark />
          </span>
          <div className="chrome-brand-text">
            <h1 className="chrome-title">{t("App.checkIn")}</h1>
            {useDesktopSidebar ? null : <span className="chrome-subtitle">{t("App.myGarage")}</span>}
          </div>
          {useDesktopSidebar && cars.length > 0 ? (
            <span className="sidebar-garage-count">{t("App.garage2")} {cars.length} {cars.length === 1 ? t("App.car") : t("App.cars")}</span>
          ) : null}
        </div>

        <div className="chrome-actions">
          {useBottomNav && (
            <button
              type="button"
              className="circle-icon-btn chrome-theme-btn"
              aria-label={t("App.switchTheme")}
              onClick={() => onChangeTheme(document.documentElement.dataset.theme === "dark" ? "light" : "dark")}
            >
              <Icon name="sun" size={21} />
              <Icon name="moon" size={21} />
            </button>
          )}
          {car ? (
            <button
              type="button"
              className="circle-icon-btn chrome-settings-btn"
              onClick={() => onOpenCarSheet("garage")}
              aria-label={t("App.garageSettings")}
            >
              <SlidersIcon size={22} />
            </button>
          ) : null}
          {useDesktopSidebar ? null : <ProfileButton {...actionProps} useDesktopSidebar={false} />}
          {useBottomNav || useDesktopSidebar ? null : <PrimaryActions {...actionProps} />}
        </div>
      </div>

      {useDesktopSidebar && car ? (
        <button
          type="button"
          className="sidebar-car-btn"
          aria-haspopup="dialog"
          onClick={() => onOpenCarSheet("garage")}
        >
          <span className="sidebar-car-thumb" aria-hidden="true">
            {car.photoUrl ? (
              <img src={car.photoPreviewUrl ?? car.photoUrl} alt="" />
            ) : (
              <CarIcon size={17} />
            )}
          </span>
          <span className="sidebar-car-meta">
            <span className="sidebar-car-name">{carChoiceLabel(selectedCar)}</span>
            <span className="sidebar-car-odo tnum">
              {car.odometerKm > 0 ? formatOdometerKm(car.odometerKm) : t("App.editCar")}
            </span>
          </span>
          <span className="sidebar-car-chevron" aria-hidden="true">
            <Icon name="next" size={16} />
          </span>
        </button>
      ) : null}

      {activeCars.length >= 2 ? (
        <select
          ref={switcherRef}
          className="car-switcher"
          aria-label={t("App.selectCar")}
          value={isArchived ? "" : selectedCar.id}
          onChange={(event) => onSelectCar(Number(event.target.value), true)}
        >
          {isArchived ? <option value="" disabled>{displayCarName(selectedCar.name)} {t("App.archived")}</option> : null}
          {activeCars.map((option) => <option key={option.id} value={option.id}>{carChoiceLabel(option)}</option>)}
        </select>
      ) : null}
      {cars.length >= 2 ? (
        <button type="button" className="garage-portfolio-btn" onClick={onOpenPortfolio}>
          {t("App.allCarsSummaryAndTCO")}
        </button>
      ) : null}

      {useBottomNav ? null : (
        <TabSwitcher
          primaryTab={primaryTab}
          maintenanceUrgency={maintenanceUrgency}
          maintenanceBadgeCount={maintenanceBadgeCount}
          useBottomNav={false}
          tabRefs={tabRefs}
          onPrimaryTabChange={onPrimaryTabChange}
        />
      )}

      {useDesktopSidebar && car ? (
        <div className="sidebar-shortcuts" role="group" aria-label={t("App.shortcuts")}>
          <button type="button" aria-haspopup="dialog" onClick={() => openMaintenanceSheet({ kind: "trips" })}>
            <Icon name="route" size={18} />
            {t("App.trips")}
          </button>
          <button type="button" aria-haspopup="dialog" onClick={() => openMaintenanceSheet({ kind: "ownership", section: "assistant" })}>
            <Icon name="conversation" size={18} />
            {t("App.assistant")}
          </button>
        </div>
      ) : null}

      {useDesktopSidebar ? (
        <div className="chrome-desktop-footer">
          <PrimaryActions {...actionProps} />
          <div className="sidebar-theme-row" role="group" aria-label={t("App.theme")}>
            {(
              [
                { id: "system", label: t("App.auto") },
                { id: "light", label: t("App.light") },
                { id: "dark", label: t("App.dark") },
              ] as const
            ).map((opt) => (
              <button
                key={opt.id}
                type="button"
                className="sidebar-theme-btn"
                aria-pressed={themePref === opt.id}
                onClick={() => onChangeTheme(opt.id)}
              >
                <Icon name={opt.id === "light" ? "sun" : opt.id === "dark" ? "moon" : "system"} size={17} />
                {opt.label}
              </button>
            ))}
          </div>
          <ProfileButton {...actionProps} useDesktopSidebar={useDesktopSidebar} />
        </div>
      ) : null}
    </aside>
  );
}

interface WorkspaceBottomBarProps extends TabControls, ExpenseActions {}

export function WorkspaceBottomBar(props: WorkspaceBottomBarProps) {
  const {
    primaryTab, maintenanceUrgency, maintenanceBadgeCount, tabRefs, onPrimaryTabChange,
  } = props;
  return (
    <footer className="mini-app-bar">
      <TabSwitcher
        primaryTab={primaryTab}
        maintenanceUrgency={maintenanceUrgency}
        maintenanceBadgeCount={maintenanceBadgeCount}
        useBottomNav={props.useBottomNav}
        tabRefs={tabRefs}
        onPrimaryTabChange={onPrimaryTabChange}
      />
      <VoiceDictationButton {...props} />
      <AddExpenseButton {...props} />
    </footer>
  );
}
