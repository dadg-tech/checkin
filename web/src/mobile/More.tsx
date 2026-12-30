import "../styles/records.css";
import "../styles/secondary.css";
import { GlassButton } from "../ui/GlassSurface.tsx";
import { GroupedList, ListRow } from "../ui/GroupedList.tsx";
import { Menu } from "../ui/Menu.tsx";
import { useResolvedTheme } from "../lib/theme.ts";
import { Fragment, lazy, Suspense, useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import type { CarOption } from "@shared/types";
import type { PwaInstallState } from "../lib/pwa.ts";
import type { ProfileSection } from "../components/UserProfile.tsx";
import { TelegramLink } from "../components/TelegramLink.tsx";
import { api, getErrorMessage } from "../lib/api.ts";
import { useAppInfo } from "../lib/app-info.ts";
import { carChoiceLabel } from "../lib/garage-access.tsx";
import { navigateToApp } from "../lib/host-bridge.ts";
import { language, t } from "../lib/i18n.ts";
import { ledgerLabel, formatOdometerKm } from "../lib/money.ts";
import { useCalendarFeedQuery, useInboundEmailQuery, useParkingQuery, useTripsQuery } from "../lib/queries.ts";
import { deliveryStatus, useNotificationChannels } from "../lib/notification-channels.ts";
import { regional } from "../lib/regional.ts";
import { shareLink } from "../lib/share-link.ts";
import { buildPartsAppHref } from "../lib/shop-links.ts";
import { isTelegramMiniApp } from "../lib/telegram.ts";
import { useMobile } from "./context.ts";
import { AvatarImage, Glyph, MobileHead, MobileSheet } from "./ui.tsx";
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
  const stageButton = useRef<HTMLButtonElement>(null);
  const wasManaging = useRef(false);
  useLayoutEffect(() => {
    if (manage || wasManaging.current) stageButton.current?.focus();
    wasManaging.current = manage;
  }, [manage]);
  const manageTitle = t("More.manageGarage");
  return <MobileSheet title={manage ? manageTitle : t("More.vehicles")} onClose={onClose} className="mobile-profile-sheet more-garage-sheet"
    headerAction={manage && <GlassButton ref={stageButton} className="panel-close more-picker-back" type="button" aria-label={t("More.back")} onClick={() => setManage(false)}>
      <Glyph name="back" className="sm" />
    </GlassButton>}>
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
        <button className="auto-row" type="button" onClick={() => { onClose(); sheets.handleOpenCarSheet("garage"); }}>
          <Glyph name="sliders" /><span>{t("More.carDetails")}</span><Glyph name="chevron-right" />
        </button>
        <button ref={stageButton} className="auto-row" type="button" onClick={() => setManage(true)}>
          <Glyph name="plus" /><span>{t("More.addAndArchiveCars")}{cars.length > 1 && <small>{t("More.compareExpenses")}</small>}</span><Glyph name="chevron-right" />
        </button>
        <button className="auto-row" type="button" onClick={() => { onClose(); openServiceBook(); }}>
          <Glyph name="journal" /><span>{t("More.serviceBookAndQR")}</span><Glyph name="chevron-right" />
        </button>
        <button className="auto-row" type="button" onClick={() => { onClose(); sheets.handleOpenCarSheet("passport"); }}>
          <Glyph name="doc" /><span>{t("CarPassportSection.vehiclePassport")}</span><Glyph name="chevron-right" />
        </button>
        <button className="auto-row" type="button" onClick={() => { onClose(); sheets.handleOpenCheatSheet(); }}>
          <Glyph name="checklist" /><span>{t("More.oilsBulbsAndTires")}</span><Glyph name="chevron-right" />
        </button>
      </div>
    </div>}
  </MobileSheet>;
}

type Setting = Exclude<ProfileSection, "garage" | "family"> | "telegram" | "export" | "backup" | "install";
interface Row {
  id: Setting;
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
  const url = botUsername ? "https://t.me/" + encodeURIComponent(botUsername.replace(/^@/, "")) : window.location.origin;
  return <div className="mobile-info text-label-copy leading-[1.45]">
    <p>{t("More.appInvitationsAreUnavailableForThisAccountYou2")}</p>
    <button type="button" className="auto-row" onClick={() => {
      void shareLink(url, isTelegramMiniApp(), t("FriendInvitePrompt.checkIn"), t("More.linkCopied")).then(setStatus);
    }}><Glyph name="export" /><span>{t("More.shareLink")}<small>{url}</small></span></button>
    {status && <p role="status">{status}</p>}
  </div>;
}

