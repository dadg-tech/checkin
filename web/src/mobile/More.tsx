import { SelectionPill } from "../lib/motion/SelectionPill.tsx";
import { lazy, Suspense, useLayoutEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import type { CarOption } from "@shared/types";
import type { ProfileSection } from "../components/UserProfile.tsx";
import { TelegramLink } from "../components/TelegramLink.tsx";
import { api, getErrorMessage } from "../lib/api.ts";
import { displayCarName } from "../lib/car-name.ts";
import { carChoiceLabel } from "../lib/garage-access.tsx";
import { language, t } from "../lib/i18n.ts";
import { ledgerLabel, formatOdometerKm } from "../lib/money.ts";
import { useCalendarFeedQuery, useInboundEmailQuery } from "../lib/queries.ts";
import { regional } from "../lib/regional.ts";
import { getTelegramWebApp } from "../lib/telegram.ts";
import { useMobile } from "./context.ts";
import { AvatarImage, Glyph, MobileHead, MobileSheet } from "./ui.tsx";
import "./More.css";

const CarDataSection = lazy(() => import("../features/garage/car-sheet/CarDataSection.tsx").then(m => ({ default: m.CarDataSection })));

type RenderProfile = (onClose: () => void, section?: ProfileSection) => ReactNode;
interface MoreProps {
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
  const { car, sheets, openTools, openSetup } = useMobile();
  const [manage, setManage] = useState(false);
  const stageButton = useRef<HTMLButtonElement>(null);
  const wasManaging = useRef(false);
  useLayoutEffect(() => {
    if (manage || wasManaging.current) stageButton.current?.focus();
    wasManaging.current = manage;
  }, [manage]);
  const manageTitle = t("More.manageGarage");
  return <MobileSheet title={manage ? manageTitle : t("More.vehicles")} onClose={onClose} className="mobile-profile-sheet more-garage-sheet"
    headerAction={manage && <button ref={stageButton} className="panel-close more-picker-back" type="button" aria-label={t("More.back")} onClick={() => setManage(false)}>
      <Glyph name="chevron-left" className="sm" />
    </button>}>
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
          <Glyph name="sliders" /><span>{t("App.garageSettings")}</span><Glyph name="chevron-right" />
        </button>
        <button ref={stageButton} className="auto-row" type="button" onClick={() => setManage(true)}>
          <Glyph name="plus" /><span>{manageTitle}<small>{t("More.addArchiveAndCompareVehicles")}</small></span><Glyph name="chevron-right" />
        </button>
        <button className="mobile-text-button" type="button" onClick={() => { onClose(); openTools("overview"); }}>{t("More.vehicleTools")}</button>
      </div>
    </div>}
  </MobileSheet>;
}

const picks = [t("More.oilFilter"), t("More.cabinAirFilter"), t("More.wiperBlades"), t("More.floorMats"), t("More.tireInflator")];

function Market() {
  const { car, back, inMiniApp } = useMobile();
  const input = useRef<HTMLInputElement>(null);
  const name = displayCarName(car.name);
  function search(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const text = input.current?.value.trim();
    if (!text) return;
    const url = new URL("https://market.yandex.ru/search");
    url.searchParams.set("text", text);
    const tg = inMiniApp && getTelegramWebApp();
    if (tg && tg.openLink) tg.openLink(url.href);
    else window.open(url.href, "_blank", "noopener,noreferrer");
  }
  return <>
    <MobileHead title={t("More.marketplace")} sub={name} onBack={back} />
    <form className="market-search" onSubmit={search}>
      <label htmlFor="market-query">{t("More.whatShouldWeFindFor")}{name}?</label>
      <input ref={input} id="market-query" className="input" type="search" name="text" placeholder={t("More.nameOrPartNumber")} maxLength={120} pattern={".*\\S.*"} required />
      <div className="market-picks">{picks.map(label => <button key={label} type="button" onClick={() => {
        if (!input.current) return;
        input.current.value = (label + " " + name).slice(0, 120);
        input.current.focus();
      }}><Glyph name="search" className="sm market-icon" />{label}</button>)}</div>
      <button type="submit" className="btn-primary">{t("More.searchYandexMarket")} <Glyph name="arrow-up-right" className="sm" /></button>
      <p>{t("More.anExternalSiteWillOpenCheckThePart")}</p>
    </form>
  </>;
}

type Setting = Exclude<ProfileSection, "garage" | "family"> | "telegram" | "export" | "backup";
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

