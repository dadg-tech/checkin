import { ChoiceGroup } from "../../ui/ChoiceGroup.tsx";
import { Icon } from "../../ui/Icon.tsx";
import { t } from "../../lib/i18n.ts";
import { lazy, Suspense, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useEventListener } from "usehooks-ts";
import type { CarOption, CarResponse, ServiceLog, ServiceZone, SessionResponse, WorkOrderLine } from "@shared/types";
import { Sheet } from "../../ui/Sheet.tsx";
import { useDiscardChanges } from "../../ui/useDiscardChanges.tsx";
import { ServiceLogSheet } from "../../components/ServiceLogSheet.tsx";
import { AutodocLink, ShopLink } from "../../components/ShopLinks.tsx";
import { TireSets } from "../../components/TireSets.tsx";
import { Parts, type InstallationEvents } from "../../components/ownership/Parts.tsx";
import { PartsCartImport, PartsCartSession } from "../../components/ownership/PartsCartImport.tsx";
import type { VisitPayment } from "../../components/ownership/ServicePayment.tsx";
import { isConnectionError } from "../../lib/api.ts";
import { browserAccountKey } from "../../lib/browser-account.ts";
import { writeWorkshopDraft } from "../../lib/visit-draft.ts";
import { CarScopeContext, createCarScope } from "../../lib/car-scope.ts";
import { accountReadOnly, carAccessState, carChoiceLabel, GarageAccessProvider, useGarageAccess } from "../../lib/garage-access.tsx";
import { bindBackButton, copyText, navigateToApp, openExternalUrl } from "../../lib/host-bridge.ts";
import { setWorkspaceCurrency } from "../../lib/money.ts";
import {
  useCarPassportQuery, useCarQuery, useCarsQuery, useMiniAppLoginMutation, usePartsPlanQuery, usePartsQuery,
  useSessionQuery, useSuppliesQuery,
} from "../../lib/queries.ts";
import { zoneIds } from "../../lib/service-map.ts";
import { inferZoneFromWork, supplyPart } from "../../lib/supply-match.ts";
import {
  AUTODOC_VIN_CATALOG_URL, buildAutodocPartUrl, buildKolesaDaromServiceUrl, parsePartsStartParam, type PartsTab,
} from "../../lib/shop-links.ts";
import { useThemeEffect } from "../../app/useAppEnvironment.ts";
import { loadThemePreference } from "../../lib/theme.ts";
import { useOptionalWorkspaceSession } from "../../lib/workspace-session.ts";
import {
  getMiniAppInitData, getMiniAppStartParam, initTelegramWebApp, isTelegramMiniApp,
} from "../../lib/telegram.ts";

const panel = "parts-panel mb-3 rounded-card bg-(--surface-1) [border:1px_solid_var(--line)] [box-shadow:var(--elev-1)] wrap-anywhere";
const contentPanel = `${panel} grid gap-3 p-4`;
const control = "parts-control min-h-tap rounded-(--control-radius) bg-panel px-3 py-2 text-content [border:1px_solid_var(--line)] font-[number:var(--weight-semibold)]";
const controlButton = `${control} inline-flex items-center justify-center justify-self-start gap-1 text-[length:var(--text-label)]`;

const ServicePayment = lazy(() => import("../../components/ownership/ServicePayment.tsx").then(m => ({ default: m.ServicePayment })));
const WorkOrderCommitSheet = lazy(() => import("../../components/ownership/WorkOrderCommitSheet.tsx"));

function readSelection() {
  const query = new URLSearchParams(window.location.search);
  const start = getMiniAppStartParam() ?? query.get("tgWebAppStartParam")
    ?? new URLSearchParams(window.location.hash.slice(1)).get("tgWebAppStartParam");
  const launch = parsePartsStartParam(start ?? query.get("startapp"));
  const carId = query.has("car") ? Number(query.get("car")) : launch?.carId;
  const tab: PartsTab = (query.get("tab") ?? launch?.tab) === "tires" ? "tires" : "parts";
  const launched = !query.has("car") ? launch : undefined;
  const zone = zoneIds.find(value => value === (query.get("zone") ?? launched?.zone));
  const supply = Number(query.get("supply") ?? launched?.supplyId);
  const supplyId = tab === "parts" && !zone && Number.isSafeInteger(supply) && supply > 0 ? supply : undefined;
  return { carId, tab, zone, supplyId };
}