function Settings({ installState, renderProfile, botUsername, canInvite, onImportCsv }: MoreProps) {
  const { user, selectedCar, isOnline, isArchived, car, manageCar, back, themePref, onChangeTheme } = useMobile();
  const [section, setSection] = useState<Row>();
  const communityUrl = useAppInfo()?.communityUrl;
  const owner = !isArchived && selectedCar.accessRole === "owner";
  const mail = useInboundEmailQuery(car.id, owner && isOnline);
  const calendar = useCalendarFeedQuery(isOnline);
  const { channels, loadError } = useNotificationChannels(user.id, isOnline);
  const reminderStatusId = useId();
  const dark = useResolvedTheme(themePref) === "dark";
  const mcp = useQuery({
    queryKey: ["mobile-mcp-count", user.id],
    queryFn: async ({ signal }) => (await api.getMcpTokens(signal)).items.filter(item => Date.parse(item.expiresAt) > Date.now()).length,
    enabled: isOnline && section?.id !== "mcp", gcTime: 0, retry: false,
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
      { id: "region", icon: "ruler", title: t("More.currencyAndUnits"), right: ledgerLabel(selectedCar.currency ?? "RUB") + " · " + (regional.distance === "mi" ? t("More.mi") : t("More.km")) },
      ...(installState.kind === "telegram" ? [] : [{ id: "install" as const, icon: "download", title: t("More.installationAndOfflineMode") }]),
    ]],
    [t("More.sharing"), [{ id: "invite", icon: "export", title: t("More.shareTheApp") }]],
    [t("More.connections"), [
      { id: "telegram", icon: "send", title: t("More.telegramBot"), right: channelStatus ?? (!channels ? undefined : !channels.telegram.available ? unavailable : channels.telegram.enabled ? connected : t("NotificationChannelsSection.off")) },
      { id: "mail", icon: "mail", title: t("More.receiptEmail"), right: !owner || mail.isError ? unavailable : !isOnline ? offline : mail.data ? !mail.data.available ? unavailable : mail.data.address ? t("More.connected2") : t("More.notConnected2") : undefined },
      { id: "calendar", icon: "calendar", title: t("More.calendar"), right: !isOnline ? offline : calendar.isError ? unavailable : calendar.data ? calendar.data.active ? connected : t("More.notConnected") : undefined },
      { id: "shortcuts", icon: "sliders", title: t("More.shortcutsWatchAndSmartHome") },
      { id: "mcp", icon: "link", title: t("More.mcpAndAPI"), right: !isOnline ? offline : mcp.isError ? unavailable : mcp.data !== undefined ? (mcp.data > 0 ? tokenCount(mcp.data) : t("More.notConnected")) : undefined },
    ]],
    [t("More.securityAndData"), [
      { id: "security", icon: "lock", title: t("More.signInAndSessions") },
      { id: "export", icon: "export", title: t("More.export"), right: "CSV · Excel" },
      { id: "backup", icon: "shield", title: t("More.backup") },
    ]],
  ];
  const close = () => setSection(undefined);
  function content(id: Setting) {
    if (id === "invite" && !canInvite) return <ShareApp botUsername={botUsername} />;
    if (id === "install") return <PwaPanel install={installState} online={isOnline} />;
    if (id === "telegram") return <div className="mobile-info text-label-copy leading-[1.45]">
      {user.telegramId > 0 && <p>Telegram ID · {user.telegramId}</p>}
      {botUsername ? <TelegramLink className="auto-row" href={"https://t.me/" + encodeURIComponent(botUsername.replace(/^@/, ""))}>
        <Glyph name="send" /><span>{t("More.openBot")}</span><Glyph name="arrow-up-right" />
      </TelegramLink> : <p>{t("More.theBotLinkIsNotConfigured")}</p>}
      <button type="button" className="auto-row" onClick={() => setSection(groups.flatMap(([, rows]) => rows).find(row => row.id === "reminders"))}><Glyph name="bell" /><span>{t("More.reminders")}</span><Glyph name="chevron-right" /></button>
    </div>;
    if (id === "export" || id === "backup") return <>
      {id === "backup" && <p className="mobile-info text-label-copy leading-[1.45]">{t("More.youCanSaveYourExpenseJournalHereFull")}</p>}
      <CarDataSection section={id} open focusSection="garage" car={car} carLocked={!manageCar} onImportCsv={() => { close(); onImportCsv(); }} />
    </>;
    if (id === "mail") {
      if (!owner) return <p className="mobile-info text-label-copy leading-[1.45]">{t("More.onlyTheOwnerOfAnActiveCarCan")}</p>;
      if (!isOnline) return <p role="status">{offline}</p>;
      if (mail.isError) return <div role="alert">{getErrorMessage(mail.error)} <button type="button" className="btn-ghost" onClick={() => void mail.refetch()}>{t("App.retry")}</button></div>;
      if (!mail.data?.available && !mail.data?.pendingDrafts.length) return <p role="status">{mail.isLoading ? t("More.loading") : t("More.receiptEmailIsNotConfiguredOnThisServer")}</p>;
    }
    return <>
      {id === "region" && <p className="mobile-info text-label-copy leading-[1.45]">{t("More.vehicleCurrency")} · {selectedCar.currency ?? "RUB"}</p>}
      {id === "language" && <p className="mobile-info text-label-copy leading-[1.45]">{t("More.currentLanguageEnglishSwitchTo")}</p>}
      {renderProfile(close, id)}
    </>;
  }
  return <>
    <MobileHead title={t("More.settings")} onBack={back} action={<Menu
      label={t("More.appearance")} trigger={<Glyph name={dark ? "sun" : "moon"} />}
      value={themePref} onChange={onChangeTheme}
      items={[["system", t("More.system")], ["light", t("App.light")], ["dark", t("App.dark")]] as const}
    />} />
    <div className="mobile-profile-id">
      <div className="avatar" aria-hidden="true"><AvatarImage /></div>
      <div><strong dir="auto">{user.displayName.trim() || t("UserProfile.telegramAccount")}</strong><p>{user.telegramId ? "Telegram ID · " + user.telegramId : t("UserProfile.account")}</p></div>
    </div>
    <div className="settings-groups">
      {groups.map(([name, rows]) => <section key={name} className="settings-group">
        <h2>{name}</h2>
        <GroupedList>{rows.map(row => <Fragment key={row.id}><ListRow data-report={row.id} aria-haspopup="dialog"
          aria-label={row.id === "reminders" ? row.title : undefined}
          aria-describedby={row.id === "reminders" && row.right ? reminderStatusId : undefined} onClick={() => setSection(row)}>
          <span className="op-ico tint-fuel"><Glyph name={row.icon} /></span>
          <span className="r-main"><span className="r-title">{row.title}</span></span>
          {row.right && <span className="r-val soft" id={row.id === "reminders" ? reminderStatusId : undefined}>{row.right}</span>}
          <Glyph name="chevron-right" className="sm chev" />
        </ListRow>
          {row.id === "telegram" && communityUrl && <TelegramLink href={communityUrl} className="r-row">
            <span className="op-ico tint-fuel"><Glyph name="send" /></span>
            <span className="r-main"><span className="r-title">{t("UserProfile.checkInChannel")}</span></span>
            <Glyph name="arrow-up-right" className="sm chev" />
          </TelegramLink>}
        </Fragment>)}</GroupedList>
      </section>)}
    </div>
    {section && <MobileSheet title={section.title} className="mobile-profile-sheet" onClose={close}>
      <Suspense fallback={<p role="status">{t("More.loading")}</p>}>{content(section.id)}</Suspense>
    </MobileSheet>}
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
  const { page, car, navigate, openGarage, openProfile } = useMobile();
  const [family, setFamily] = useState(false);
  const partsHref = buildPartsAppHref({ carId: car.id });
  useEffect(() => {
    if (page === "market") navigateToApp(partsHref);
  }, [page, partsHref]);
  if (page === "market") return <>
    <MobileHead title={t("More.marketplace")} onBack={() => navigate("more")} />
    <p className="mobile-empty" role="status">{t("More.loading")}</p>
  </>;
  if (page === "profile") return <Settings {...props} />;
  const close = () => setFamily(false);
  return <>
    <MobileHead title={t("More.more")} />
    <div className="more-grid">
      <button type="button" className="more-road" onClick={() => navigate("road")}>
        <Glyph name="map" /><b>{t("More.onTheRoad")}</b><RoadSummary carId={car.id} /><Glyph name="chevron-right" className="sm" />
      </button>
      <button type="button" onClick={() => navigateToApp(partsHref)}><Glyph name="tag" /><b>{t("More.marketplace")}</b><small>{t("More.findProducts")}</small><Glyph name="arrow-up-right" className="sm more-arrow" /></button>
      <button type="button" data-action="garage-list" aria-haspopup="dialog" onClick={openGarage}><Glyph name="car" /><b>{t("More.myCars")}</b><small>{t("More.garage")}</small><Glyph name="chevron-right" className="sm more-arrow" /></button>
      <button type="button" data-report="family" aria-haspopup="dialog" onClick={() => setFamily(true)}><Glyph name="users" /><b>{t("More.family")}</b><small>{t("More.sharing")}</small><Glyph name="chevron-right" className="sm more-arrow" /></button>
      <button type="button" data-route="profile" onClick={openProfile}><Glyph name="sliders" /><b>{t("More.settings")}</b><small>{t("More.profileAndConnections")}</small><Glyph name="chevron-right" className="sm more-arrow" /></button>
    </div>
    {family && <MobileSheet className="mobile-profile-sheet" title={t("More.family")} onClose={close}>{props.renderProfile(close, "family")}</MobileSheet>}
  </>;
}
