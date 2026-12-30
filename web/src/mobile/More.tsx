import "../styles/records.css";
import "../styles/secondary.css";
import { GlassButton } from "../ui/GlassSurface.tsx";
import { GroupedList, ListRow } from "../ui/GroupedList.tsx";
import { Menu } from "../ui/Menu.tsx";
import { useResolvedTheme } from "../lib/theme.ts";
import { Fragment, lazy, Suspense, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import type { CarOption } from "@shared/types";
import type { PwaInstallState } from "../lib/pwa.ts";
import type { ProfileSection } from "../components/UserProfile.tsx";
import { ProfileDrafts, useProfileClose } from "../components/ProfileDrafts.ts";
import { ActivationGoalPanel } from "../components/ProgressiveOnboarding.tsx";
import { TelegramLink, useSupportUrl } from "../components/TelegramLink.tsx";
import { api } from "../lib/api.ts";
import { useAppInfo } from "../lib/app-info.ts";
import { carChoiceLabel } from "../lib/garage-access.tsx";
import { navigateToApp } from "../lib/host-bridge.ts";
import { language, t } from "../lib/i18n.ts";
import { formatOdometerKm } from "../lib/money.ts";
import { useCalendarFeedQuery, useInboundEmailQuery, useParkingQuery, useTripsQuery } from "../lib/queries.ts";
import { deliveryStatus, useNotificationChannels } from "../lib/notification-channels.ts";
import { regional } from "../lib/regional.ts";
import { shareLink } from "../lib/share-link.ts";
import { buildPartsAppHref } from "../lib/shop-links.ts";
import { isTelegramMiniApp } from "../lib/telegram.ts";
import { useMobile, type Setting } from "./context.ts";
import { AvatarImage, Glyph, MobileHead, MobileSheet } from "./ui.tsx";
import { DocumentInboxSheet } from "./DocumentInboxSheet.tsx";
import { MobileParkingClock } from "./ParkingTools.tsx";
import "./More.css";

const PwaPanel = lazy(() => import("../components/PwaPanel.tsx").then(m => ({ default: m.PwaPanel })));
const CarDataSection = lazy(() => import("../features/garage/car-sheet/CarDataSection.tsx").then(m => ({ default: m.CarDataSection })));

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
  const { car, sheets, openServiceBook, openSetup } = useMobile();
  const [manage, setManage] = useState(false);
  const [detailsOpen, setDetailsOpen] = useState(false);
  const pickerBody = useRef<HTMLDivElement>(null);
  const returnFocus = useRef<"garage" | "passport" | null>(null);
  useLayoutEffect(() => {
    if (detailsOpen || !returnFocus.current) return;
    const frame = requestAnimationFrame(() => {
      pickerBody.current?.querySelector<HTMLButtonElement>(`[data-picker-return="${returnFocus.current}"]`)?.focus({ preventScroll: true });
      returnFocus.current = null;
    });
    return () => cancelAnimationFrame(frame);
  }, [detailsOpen]);

  function openDetails(section: "garage" | "passport") {
    setDetailsOpen(true);
    sheets.handleOpenCarSheet(section, () => {
      returnFocus.current = section;
      setDetailsOpen(false);
    }, onClose);
  }

  const stageButton = useRef<HTMLButtonElement>(null);
  const wasManaging = useRef(false);
  useLayoutEffect(() => {
    if (manage || wasManaging.current) stageButton.current?.focus();
    wasManaging.current = manage;
  }, [manage]);
  const manageTitle = t("More.manageGarage");
  if (detailsOpen) return null;
  return <MobileSheet title={manage ? manageTitle : t("More.vehicles")} onClose={onClose}
    onBack={manage ? () => setManage(false) : onClose} className="mobile-profile-sheet more-garage-sheet"
    headerAction={manage && <GlassButton ref={stageButton} className="panel-close more-picker-back" type="button" aria-label={t("More.back")} onClick={() => setManage(false)}>
      <Glyph name="back" className="sm" />
    </GlassButton>}>
    {manage ? renderProfile(onClose, "garage") : <div ref={pickerBody} className="more-car-picker">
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
        <button className="auto-row" type="button" data-picker-return="garage" onClick={() => openDetails("garage")}>
          <Glyph name="sliders" /><span>{t("More.carDetails")}</span><Glyph name="chevron-right" />
        </button>
        <button ref={stageButton} className="auto-row" type="button" onClick={() => setManage(true)}>
          <Glyph name="plus" /><span>{t("More.addAndArchiveCars")}{cars.length > 1 && <small>{t("More.compareExpenses")}</small>}</span><Glyph name="chevron-right" />
        </button>
        <button className="auto-row" type="button" onClick={() => { onClose(); openServiceBook(); }}>
          <Glyph name="journal" /><span>{t("More.serviceBookAndQR")}</span><Glyph name="chevron-right" />
        </button>
        <button className="auto-row" type="button" data-picker-return="passport" onClick={() => openDetails("passport")}>
          <Glyph name="doc" /><span>{t("CarPassportSection.vehiclePassport")}</span><Glyph name="chevron-right" />
        </button>
        <button className="auto-row" type="button" onClick={() => { onClose(); sheets.handleOpenCheatSheet(); }}>
          <Glyph name="checklist" /><span>{t("More.oilsBulbsAndTires")}</span><Glyph name="chevron-right" />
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
  const { user, selectedCar, isOnline, isArchived, car, manageCar, back, platform, openImportedJournal,
    setting, openSetting, billingEnabled, showInstall } = useMobile();
  const communityUrl = useAppInfo()?.communityUrl;
  const supportUrl = useSupportUrl("profile");
  const owner = !isArchived && selectedCar.accessRole === "owner";
  const mail = useInboundEmailQuery(car.id, owner && isOnline);
  const calendar = useCalendarFeedQuery(isOnline);
  const { channels, loadError } = useNotificationChannels(user.id, isOnline);
  const mcp = useQuery({
    queryKey: ["mobile-mcp-count", user.id],
    queryFn: async ({ signal }) => (await api.getMcpTokens(signal)).items.filter(item => Date.parse(item.expiresAt) > Date.now()).length,
    enabled: isOnline && setting !== "mcp", gcTime: 0, retry: false,
  });
  const connected = t("More.connected");
  const unavailable = t("More.unavailable");
  const offline = t("More.offline");
  const noEvents = user.notifications && !Object.entries(user.notifications).some(([key, active]) => key !== "aiInsights" && active);
  const channelStatus = !isOnline ? offline : loadError ? unavailable : undefined;
  const groups: [string, Row[]][] = [
    [t("More.app"), [
      { id: "reminders", icon: "bell", title: t("More.reminders"),
        right: channelStatus ?? (!channels ? undefined : noEvents ? t("More.noEventsSelected") : deliveryStatus(channels, t("More.noChannel"))) },
      { id: "language", icon: "globe", title: t("More.language"), right: language === "ru" ? "Русский" : "English" },
      { id: "region", icon: "ruler", title: t("RegionalSettings.regionAndUnits"), right: regional.distance === "mi" ? t("More.mi") : t("More.km") },
      ...(showInstall ? [{ id: "install" as const, icon: "download", title: t("More.installationAndOfflineMode") }] : []),
    ]],
    [t("More.sharing"), [{ id: "invite", icon: "export", title: t("More.shareTheApp") }]],
    [t("More.connections"), [
      { id: "telegram", icon: "send", title: t("More.telegramBot"), right: channelStatus ?? (!channels ? undefined : !channels.telegram.available ? unavailable : channels.telegram.enabled ? connected : t("NotificationChannelsSection.off")) },
      { id: "mail", icon: "mail", title: t("More.receiptEmail"), right: !owner || mail.isError ? unavailable : !isOnline ? offline : mail.data ? !mail.data.available ? unavailable : mail.data.address ? t("More.connected2") : t("More.notConnected2") : undefined },
      { id: "calendar", icon: "calendar", title: t("More.calendar"), right: !isOnline ? offline : calendar.isError ? unavailable : calendar.data ? calendar.data.active ? connected : t("More.notConnected") : undefined },
      { id: "shortcuts", icon: "sliders", title: t("More.shortcutsWatchAndSmartHome"), right: isArchived ? t("More.archived") : owner ? undefined : t("More.ownerOnly") },
      { id: "mcp", icon: "link", title: t("More.mcpAndAPI"), right: !isOnline ? offline : mcp.isError ? unavailable : mcp.data !== undefined ? (mcp.data > 0 ? tokenCount(mcp.data) : t("More.notConnected")) : undefined },
    ]],
    [t("More.securityAndData"), [
      { id: "security", icon: "lock", title: t("More.signInAndSessions") },
      ...(billingEnabled ? [{ id: "subscription" as const, icon: "shield", title: t("More.subscription") }] : []),
      { id: "export", icon: "export", title: t("More.export"), right: "CSV · Excel" },
      { id: "backup", icon: "shield", title: t("More.backup") },
    ]],
  ];
  const section = setting && groups.flatMap(([, rows]) => rows).find(row => row.id === setting);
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
      {id === "backup" && <p className="mobile-info text-label-copy leading-[1.45]">{t("More.youCanSaveYourExpenseJournalHereFull")}</p>}
      <CarDataSection section={id} open focusSection="garage" car={car} carLocked={!manageCar} onImportCsv={() => { close(); onImportCsv(); }}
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
      if (!mail.data?.available && !mail.data?.pendingDrafts.length) return <p role="status">{mail.isLoading ? t("More.loading") : t("More.receiptEmailIsNotConfiguredOnThisServer")}</p>;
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
      {groups.map(([name, rows]) => <section key={name} className="settings-group">
        <h2>{name}</h2>
        <GroupedList>{rows.map(row => <Fragment key={row.id}><ListRow data-report={row.id} aria-haspopup="dialog" onClick={() => openSetting(row.id)}>
          <span className="op-ico tint-fuel"><Glyph name={row.icon} /></span>
          <span className="r-main"><span className="r-title">{row.title}</span></span>
          {row.right && <span className="r-val soft">{row.right}</span>}
          <Glyph name="chevron-right" className="sm chev" />
        </ListRow>
          {row.id === "telegram" && communityUrl && <TelegramLink href={communityUrl} className="r-row">
            <span className="op-ico tint-fuel"><Glyph name="send" /></span>
            <span className="r-main"><span className="r-title">{t("UserProfile.checkInChannel")}</span></span>
            <Glyph name="arrow-up-right" className="sm chev" />
          </TelegramLink>}
          {row.id === "region" && supportUrl && <TelegramLink href={supportUrl} className="r-row">
            <span className="op-ico tint-fuel"><Glyph name="conversation" /></span>
            <span className="r-main"><span className="r-title">{t("TelegramLink.contactSupport")}</span></span>
            <Glyph name="arrow-up-right" className="sm chev" />
          </TelegramLink>}
        </Fragment>)}</GroupedList>
      </section>)}
    </div>
    {section && <SettingsSheet key={user.id + ":" + section.id} section={section} close={close}>
      {content(section.id)}
    </SettingsSheet>}
  </>;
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

export default function More(props: MoreProps) {
  const { page, car, navigate, openGarage, openProfile, setting, openSetting, canChooseGoal, goalActivation, runOnboardingAction, sheets } = useMobile();
  const [panel, setPanel] = useState<"family" | "inbox" | "goal" | null>(null);
  const partsHref = buildPartsAppHref({ carId: car.id });
  useEffect(() => {
    if (page === "market") navigateToApp(partsHref);
  }, [page, partsHref]);
  if (page === "market") return <>
    <MobileHead title={t("More.marketplace")} onBack={() => navigate("more")} />
    <p className="mobile-empty" role="status">{t("More.loading")}</p>
  </>;
  const activePanel = page === "profile" ? setting : panel;
  const close = () => page === "profile" ? openSetting() : setPanel(null);
  const actionSheet = activePanel === "family" ? (
    <MobileSheet className="mobile-profile-sheet" title={t("More.family")} onClose={close}>
      {props.renderProfile(() => { close(); navigate("garage"); }, "family")}
    </MobileSheet>
  ) : canChooseGoal && activePanel === "goal" ? (
    <MobileSheet title={t("onboarding.goalResume")} onClose={close}>
      <ActivationGoalPanel {...goalActivation} compact onSkipGoal={() => { close(); goalActivation.onSkipGoal(); }}
        onAction={action => { close(); runOnboardingAction(action); }} />
    </MobileSheet>
  ) : null;
  if (page === "profile") return <><Settings {...props} />{actionSheet}</>;
  return <>
    <MobileHead title={t("More.more")} />
    <div className="more-grid">
      <button type="button" className="more-road" data-route-opener="road" onClick={() => navigate("road")}>
        <Glyph name="map" /><b>{t("More.onTheRoad")}</b><RoadSummary carId={car.id} /><Glyph name="chevron-right" className="sm" />
      </button>
      <section className="more-group" aria-labelledby="more-vehicle-heading">
        <h2 id="more-vehicle-heading">{t("R5Account.moreVehicle")}</h2>
        <a href={partsHref} className="row-link" onClick={event => {
          if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || !isTelegramMiniApp()) return;
          event.preventDefault();
          navigateToApp(partsHref);
        }}><Glyph name="tag" /><b>{t("More.marketplace")}</b><small>{t("More.findProducts")}</small><Glyph name="arrow-up-right" className="sm more-arrow" /></a>
        <button type="button" data-action="garage-list" aria-haspopup="dialog" onClick={openGarage}><Glyph name="car" /><b>{t("More.myCars")}</b><small>{t("More.garage")}</small><Glyph name="chevron-right" className="sm more-arrow" /></button>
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
        {canChooseGoal && <button type="button" data-action="choose-goal" aria-haspopup="dialog" onClick={() => { goalActivation.onResumeGoal(); setPanel("goal"); }}>
          <Glyph name="checklist" /><b>{t("onboarding.goalResume")}</b><small>{t("Home.helpMeGetStarted")}</small><Glyph name="chevron-right" className="sm more-arrow" />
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