function preventDeparture(event: BeforeUnloadEvent) {
  event.preventDefault();
  event.returnValue = true;
}

export function usePartsDepartureGuard(active: boolean) {
  useEffect(() => {
    if (!active) return;
    window.addEventListener("beforeunload", preventDeparture);
    return () => window.removeEventListener("beforeunload", preventDeparture);
  }, [active]);
}

export function PartsApp() {
  const session = useSessionQuery();
  const login = useMiniAppLoginMutation();
  const attempted = useRef("");
  const [sdkReady, setSdkReady] = useState(0);
  const [theme, setTheme] = useState(loadThemePreference);
  useThemeEffect(theme, sdkReady);
  const [requestedSelection, setSelection] = useState(readSelection);
  const [accountChanging, setAccountChanging] = useState(false);
  const [dirty, setDirty] = useState(false);
  const [busy, setBusy] = useState(false);
  const launchData = getMiniAppInitData();
  const user = session.data?.user;
  const signedLaunch = isTelegramMiniApp() && Boolean(launchData || session.data?.authModes.telegramMiniApp);
  const loginUserId = login.data?.authenticated ? login.data.user?.id : undefined;
  const verified = Boolean(launchData && login.variables === launchData && loginUserId === user?.id && loginUserId !== undefined);

  useEffect(() => initTelegramWebApp(() => {
    setSdkReady(tick => tick + 1);
    setSelection(readSelection());
  }), []);
  useEffect(() => {
    if (launchData && attempted.current !== launchData) {
      attempted.current = launchData;
      login.mutate(launchData);
    }
  }, [launchData, login.mutate]);
  useEffect(() => {
    function onStorage(event: StorageEvent) {
      setTheme(loadThemePreference());
      if (event.key !== browserAccountKey && event.key !== null) return;
      setAccountChanging(true);
      void session.refetch().finally(() => setAccountChanging(false));
    }
    window.addEventListener("storage", onStorage);
    const onPopState = () => setSelection(readSelection());
    window.addEventListener("popstate", onPopState);
    return () => {
      window.removeEventListener("storage", onStorage);
      window.removeEventListener("popstate", onPopState);
    };
  }, [session.refetch]);

  const authenticated = session.data?.authenticated && user && (!signedLaunch || verified)
    && !session.data.transferPending;
  const carsQuery = useCarsQuery(user?.id ?? 0, Boolean(authenticated) && !accountChanging);
  const cars = carsQuery.data?.cars ?? [];
  const waitingForLogin = Boolean(launchData && login.variables !== launchData);
  const selectedCar = !authenticated || accountChanging ? undefined : requestedSelection.carId === undefined
    ? cars.find(car => !car.archivedAt) ?? cars[0] : cars.find(car => car.id === requestedSelection.carId);
  const garageHref = selectedCar ? `/?car=${selectedCar.id}` : "/";
  const { requestClose, requestLeave, discardDialog } = useDiscardChanges({
    dirty, busy, onClose: () => {
      window.removeEventListener("beforeunload", preventDeparture);
      navigateToApp(garageHref);
    },
  });
  useEffect(() => bindBackButton(requestClose), [requestClose, sdkReady]);
  usePartsDepartureGuard(dirty || busy);

  function select(carId: number, tab: PartsTab, zone?: ServiceZone) {
    const url = new URL(window.location.href);
    url.searchParams.set("car", String(carId));
    url.searchParams.set("tab", tab);
    if (zone) url.searchParams.set("zone", zone);
    else url.searchParams.delete("zone");
    const supplyId = carId === requestedSelection.carId && !zone ? requestedSelection.supplyId : undefined;
    if (supplyId && tab === "parts") url.searchParams.set("supply", String(supplyId));
    else url.searchParams.delete("supply");
    window.history.replaceState(window.history.state, "", url);
    setSelection({ carId, tab, zone, supplyId });
  }

  return <main className="parts-app mx-auto w-full max-w-[47rem] pt-[calc(var(--safe-top)+var(--space-3))] pr-[max(var(--safe-right),var(--space-3))] pb-[calc(var(--safe-bottom)+var(--space-6))] pl-[max(var(--safe-left),var(--space-3))]">
    <header className="mb-3 flex gap-2">
      <button type="button" className={controlButton} disabled={busy} onClick={requestClose}><Icon name="back" size={16} /> {t("PartsApp.garage")}</button>
      {authenticated && !accountChanging && cars.length > 0 && <select className={`${control} min-w-0 flex-1`} aria-label={t("PartsApp.vehicle")} value={selectedCar?.id ?? ""}
        disabled={busy} onChange={event => {
          const carId = Number(event.target.value);
          requestLeave(() => select(carId, requestedSelection.tab));
        }}>
        {!selectedCar && <option value="" disabled>{t("R5Parts.chooseVehicle")}</option>}
        {cars.map(car => <option value={car.id} key={car.id}>{carChoiceLabel(car)}{car.archivedAt ? t("PartsApp.archived") : ""}</option>)}
      </select>}
    </header>
    {session.isPending || accountChanging || waitingForLogin || login.isPending || (authenticated && carsQuery.isPending)
      ? <p role="status">{session.isPaused || login.isPaused || carsQuery.isPaused ? t("App.waitingForConnection") : t("PartsApp.loadingGarage")}</p>
      : (session.isError || (authenticated && carsQuery.isError && !carsQuery.data)) ? <section className={contentPanel}>
        <h1 className="m-0 text-[length:var(--text-title)]">{t("PartsApp.garageUnavailable")}</h1>
        <button type="button" className={controlButton} onClick={() => void (session.isError ? session.refetch() : carsQuery.refetch())}>{t("PartsApp.retry")}</button>
      </section> : !authenticated ? <section className={contentPanel}>
        <h1 className="m-0 text-[length:var(--text-title)]">{t("PartsApp.signInToYourGarage")}</h1>
        <p className="m-0">{t("PartsApp.signInToCheckInToSeeParts")}</p>
        <button type="button" className={controlButton} onClick={() => navigateToApp("/")}>{t("PartsApp.goToGarage")}</button>
      </section> : selectedCar && session.data
        ? <CarWorkspace key={`${user.id}:${selectedCar.id}:${selectedCar.currency}`} session={session.data} userId={user.id}
            installationEvents={{ onDirty: setDirty, onBusy: setBusy }}
            car={selectedCar} tab={requestedSelection.tab} zone={requestedSelection.zone}
            onTabChange={tab => select(selectedCar.id, tab, requestedSelection.zone)}
            supplyId={selectedCar.id === requestedSelection.carId ? requestedSelection.supplyId : undefined} />
        : <section className={contentPanel}>
          <h1 className="m-0 text-[length:var(--text-title)]">{requestedSelection.carId === undefined
            ? t("PartsApp.noCarsInYourGarageYet") : t("R5Parts.unavailableVehicle")}</h1>
          {requestedSelection.carId !== undefined && <p className="m-0">{cars.length
            ? t("R5Parts.chooseAnotherVehicle") : t("PartsApp.noCarsInYourGarageYet")}</p>}
        </section>}
    {discardDialog}
  </main>;
}