function Settings({ renderProfile, botUsername, canInvite, onImportCsv }: MoreProps) {
  const { user, selectedCar, isOnline, isArchived, car, manageCar, back, platform, themePref, onChangeTheme } = useMobile();
  const [section, setSection] = useState<Row>();
  const owner = !isArchived && selectedCar.accessRole === "owner";
  const mail = useInboundEmailQuery(car.id, owner && isOnline);
  const calendar = useCalendarFeedQuery(isOnline);
  const mcp = useQuery({
    queryKey: ["mobile-mcp-count", user.id],
    queryFn: async ({ signal }) => (await api.getMcpTokens(signal)).items.filter(item => Date.parse(item.expiresAt) > Date.now()).length,
    enabled: isOnline && section?.id !== "mcp", gcTime: 0, retry: false,
  });
  const dark = themePref === "dark" || (themePref === "system" && document.documentElement.dataset.theme === "dark");
  const connected = t("More.connected");
  const unavailable = t("More.unavailable");
  const offline = t("More.offline");
  const groups: [string, Row[]][] = [
    [t("More.app"), [
      { id: "reminders", icon: "bell", title: t("More.reminders") },
      { id: "language", icon: "globe", title: t("More.language"), right: language === "ru" ? "Русский" : "English" },
      { id: "region", icon: "sliders", title: t("More.currencyAndUnits"), right: ledgerLabel("₽") + " · " + (regional.distance === "mi" ? t("More.mi") : t("More.km")) },
    ]],
    [t("More.sharing"), [{ id: "invite", icon: "person", title: t("More.inviteAFriend") }]],
    [t("More.connections"), [
      { id: "telegram", icon: "send", title: t("More.telegramBot"), right: user.telegramId ? connected : t("More.notConnected") },
      { id: "mail", icon: "mail", title: t("More.receiptEmail"), right: !owner || mail.isError ? unavailable : !isOnline ? offline : mail.data ? !mail.data.available ? unavailable : mail.data.address ? t("More.connected2") : t("More.notConnected2") : undefined },
      { id: "calendar", icon: "calendar", title: t("More.calendar"), right: !isOnline ? offline : calendar.isError ? unavailable : calendar.data ? calendar.data.active ? connected : t("More.notConnected") : undefined },
      { id: "mcp", icon: "link", title: t("More.mcpAndAPI"), right: !isOnline ? offline : mcp.data != null ? tokenCount(mcp.data) : undefined },
    ]],
    [t("More.securityAndData"), [
      { id: "security", icon: "lock", title: t("More.signInAndSessions") },
      { id: "export", icon: "export", title: t("More.export"), right: "CSV · Excel" },
      { id: "backup", icon: "shield", title: t("More.backup") },
    ]],
  ];
  const close = () => setSection(undefined);
  function content(id: Setting) {
    if (id === "telegram") return <div className="mobile-info">
      {user.telegramId > 0 && <p>Telegram ID · {user.telegramId}</p>}
      {botUsername ? <TelegramLink className="auto-row" href={"https://t.me/" + encodeURIComponent(botUsername.replace(/^@/, ""))}>
        <Glyph name="send" /><span>{t("More.openBot")}</span><Glyph name="arrow-up-right" />
      </TelegramLink> : <p>{t("More.theBotLinkIsNotConfigured")}</p>}
      <button type="button" className="auto-row" onClick={() => setSection(groups[0]![1][0])}><Glyph name="bell" /><span>{t("More.reminders")}</span><Glyph name="chevron-right" /></button>
    </div>;
    if (id === "export" || id === "backup") return <>
      {id === "backup" && <p className="mobile-info">{t("More.youCanSaveYourExpenseJournalHereFull")}</p>}
      <CarDataSection section={id} open focusSection="garage" car={car} carLocked={!manageCar} onImportCsv={() => { close(); onImportCsv(); }} />
    </>;
    if (id === "mail") {
      if (!owner) return <p className="mobile-info">{t("More.onlyTheOwnerOfAnActiveCarCan")}</p>;
      if (!isOnline) return <p role="status">{offline}</p>;
      if (mail.isError) return <div role="alert">{getErrorMessage(mail.error)} <button type="button" className="btn-ghost" onClick={() => void mail.refetch()}>{t("App.retry")}</button></div>;
      if (!mail.data?.available && !mail.data?.pendingDrafts.length) return <p role="status">{mail.isLoading ? t("More.loading") : t("More.receiptEmailIsNotConfiguredOnThisServer")}</p>;
    }
    return <>
      {id === "region" && <p className="mobile-info">{t("More.vehicleCurrency")} · {selectedCar.currency ?? "RUB"}</p>}
      {id === "language" && <p className="mobile-info">{t("More.currentLanguageEnglishSwitchTo")}</p>}
      {id === "invite" && !canInvite && <p className="mobile-info">{t("More.appInvitationsAreUnavailableForThisAccountYou")}</p>}
      {renderProfile(close, id === "invite" && !canInvite ? "family" : id)}
      {platform !== "mobile" && id === "security" && <button type="button" className="auto-row" aria-pressed={themePref === "system"} onClick={() => onChangeTheme("system")}>
        <Glyph name="sliders" /><span>{t("More.useSystemAppearance")}</span>{themePref === "system" && <Glyph name="check" />}
      </button>}
    </>;
  }
  return <>
    <MobileHead title={t("More.settings")} onBack={back} action={<div className="m-actions">
      <button className="m-icon theme-toggle" type="button" onClick={() => onChangeTheme(dark ? "light" : "dark")}
        aria-label={dark ? t("More.switchToLightTheme") : t("More.switchToDarkTheme")}>
        <Glyph key={String(dark)} name={dark ? "sun" : "moon"} />
      </button>
    </div>} />
    <div className="mobile-profile-id">
      <div className="avatar" aria-hidden="true"><AvatarImage /></div>
      <div><strong dir="auto">{user.displayName.trim() || t("UserProfile.telegramAccount")}</strong><p>{user.telegramId ? "Telegram ID · " + user.telegramId : t("UserProfile.account")}</p></div>
    </div>
    <div className="appearance" role="group" aria-label={t("More.appearance")}>
      {(["system", "light", "dark"] as const).map(pref => <button key={pref} type="button"
        aria-pressed={themePref === pref} onClick={() => onChangeTheme(pref)}>
        {themePref === pref && <SelectionPill id="appearance" />}
        {pref === "system" ? t("More.system") : pref === "light" ? t("App.light") : t("App.dark")}
      </button>)}
    </div>
    <div className="settings-groups">
      {groups.map(([name, rows]) => <section key={name} className="settings-group">
        <h2>{name}</h2>
        <div className="r-list mobile-flat-list">{rows.map(row => <button type="button" key={row.id} data-report={row.id} className="r-row" aria-haspopup="dialog" onClick={() => setSection(row)}>
          <span className="op-ico tint-fuel"><Glyph name={row.icon} /></span>
          <span className="r-main"><span className="r-title">{row.title}</span></span>
          {row.right && <span className="r-val soft">{row.right}</span>}
          <Glyph name="chevron-right" className="sm chev" />
        </button>)}</div>
      </section>)}
    </div>
    {section && <MobileSheet title={section.title} className="mobile-profile-sheet" onClose={close}>
      <Suspense fallback={<p role="status">{t("More.loading")}</p>}>{content(section.id)}</Suspense>
    </MobileSheet>}
  </>;
}

