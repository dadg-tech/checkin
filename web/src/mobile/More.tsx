import "../styles/records.css";
import "../styles/secondary.css";
import { Menu } from "../ui/Menu.tsx";
import { useResolvedTheme } from "../lib/theme.ts";
import { lazy, Suspense, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import type { CarOption } from "@shared/types";
import type { PwaInstallState } from "../lib/pwa.ts";
import type { ProfileSection } from "../components/UserProfile.tsx";
import { LazyPanel } from "../components/ChunkBoundary.tsx";
import { ProfileDrafts, useProfileClose } from "../components/ProfileDrafts.ts";
import { ActivationGoalPanel } from "../components/ProgressiveOnboarding.tsx";
import { TelegramLink, useSupportUrl } from "../components/TelegramLink.tsx";
import { api } from "../lib/api.ts";
import { useAppInfo } from "../lib/app-info.ts";
import { carChoiceLabel } from "../lib/garage-access.tsx";
import { language, t } from "../lib/i18n.ts";
import { formatOdometerKm } from "../lib/money.ts";
import { useCalendarFeedQuery, useParkingQuery, useTripsQuery } from "../lib/queries.ts";
import { useSettingsConnections } from "./useSettingsConnections.ts";
import { deliveryStatus, useNotificationChannels } from "../lib/notification-channels.ts";
import { regional } from "../lib/regional.ts";
import { shareLink } from "../lib/share-link.ts";
import { buildPartsAppHref } from "../lib/shop-links.ts";
import { isTelegramMiniApp } from "../lib/telegram.ts";
import { useMobile, type Setting } from "./context.ts";
import { AvatarImage, BackButton, Glyph, MobileHead, MobileSheet } from "./ui.tsx";
import { DocumentInboxSheet } from "./DocumentInboxSheet.tsx";
import { MobileParkingClock } from "./ParkingTools.tsx";
import "./More.css";

const loadParts = () => import("../apps/parts/WorkspaceParts.tsx");
const PwaPanel = lazy(() => import("../components/PwaPanel.tsx").then(m => ({ default: m.PwaPanel })));
const CarDataSection = lazy(() => import("../features/garage/car-sheet/CarDataSection.tsx").then(m => ({ default: m.CarDataSection })));
const loadDraftPreference = () => import("../components/UserProfile.tsx").then(m => ({ default: m.ExpenseDraftPreference }));

type RenderProfile = (onClose: () => void, section?: ProfileSection) => ReactNode;
interface MoreProps {
  installState: PwaInstallState;
  renderProfile: RenderProfile;
  botUsername?: string;
  canInvite: boolean;
  onImportCsv: () => void;
}

export function CarPicker({ cars, renderProfile, onClose, onSelect }: {
  cars: CarOption[];
  renderProfile: RenderProfile;
  onClose: () => void;
  onSelect: (id: number) => void;
}) {
  const { car, sheets, openSetup } = useMobile();
  const [manage, setManage] = useState(false);
  const [detailsOpen, setDetailsOpen] = useState(false);
  const detailsButton = useRef<HTMLButtonElement>(null);
  const returnFocus = useRef(false);
  useLayoutEffect(() => {
    if (detailsOpen || !returnFocus.current) return;
    const frame = requestAnimationFrame(() => {
      detailsButton.current?.focus({ preventScroll: true });
      returnFocus.current = false;
    });
    return () => cancelAnimationFrame(frame);
  }, [detailsOpen]);

  function openDetails() {
    setDetailsOpen(true);
    sheets.handleOpenCarSheet("garage", () => {
      returnFocus.current = true;
      setDetailsOpen(false);
    }, onClose);
  }

  const stageButton = useRef<HTMLButtonElement>(null);
  const wasManaging = useRef(false);
  useLayoutEffect(() => {
    if (manage || wasManaging.current) stageButton.current?.focus();
    wasManaging.current = manage;
  }, [manage]);
  if (detailsOpen) return null;
  return <MobileSheet title={t("More.myCars")} onClose={onClose}
    onBack={manage ? () => setManage(false) : onClose} className="mobile-profile-sheet more-garage-sheet"
    headerAction={manage && <BackButton ref={stageButton} className="more-picker-back" aria-label={t("More.back")} onClick={() => setManage(false)} />}>
    {manage ? renderProfile(onClose, "garage") : <div className="more-car-picker">
      <div>{cars.map(option => {
        const current = option.id === car.id;
        const detail = [
          option.archivedAt && t("More.archived"),
          current && (car.spec || car.plate),
          current && car.odometerKm > 0 && formatOdometerKm(car.odometerKm),
          option.accessRole === "editor" && t("More.familyAccess"),
        ].filter(Boolean).join(" · ");
        return <button key={option.id} type="button" className="auto-row" aria-current={current || undefined} onClick={() => onSelect(option.id)}>
          <Glyph name="car" /><span>{carChoiceLabel(option)}{detail && <small>{detail}</small>}</span><Glyph name={current ? "check" : "chevron-right"} />
        </button>;
      })}</div>
      <div>
        {openSetup && <button className="auto-row" type="button" onClick={() => { onClose(); openSetup(); }}>
          <Glyph name="check" /><span>{t("More.finishSetup")}</span><Glyph name="chevron-right" />
        </button>}
        <button ref={detailsButton} className="auto-row" type="button" onClick={openDetails}>
          <Glyph name="sliders" /><span>{t("More.carDetails")}</span><Glyph name="chevron-right" />
        </button>
        <button ref={stageButton} className="auto-row" type="button" onClick={() => setManage(true)}>
          <Glyph name="plus" /><span>{t("More.addAndArchiveCars")}{cars.length > 1 && <small>{t("More.compareExpenses")}</small>}</span><Glyph name="chevron-right" />
        </button>
      </div>
    </div>}
  </MobileSheet>;
}

interface Row {
  id: Exclude<Setting, "family" | "goal">;
  icon: string;
  title: string;
  right?: string;
  hidden?: boolean;
}

function tokenCount(count: number) {
  if (language === "en") return count + (count === 1 ? " token" : " tokens");
  const category = new Intl.PluralRules("ru").select(count);
  return count + (category === "one" ? " токен" : category === "few" ? " токена" : " токенов");
}

function ShareApp({ botUsername }: { botUsername?: string }) {
  const [status, setStatus] = useState("");
  const [manual, setManual] = useState(false);
  const field = useRef<HTMLInputElement>(null);
  const url = botUsername ? "https://t.me/" + encodeURIComponent(botUsername.replace(/^@/, "")) : window.location.origin;
  useEffect(() => {
    if (!manual) return;
    field.current?.focus();
    field.current?.select();
  }, [manual]);
  return <div className="mobile-info text-label-copy leading-[1.45]">
    <p>{t("More.appInvitationsAreUnavailableForThisAccountYou2")}</p>
    <button type="button" className="auto-row" onClick={() => {
      setManual(false);
      setStatus("");
      void shareLink(url, isTelegramMiniApp(), t("FriendInvitePrompt.checkIn"), t("More.linkCopied"), () => setManual(true)).then(setStatus);
    }}><Glyph name="export" /><span>{t("More.shareLink")}{!manual && <small>{url}</small>}</span></button>
    {status && <p role="status">{status}</p>}
    {manual && <label className="grid min-w-0 gap-1">
      {t("More.appLink")}
      <input className="input min-h-tap w-full min-w-0 select-text" ref={field} dir="ltr" value={url} readOnly
        autoComplete="off" spellCheck={false} onFocus={event => event.currentTarget.select()} />
    </label>}
  </div>;
}

export function SettingsTheme() {
  const { themePref, onChangeTheme } = useMobile();
  const dark = useResolvedTheme(themePref) === "dark";
  return <Menu
    label={t("More.appearance")} trigger={<Glyph name={dark ? "sun" : "moon"} />}
    value={themePref} onChange={onChangeTheme}
    items={[["system", t("More.system")], ["light", t("App.light")], ["dark", t("App.dark")]] as const}
  />;
}

function SettingsSheet({ section, children, close }: { section: Row; children: ReactNode; close: () => void }) {
  const { register, requestClose, discardDialog } = useProfileClose(close);
  return <MobileSheet title={section.title} className="mobile-profile-sheet" onClose={requestClose}
    footer={section.id === "region" && <button className="sheet-primary-btn regional-save" type="submit" form="profile-region">
      {t("RegionalSettings.saveAndReload")}
    </button>}>
    <ProfileDrafts.Provider value={register}>
      <Suspense fallback={<p role="status">{t("More.loading")}</p>}>{children}</Suspense>
      {discardDialog}
    </ProfileDrafts.Provider>
  </MobileSheet>;
}

function Settings({ installState, renderProfile, botUsername, canInvite, onImportCsv }: MoreProps) {
  const { user, selectedCar, isOnline, car, manageCar, back, platform, openImportedJournal,
    setting, openSetting, billingEnabled, showInstall } = useMobile();
  const communityUrl = useAppInfo()?.communityUrl;
  const supportUrl = useSupportUrl("profile");
  const { owner, rubles, canSetUpMail, mail, mailUnconfigured, hasDrafts, channels, loadError,
    showMail, showTelegram } = useSettingsConnections();
  const calendar = useCalendarFeedQuery(isOnline);
  const mcp = useQuery({
    queryKey: ["mobile-mcp-count", user.id],
    queryFn: async ({ signal }) => (await api.getMcpTokens(signal)).items.filter(item => Date.parse(item.expiresAt) > Date.now()).length,
    enabled: isOnline && setting !== "mcp", gcTime: 0, retry: false,
  });
  const connected = t("More.connected");
  const unavailable = t("More.unavailable");
  const offline = t("More.offline");
  const groups: { id: string; title: string; rows: Row[] }[] = [
    { id: "app", title: t("More.app"), rows: [
      { id: "language", icon: "globe", title: t("More.language"), right: language === "ru" ? "Русский" : "English" },
      { id: "region", icon: "ruler", title: t("RegionalSettings.regionAndUnits"), right: regional.distance === "mi" ? t("More.mi") : t("More.km") },
      { id: "install", icon: "download", title: t("More.installationAndOfflineMode"), hidden: !showInstall },
      { id: "invite", icon: "export", title: t("More.shareTheApp") },
      { id: "subscription", icon: "shield", title: t("More.subscription"), hidden: !billingEnabled },
    ] },
    { id: "connections", title: t("More.connections"), rows: [
      { id: "telegram", icon: "send", title: t("More.telegramBot"), hidden: !showTelegram,
        right: !isOnline ? offline : loadError ? unavailable : !channels ? t("More.loading") : channels.telegram.enabled ? connected : t("NotificationChannelsSection.off") },
      { id: "mail", icon: "mail", title: t("More.receiptEmail"), hidden: !showMail,
        right: !isOnline ? offline : mail.isError ? unavailable : !mail.data ? t("More.loading") : mailUnconfigured
          ? hasDrafts ? t("InboundEmailSection.pendingApproval") : t("More.setupRequired")
          : mail.data.address ? t("More.connected2") : t("More.notConnected2") },
      { id: "calendar", icon: "calendar", title: t("More.calendar"), right: !isOnline ? offline : calendar.isError ? unavailable : calendar.data ? calendar.data.active ? connected : t("More.notConnected") : undefined },
      { id: "shortcuts", icon: "sliders", title: t("More.shortcutsWatchAndSmartHome"), hidden: !owner },
      { id: "mcp", icon: "link", title: t("More.mcpAndAPI"), right: !isOnline ? offline : mcp.isError ? unavailable : mcp.data !== undefined ? (mcp.data > 0 ? tokenCount(mcp.data) : t("More.notConnected")) : undefined },
    ] },
    { id: "data", title: t("More.data"), rows: [
      { id: "export", icon: "sort", title: t("More.transferData"), right: "CSV · Excel" },
    ] },
    { id: "sign-in", title: t("More.signIn"), rows: [
      { id: "security", icon: "lock", title: t("More.signInAndSessions") },
    ] },
  ];
  const sectionId = setting === "backup" ? "export" : setting;
  const section = sectionId && groups.flatMap(group => group.rows).find(row => row.id === sectionId &&
    (!row.hidden || row.id === "mail" || row.id === "shortcuts" || row.id === "telegram"));
  const close = () => openSetting();
  function content(id: Row["id"]) {
    if (id === "invite" && !canInvite) return <ShareApp botUsername={botUsername} />;
    if (id === "install") return <PwaPanel install={installState} online={isOnline} />;
    if (id === "telegram") return <div className="mobile-info text-label-copy leading-[1.45]">
      {user.telegramId > 0 && <p>Telegram ID · {user.telegramId}</p>}
      {botUsername ? <TelegramLink className="auto-row" href={"https://t.me/" + encodeURIComponent(botUsername.replace(/^@/, ""))}>
        <Glyph name="send" /><span>{t("More.openBot")}</span><Glyph name="arrow-up-right" />
      </TelegramLink> : <p>{t("More.theBotLinkIsNotConfigured")}</p>}
      <button type="button" className="auto-row" onClick={() => openSetting("reminders")}><Glyph name="bell" /><span>{t("More.reminders")}</span><Glyph name="chevron-right" /></button>
    </div>;
    if (id === "export" || id === "backup") return <>
      <p className="mobile-info text-label-copy leading-[1.45]">{t("RecoveryGuide.spreadsheetsOmitAttachmentsMaintenanceSchedulesAndAccessPermissions")}</p>
      <CarDataSection transfer open focusSection="garage" car={car} carLocked={!manageCar || !isOnline} onImportCsv={() => { close(); onImportCsv(); }}
        onOpenJournal={month => { close(); openImportedJournal(month); }} />
    </>;
    if (id === "shortcuts" && !owner) {
      return <p className="mobile-info text-label-copy leading-[1.45]">{t("More.shortcutsOwnerRequired")}</p>;
    }
    if (id === "mail") {
      if (!owner) return <p className="mobile-info text-label-copy leading-[1.45]">{t("More.onlyTheOwnerOfAnActiveCarCan")}</p>;
      if (!isOnline) return <p role="status">{offline}</p>;
      if (mail.isError) return <div role="alert" className="sheet-error-box">
        <span>{t("More.receiptEmailLoadFailed")}</span>
        <button type="button" className="sheet-retry-btn min-h-tap shrink-0" disabled={mail.isFetching}
          onClick={() => void mail.refetch()}>{t("App.retry")}</button>
      </div>;
      if (!mail.data) return <p role="status">{t("More.loading")}</p>;
      if (mailUnconfigured) return <>
        <p role="status" className="mobile-info text-label-copy leading-[1.45]">{rubles ? t("More.receiptEmailIsNotConfiguredOnThisServer") : t("More.receiptEmailRublesOnly")}</p>
        {canSetUpMail && <p className="mobile-info text-label-copy leading-[1.45]">{t("More.receiptEmailSetup", {
          domain: "INBOUND_EMAIL_DOMAIN", secret: "INBOUND_EMAIL_WEBHOOK_SECRET", endpoint: "POST /api/v1/hooks/inbound-email",
        })}</p>}
        {hasDrafts && renderProfile(close, id)}
      </>;
    }
    return <>
      {id === "region" && <p className="mobile-info text-label-copy leading-[1.45]">{t("More.vehicleCurrency")} · {selectedCar.currency ?? "RUB"}</p>}
      {id === "language" && <p className="mobile-info text-label-copy leading-[1.45]">{t("More.currentLanguageEnglishSwitchTo")}</p>}
      {renderProfile(close, id)}
    </>;
  }
  return <>
    {platform === "mobile" && <MobileHead title={t("More.settings")} onBack={back} action={<SettingsTheme />} />}
    <div className="mobile-profile-id">
      <div className="avatar" aria-hidden="true"><AvatarImage /></div>
      <div><strong dir="auto">{user.displayName.trim() || t("UserProfile.telegramAccount")}</strong><p>{user.telegramId ? "Telegram ID · " + user.telegramId : t("UserProfile.account")}</p></div>
    </div>
    <div className="settings-groups">
      {groups.map(({ id, title, rows }) => <section key={id} className="settings-group">
        <h2>{title}</h2>
        <div className="r-list mobile-flat-list min-w-0">{rows.filter(row => !row.hidden).map(row => <button key={row.id} type="button" data-report={row.id} aria-haspopup="dialog" className="r-row min-h-tap text-start" onClick={() => openSetting(row.id)}>
          <span className="op-ico tint-fuel"><Glyph name={row.icon} /></span>
          <span className="r-main"><span className="r-title">{row.title}</span></span>
          {row.right && <span className="r-val soft">{row.right}</span>}
          <Glyph name="chevron-right" className="sm chev" />
        </button>)}
          {id === "connections" && communityUrl && <TelegramLink href={communityUrl} className="r-row">
            <span className="op-ico tint-fuel"><Glyph name="users" /></span>
            <span className="r-main"><span className="r-title">{t("UserProfile.checkInChannel")}</span></span>
            <Glyph name="arrow-up-right" className="sm chev" />
          </TelegramLink>}
          {id === "app" && supportUrl && <TelegramLink href={supportUrl} className="r-row">
            <span className="op-ico tint-fuel"><Glyph name="conversation" /></span>
            <span className="r-main"><span className="r-title">{t("TelegramLink.contactSupport")}</span></span>
            <Glyph name="arrow-up-right" className="sm chev" />
          </TelegramLink>}
        </div>
        {id === "data" && <LazyPanel load={loadDraftPreference} componentProps={{ userId: user.id }} retryDisabled={!isOnline}
          loading={<p role="status">{t("More.loading")}</p>}
          errorMessage={isOnline ? t("Workspace.couldNotOpen") : t("Workspace.offlineSection")} />}
      </section>)}
    </div>
    {section && <SettingsSheet key={user.id + ":" + section.id} section={section} close={close}>
      {content(section.id)}
    </SettingsSheet>}
  </>;
}

function RemindersSummary() {
  const { user, isOnline } = useMobile();
  const { channels, loadError } = useNotificationChannels(user.id, isOnline);
  const noEvents = user.notifications && !Object.entries(user.notifications).some(([key, active]) => key !== "aiInsights" && active);
  if (!isOnline) return <small>{t("More.offline")}</small>;
  if (loadError) return <small>{t("More.unavailable")}</small>;
  if (!channels) return null;
  return <small>{noEvents ? t("More.noEventsSelected") : deliveryStatus(channels, t("More.noChannel"))}</small>;
}

function RoadSummary({ carId }: { carId: number }) {
  const parking = useParkingQuery(carId).data?.active;
  const trip = useTripsQuery(true).data?.items.find(item => !item.endDate);
  if (!parking && !trip) return <small>{t("More.parkingAndTrips")}</small>;
  return <>
    {parking && <small>{parking.expiresAt && <>{t("ParkingSheet.parking")} · </>}<MobileParkingClock session={parking} showUnits /></small>}
    {trip && <small>{trip.name}</small>}
  </>;
}

function Marketplace() {
  const { back, selectedCar, isOnline } = useMobile();
  return <>
    <MobileHead title={t("More.marketplace")} sub={carChoiceLabel(selectedCar)} onBack={back} />
    <LazyPanel load={loadParts} componentProps={{}} retryDisabled={!isOnline}
      loading={<p className="mobile-empty" role="status">{t("More.loading")}</p>}
      errorMessage={isOnline ? t("Workspace.couldNotOpen") : t("Workspace.offlineSection")} />
  </>;
}

export default function More(props: MoreProps) {
  const { page, platform, car, navigate, openGarage, openProfile, setting, openSetting, canChooseGoal, showGoalPrompt, goalActivation, runOnboardingAction, sheets } = useMobile();
  const [panel, setPanel] = useState<"family" | "reminders" | "inbox" | "goal" | null>(null);
  const partsHref = buildPartsAppHref({ carId: car.id });
  if (page === "market") return <Marketplace />;
  const activePanel = page === "profile" ? setting : panel;
  const close = () => page === "profile" ? openSetting() : setPanel(null);
  const actionSheet = activePanel === "family" ? (
    <MobileSheet className="mobile-profile-sheet" title={t("More.family")} onClose={close}>
      {props.renderProfile(() => { close(); navigate("garage"); }, "family")}
    </MobileSheet>
  ) : activePanel === "reminders" ? (
    <SettingsSheet section={{ id: "reminders", icon: "bell", title: t("More.reminders") }} close={close}>
      {props.renderProfile(close, "reminders")}
    </SettingsSheet>
  ) : canChooseGoal && activePanel === "goal" ? (
    <MobileSheet title={t("onboarding.goalResume")} onClose={close}>
      <ActivationGoalPanel {...goalActivation} compact onSkipGoal={() => { close(); goalActivation.onSkipGoal(); }}
        onAction={action => { close(); runOnboardingAction(action); }} />
    </MobileSheet>
  ) : null;
  if (page === "profile") return <><Settings {...props} />{actionSheet}</>;
  return <>
    {platform === "mobile" ? <h1 className="sr-only">{t("More.more")}</h1> : <MobileHead title={t("More.more")} />}
    <div className="more-grid">
      <section className="more-group" aria-labelledby="more-driving-heading">
        <h2 id="more-driving-heading">{t("R5Account.moreDriving")}</h2>
        <button type="button" className="more-road" data-route-opener="road" onClick={() => navigate("road")}>
          <Glyph name="map" /><b>{t("More.onTheRoad")}</b><RoadSummary carId={car.id} /><Glyph name="chevron-right" className="sm" />
        </button>
      </section>
      <section className="more-group" aria-labelledby="more-vehicle-heading">
        <h2 id="more-vehicle-heading">{t("R5Account.moreVehicle")}</h2>
        <a href={partsHref} className="row-link" data-route-opener="market" onClick={event => {
          if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
          event.preventDefault();
          event.currentTarget.focus({ preventScroll: true });
          navigate("market");
        }}><Glyph name="tag" /><b>{t("More.marketplace")}</b><small>{t("More.findProducts")}</small><Glyph name="chevron-right" className="sm more-arrow" /></a>
        <button type="button" data-action="garage-list" aria-haspopup="dialog" onClick={openGarage}><Glyph name="car" /><b>{t("More.myCars")}</b><Glyph name="chevron-right" className="sm more-arrow" /></button>
        <button type="button" data-documents-inbox="" aria-haspopup="dialog" onClick={event => {
          sheets.rememberSheetOpener(event.currentTarget);
          setPanel("inbox");
        }}>
          <Glyph name="receipt" /><b>{t("Documents.inbox")}</b><small>{t("DocumentInbox.title")}</small><Glyph name="chevron-right" className="sm more-arrow" />
        </button>
      </section>
      <section className="more-group" aria-labelledby="more-account-heading">
        <h2 id="more-account-heading">{t("R5Account.moreAccount")}</h2>
        <button type="button" data-report="family" aria-haspopup="dialog" onClick={() => setPanel("family")}><Glyph name="users" /><b>{t("More.family")}</b><small>{t("More.sharing")}</small><Glyph name="chevron-right" className="sm more-arrow" /></button>
        <button type="button" data-report="reminders" aria-haspopup="dialog" onClick={event => {
          sheets.rememberSheetOpener(event.currentTarget);
          setPanel("reminders");
        }}><Glyph name="bell" /><b>{t("More.reminders")}</b><RemindersSummary /><Glyph name="chevron-right" className="sm more-arrow" /></button>
        {showGoalPrompt && canChooseGoal && <button type="button" data-action="choose-goal" aria-haspopup="dialog" onClick={() => { goalActivation.onResumeGoal(); setPanel("goal"); }}>
          <Glyph name="checklist" /><b>{t("More.getStarted")}</b><Glyph name="chevron-right" className="sm more-arrow" />
        </button>}
        <button type="button" data-route="profile" data-route-opener="settings" onClick={event => {
          event.currentTarget.focus({ preventScroll: true });
          openProfile();
        }}><Glyph name="sliders" /><b>{t("More.settings")}</b><small>{t("More.profileAndConnections")}</small><Glyph name="chevron-right" className="sm more-arrow" /></button>
      </section>
    </div>
    <DocumentInboxSheet key={car.id} open={panel === "inbox"} close={close} />
    {actionSheet}
  </>;
}