interface CatalogProps {
  tab: PartsTab;
  onTabChange: (tab: PartsTab) => void;
  installationEvents: InstallationEvents;
  zone?: ServiceZone;
  supplyId?: number;
}

function CarWorkspace({ session, userId, car, ...catalog }: CatalogProps & {
  session: SessionResponse; userId: number; car: CarOption;
}) {
  const scope = useMemo(() => createCarScope(userId, car.id, car.currency), [userId, car.id, car.currency]);
  const [displayCurrency, setDisplayCurrency] = useState<string>();
  useLayoutEffect(() => {
    setWorkspaceCurrency(scope.currency);
    setDisplayCurrency(scope.currency);
    return () => setWorkspaceCurrency("RUB");
  }, [scope.currency]);
  if (displayCurrency !== scope.currency) return null;
  const permissions = carAccessState(car, accountReadOnly(session.access));
  return <CarScopeContext.Provider value={scope}>
    <GarageAccessProvider value={{
      ...permissions,
      ...(car.archivedAt ? { manageCar: false, readOnly: true } : {}),
      userId, canSubscribe: false, invitationsEnabled: false, onRefresh: () => {}, refreshing: false,
    }}>
      <PartsCatalog {...catalog} cpaTemplate={session.shopLinks?.kolesaDaromCpaTemplate} />
    </GarageAccessProvider>
  </CarScopeContext.Provider>;
}