export default function More(props: MoreProps) {
  const { page, navigate, openGarage, openProfile } = useMobile();
  const [family, setFamily] = useState(false);
  if (page === "market") return <Market />;
  if (page === "profile") return <Settings {...props} />;
  const close = () => setFamily(false);
  return <>
    <MobileHead title={t("More.more")} action={null} />
    <div className="more-grid">
      <button type="button" className="more-road" onClick={() => navigate("road")}>
        <Glyph name="map" /><b>{t("More.onTheRoad")}</b><small>{t("More.parkingAndTrips")}</small><Glyph name="chevron-right" className="sm" />
      </button>
      <button type="button" onClick={() => navigate("market")}><Glyph name="tag" /><b>{t("More.marketplace")}</b><small>{t("More.findProducts")}</small><Glyph name="chevron-right" className="sm more-arrow" /></button>
      <button type="button" data-action="garage-list" onClick={openGarage}><Glyph name="car" /><b>{t("More.myCars")}</b><small>{t("More.garage")}</small><Glyph name="chevron-right" className="sm more-arrow" /></button>
      <button type="button" data-report="family" onClick={() => setFamily(true)}><Glyph name="users" /><b>{t("More.family")}</b><small>{t("More.sharing")}</small><Glyph name="chevron-right" className="sm more-arrow" /></button>
      <button type="button" data-route="profile" onClick={openProfile}><Glyph name="sliders" /><b>{t("More.settings")}</b><small>{t("More.profileAndConnections")}</small><Glyph name="chevron-right" className="sm more-arrow" /></button>
    </div>
    {family && <MobileSheet className="mobile-profile-sheet" title={t("More.family")} onClose={close}>{props.renderProfile(close, "family")}</MobileSheet>}
  </>;
}