export function PartsCatalog({ onTabChange, ...content }: CatalogProps & { cpaTemplate?: string }) {
  return <>
    <ChoiceGroup className="parts-app-tabs mb-3" label={t("PartsApp.partsAndTires")}
      choices={["parts", "tires"]} value={content.tab} onChange={onTabChange}>
      {tab => tab === "parts" ? t("PartsApp.partsAutodoc") : t("PartsApp.tiresKolesaDarom")}
    </ChoiceGroup>
    <PartsCartSession tires={content.tab === "tires"}>
      <CarContent {...content} />
    </PartsCartSession>
  </>;
}

function CarContent({ tab, zone, supplyId, cpaTemplate, installationEvents }: Omit<CatalogProps, "onTabChange"> & { cpaTemplate?: string }) {
  const car = useCarQuery();
  const [offline, setOffline] = useState(() => !navigator.onLine);
  // Keep visited panels subscribed. The parts and service-map queries discard data on the last unsubscribe.
  const [visited, setVisited] = useState<Record<PartsTab, boolean>>({ parts: false, tires: false });
  useEffect(() => {
    setVisited(previous => previous[tab] ? previous : { ...previous, [tab]: true });
  }, [tab]);
  useEventListener("online", () => setOffline(false));
  useEventListener("offline", () => setOffline(true));
  if (car.isError && (!car.data || !isConnectionError(car.error))) return <p role="alert">{t("PartsApp.couldNotLoadTheCar")}{" "}
    <button type="button" className={controlButton} onClick={() => void car.refetch()}>{t("PartsApp.retry")}</button>
  </p>;
  if (!car.data) return <p role="status">{car.isPaused || offline ? t("App.waitingForConnection") : t("PartsApp.loadingCar")}</p>;
  return <>
    {(visited.parts || tab === "parts") && <div hidden={tab !== "parts"}>
      <PartsScreen car={car.data} zone={zone} supplyId={supplyId} installationEvents={installationEvents} />
    </div>}
    {(visited.tires || tab === "tires") && <div hidden={tab !== "tires"} className={`${panel} ownership p-4 ${tab === "tires" ? "grid" : "hidden"}`}>
      <TireSets car={car.data} isOffline={offline} shop={{ cpaTemplate }} />
      <div className="own-actions">
        <ShopLink href={buildKolesaDaromServiceUrl(cpaTemplate)}>{t("PartsApp.tireFittingAtKolesaDarom")}</ShopLink>
      </div>
      <PartsCartImport busy={offline} tires />
    </div>}
  </>;
}

function PartsScreen({ car, zone, supplyId, installationEvents }: {
  car: CarResponse; zone?: ServiceZone; supplyId?: number; installationEvents: InstallationEvents;
}) {
  const embedded = !!useOptionalWorkspaceSession();
  const PackageHeading = embedded ? "h2" : "h1";
  const { editor, manageCar } = useGarageAccess();
  const passport = useCarPassportQuery(!editor);
  const parts = usePartsQuery();
  const plan = usePartsPlanQuery(!editor);
  const supplies = useSuppliesQuery(!editor);
  const [notice, setNotice] = useState("");
  const [log, setLog] = useState<ServiceLog | null>(null);
  const [installation, setInstallation] = useState<WorkOrderLine>();
  const [savedInstallation, setSavedInstallation] = useState<number>();
  const [payment, setPayment] = useState<VisitPayment>();
  const [busy, setBusy] = useState(false);
  const [dirty, setDirty] = useState(false);
  const [orderDraft, setOrderDraft] = useState<string>();

  const rows = [
    ...(plan.data?.items ?? []).filter(item => !zone || item.zone === zone)
      .map(item => ({ ...item, key: `plan:${item.id}`, badge: t("PartsApp.planned") })),
    ...(parts.data?.items ?? []).filter(item => !zone || item.zone === zone)
      .map(item => ({ ...item, key: `part:${item.id}`, badge: "" })),
    ...(!zone ? (supplies.data?.items ?? []).map(item => ({
      ...supplyPart(item.name), key: `supply:${item.id}`,
      manufacturer: "", badge: item.quantity === 0 ? t("PartsApp.outOfStock") : "",
    })) : []),
  ].filter(row => row.sku || row.badge);
  const articles = [...new Set(rows.flatMap(row => buildAutodocPartUrl({ sku: row.sku }) ? [row.sku.trim()] : []))];
  const queries = [parts, ...(!editor ? [plan, ...(!zone ? [supplies] : [])] : [])];
  const pending = queries.some(query => query.isPending);
  const paused = queries.some(query => query.isPending && query.isPaused);
  const errors = queries.filter(query => query.isError);
  const emptyKit = !rows.length && !pending && !errors.length;
  const vin = passport.data?.vin?.trim();
  const closeVisit = () => { setInstallation(undefined); setPayment(undefined); };
  const { requestClose, discardDialog } = useDiscardChanges({
    open: !!installation && manageCar, busy, dirty: dirty || !!orderDraft, telegram: true,
    onClose: () => {
      if (orderDraft) writeWorkshopDraft(orderDraft, undefined);
      closeVisit();
    },
  });
  const supply = !editor && supplyId ? supplies.data?.items.find(item => item.id === supplyId) : undefined;
  const restock = supply && supplyPart(supply.name);
  const loadingSupply = !editor && supplyId && supplies.isPending;
  const details = <section key="vehicle-tools" className={contentPanel}>
    <h2 className="m-0 text-[length:var(--text-body)]">{t("PartsApp.vehicleDetails")}</h2>
    <Parts key={`${supply?.id}:${savedInstallation}`} car={car} zone={restock ? inferZoneFromWork(restock.name) : zone} restock={restock}
      standalone editInSheet={embedded} {...installationEvents} onOpenServiceLog={setLog} onVisit={setInstallation} />
  </section>;

  const toolsFirst = !!supply || (!loadingSupply && emptyKit);
  return <div className="parts-content ownership">
    {toolsFirst && details}
    {supplyId && !supply && supplies.isSuccess && <p role="status">{t("PartsApp.supplyUnavailable")}</p>}
    <section className={emptyKit ? `${panel} flex flex-wrap items-baseline justify-between gap-3 px-4 py-3` : contentPanel}
      aria-labelledby="parts-package" data-empty-kit={emptyKit || undefined}>
      <PackageHeading id="parts-package" className={emptyKit ? "m-0 text-[length:var(--text-body)]" : "m-0 text-[length:var(--text-title)]"}>{emptyKit ? t("PartsApp.serviceKit") : t("PartsApp.serviceKitConsumables")}</PackageHeading>
      {pending && <p role="status">{paused ? t("App.waitingForConnection") : t("PartsApp.loadingList")}</p>}
      {errors.length > 0 && <p role="alert">{t("PartsApp.someItemsAreUnavailable")}{" "}
        <button type="button" className={controlButton} onClick={() => errors.forEach(query => void query.refetch())}>{t("PartsApp.retry")}</button>
      </p>}
      {emptyKit && <p className="text-secondary text-[length:var(--text-label)]">{t("PartsApp.noPartNumbers")}</p>}
      {rows.length > 0 && <ul className="parts-package-list m-0 grid list-none p-0">
        {rows.map(row => <li key={row.key} className="flex items-center justify-between gap-2 py-2 [border-top:1px_solid_var(--line-strong)]">
          <div className="min-w-0"><strong>{row.name}</strong>
            {row.sku && <span className="block text-secondary text-[length:var(--text-meta)]">{[row.manufacturer, row.sku].filter(Boolean).join(" · ")}</span>}
            {row.badge && <span className="parts-badge mt-1 inline-block rounded-[1rem] bg-[color-mix(in_srgb,var(--warning)_24%,transparent)] px-2 py-[2px] text-[length:var(--text-caption)] font-[number:var(--weight-semibold)] text-content">{row.badge}</span>}
          </div>
          <div className="own-actions flex-none"><AutodocLink sku={row.sku} brand={row.manufacturer} /></div>
        </li>)}
      </ul>}
      {articles.length > 0 && <button type="button" className={controlButton} onClick={async () => {
        setNotice(await copyText(articles.join("\n")) ? t("PartsApp.partNumbersCopied") : t("PartsApp.couldNotCopyPartNumbers"));
      }}>{t("PartsApp.copyPartNumbers")}</button>}
    </section>
    <section className={contentPanel}>
      <h2 className="m-0 text-[length:var(--text-body)]">{t("PartsApp.findPartsByVIN")}</h2>
      <p>{t("PartsApp.yourVINIsNeverSentAutomatically")}</p>
      {vin ? <button type="button" className={controlButton} onClick={() => {
        const copied = copyText(vin);
        openExternalUrl(AUTODOC_VIN_CATALOG_URL);
        void copied.then(ok => setNotice(ok ? t("PartsApp.vinCopied") : t("PartsApp.couldNotCopyVIN")));
      }}>{t("PartsApp.copyVINAndOpenSearch")}</button> : <div className="own-actions">
        <ShopLink href={AUTODOC_VIN_CATALOG_URL}>{t("PartsApp.openAutodocCatalog")}</ShopLink>
      </div>}
    </section>
    {notice && <div className="parts-toast fixed inset-x-3 mx-auto flex w-fit items-center gap-2 rounded-card bg-panel px-3 text-content [border:1px_solid_var(--line)] z-(--layer-update) bottom-[calc(var(--safe-bottom)+var(--space-3))]" role="status">{notice}
      <button type="button" className="min-h-tap min-w-tap border-none bg-transparent text-inherit" aria-label={t("PartsApp.dismissNotification")} onClick={() => setNotice("")}><Icon name="close" size={16} /></button>
    </div>}
    {!toolsFirst && !loadingSupply && details}
    <ServiceLogSheet log={log} isArchived={Boolean(car.archivedAt)} onClose={() => setLog(null)} onDeleted={() => setLog(null)} onNotify={setNotice} />
    {installation && manageCar && <Sheet open title={t("PartsApp.workshopVisit")} onClose={requestClose} dismissDisabled={busy}
      leftAction={<button type="button" className="sheet-nav-btn left" disabled={busy} onClick={requestClose}>{t("OwnershipSheet.back")}</button>}>
      <div className="ownership">
        <Suspense fallback={<p role="status">{t("PartsApp.loading")}</p>}>
          {payment ? <WorkOrderCommitSheet payment={payment} installation={installation} onDraftChange={setOrderDraft}
            onInstallationSaved={() => setSavedInstallation(payment.expense.id)} onBusy={setBusy} onClose={closeVisit} />
            : <ServicePayment onBusy={setBusy} onDirty={setDirty} onVisit={setPayment} onClose={closeVisit} />}
        </Suspense>
      </div>
      {discardDialog}
    </Sheet>}
  </div>;
}
