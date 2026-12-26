import { t } from "../../lib/i18n.ts";
import { lazy, Suspense, useEffect, useMemo, useRef, useState } from "react";
import type { CarOption, CarResponse, ServiceLog, ServiceZone, SessionResponse, WorkOrderLine } from "@shared/types";
import { DraggableSheet } from "../../components/DraggableSheet.tsx";
import { ServiceLogSheet } from "../../components/ServiceLogSheet.tsx";
import { AutodocLink, ShopLink } from "../../components/ShopLinks.tsx";
import { TireSets } from "../../components/TireSets.tsx";
import { Parts } from "../../components/ownership/Parts.tsx";
import { PartsCartImport } from "../../components/ownership/PartsCartImport.tsx";
import type { VisitPayment } from "../../components/ownership/ServicePayment.tsx";
import { browserAccountKey } from "../../lib/browser-account.ts";
import { CarScopeContext, createCarScope } from "../../lib/car-scope.ts";
import { accountReadOnly, carAccessState, carChoiceLabel, GarageAccessProvider, useGarageAccess } from "../../lib/garage-access.tsx";
import { bindBackButton, copyText, navigateToApp, openExternalUrl } from "../../lib/host-bridge.ts";
import {
  useCarPassportQuery, useCarQuery, useCarsQuery, useMiniAppLoginMutation, usePartsPlanQuery, usePartsQuery,
  useSessionQuery, useSuppliesQuery,
} from "../../lib/queries.ts";
import { zoneIds } from "../../lib/service-map.ts";
import {
  AUTODOC_VIN_CATALOG_URL, buildAutodocPartUrl, buildKolesaDaromServiceUrl, parsePartsStartParam, type PartsTab,
} from "../../lib/shop-links.ts";
import { useThemeEffect } from "../../app/useAppEnvironment.ts";
import { loadThemePreference } from "../../lib/theme.ts";
import {
  getMiniAppInitData, getMiniAppStartParam, initTelegramWebApp, isTelegramMiniApp,
} from "../../lib/telegram.ts";

const ServicePayment = lazy(() => import("../../components/ownership/ServicePayment.tsx").then(m => ({ default: m.ServicePayment })));
const WorkOrderCommitSheet = lazy(() => import("../../components/ownership/WorkOrderCommitSheet.tsx"));

function readSelection() {
  const query = new URLSearchParams(window.location.search);
  const start = getMiniAppStartParam() ?? query.get("tgWebAppStartParam")
    ?? new URLSearchParams(window.location.hash.slice(1)).get("tgWebAppStartParam");
  const launch = parsePartsStartParam(start ?? query.get("startapp"));
  const carId = Number(query.get("car") ?? launch?.carId);
  const tab: PartsTab = (query.get("tab") ?? launch?.tab) === "tires" ? "tires" : "parts";
  const zone = zoneIds.find(value => value === (query.get("zone") ?? launch?.zone));
  return { carId, tab, zone };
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
  const selectedCar = authenticated && !accountChanging ? cars.find(car => car.id === requestedSelection.carId)
    ?? cars.find(car => !car.archivedAt) ?? cars[0] : undefined;
  const garageHref = selectedCar ? `/?car=${selectedCar.id}` : "/";
  useEffect(() => bindBackButton(() => navigateToApp(garageHref)), [garageHref, sdkReady]);

  function select(carId: number, tab: PartsTab, zone?: ServiceZone) {
    const url = new URL(window.location.href);
    url.searchParams.set("car", String(carId));
    url.searchParams.set("tab", tab);
    if (zone) url.searchParams.set("zone", zone);
    else url.searchParams.delete("zone");
    window.history.replaceState(window.history.state, "", url);
    setSelection({ carId, tab, zone });
  }

  return <main className="parts-app">
    <header className="parts-app-top">
      <button type="button" className="parts-control" onClick={() => navigateToApp(garageHref)}>{t("PartsApp.garage")}</button>
      {selectedCar && <select className="parts-control" aria-label={t("PartsApp.vehicle")} value={selectedCar.id}
        onChange={event => select(Number(event.target.value), requestedSelection.tab)}>
        {cars.map(car => <option value={car.id} key={car.id}>{carChoiceLabel(car)}{car.archivedAt ? t("PartsApp.archived") : ""}</option>)}
      </select>}
    </header>
    {session.isPending || accountChanging || waitingForLogin || login.isPending || (authenticated && carsQuery.isPending) ? <p role="status">{t("PartsApp.loadingGarage")}</p>
      : (session.isError || (authenticated && carsQuery.isError && !carsQuery.data)) ? <section className="parts-panel">
        <h1>{t("PartsApp.garageUnavailable")}</h1>
        <button type="button" className="parts-control" onClick={() => void (session.isError ? session.refetch() : carsQuery.refetch())}>{t("PartsApp.retry")}</button>
      </section> : !authenticated ? <section className="parts-panel">
        <h1>{t("PartsApp.signInToYourGarage")}</h1>
        <p>{t("PartsApp.signInToCheckInToSeeParts")}</p>
        <button type="button" className="parts-control" onClick={() => navigateToApp("/")}>{t("PartsApp.goToGarage")}</button>
      </section> : selectedCar && session.data
        ? <>
          <nav className="parts-app-tabs" aria-label={t("PartsApp.partsAndTires")}>
            <button type="button" aria-pressed={requestedSelection.tab === "parts"}
              onClick={() => select(selectedCar.id, "parts", requestedSelection.zone)}>{t("PartsApp.partsAutodoc")}</button>
            <button type="button" aria-pressed={requestedSelection.tab === "tires"}
              onClick={() => select(selectedCar.id, "tires", requestedSelection.zone)}>{t("PartsApp.tiresKolesaDarom")}</button>
          </nav>
          <CarWorkspace key={`${user.id}:${selectedCar.id}`} session={session.data} userId={user.id}
            car={selectedCar} tab={requestedSelection.tab} zone={requestedSelection.zone} />
        </> : <section className="parts-panel"><h1>{t("PartsApp.noCarsInYourGarageYet")}</h1></section>}
  </main>;
}

function CarWorkspace({ session, userId, car, tab, zone }: {
  session: SessionResponse; userId: number; car: CarOption; tab: PartsTab; zone?: ServiceZone;
}) {
  const scope = useMemo(() => createCarScope(userId, car.id), [userId, car.id]);
  const permissions = carAccessState(car, accountReadOnly(session.access));
  return <CarScopeContext.Provider value={scope}>
    <GarageAccessProvider value={{
      ...permissions,
      ...(car.archivedAt ? { manageCar: false, readOnly: true } : {}),
      userId, canSubscribe: false, invitationsEnabled: false, onRefresh: () => {}, refreshing: false,
    }}>
      <CarContent tab={tab} zone={zone} cpaTemplate={session.shopLinks?.kolesaDaromCpaTemplate} />
    </GarageAccessProvider>
  </CarScopeContext.Provider>;
}

function CarContent({ tab, zone, cpaTemplate }: { tab: PartsTab; zone?: ServiceZone; cpaTemplate?: string }) {
  const car = useCarQuery();
  if (car.isError) return <p role="alert">{t("PartsApp.couldNotLoadTheCar")}{" "}
    <button type="button" className="parts-control" onClick={() => void car.refetch()}>{t("PartsApp.retry")}</button>
  </p>;
  if (!car.data) return <p role="status">{t("PartsApp.loadingCar")}</p>;
  return tab === "parts" ? <PartsScreen car={car.data} zone={zone} /> : <div className="parts-panel ownership">
    <TireSets car={car.data} isOffline={!navigator.onLine} shop={{ cpaTemplate }} />
    <div className="own-actions">
      <ShopLink href={buildKolesaDaromServiceUrl(cpaTemplate)}>{t("PartsApp.tireFittingAtKolesaDarom")}</ShopLink>
    </div>
    <PartsCartImport busy={false} tires />
  </div>;
}

function PartsScreen({ car, zone }: { car: CarResponse; zone?: ServiceZone }) {
  const { editor, manageCar } = useGarageAccess();
  const passport = useCarPassportQuery(!editor);
  const parts = usePartsQuery();
  const plan = usePartsPlanQuery(!editor);
  const supplies = useSuppliesQuery(!editor);
  const [notice, setNotice] = useState("");
  const [log, setLog] = useState<ServiceLog | null>(null);
  const [installation, setInstallation] = useState<WorkOrderLine>();
  const [payment, setPayment] = useState<VisitPayment>();
  const [busy, setBusy] = useState(false);

  const rows = [
    ...(plan.data?.items ?? []).filter(item => !zone || item.zone === zone)
      .map(item => ({ ...item, key: `plan:${item.id}`, badge: t("PartsApp.planned") })),
    ...(parts.data?.items ?? []).filter(item => !zone || item.zone === zone)
      .map(item => ({ ...item, key: `part:${item.id}`, badge: "" })),
    ...(!zone ? (supplies.data?.items ?? []).map(item => ({
      ...item, key: `supply:${item.id}`, sku: item.name.match(/(?:^|\s)(?:артикул|sku)\s*:\s*([^,;\n]+)/i)?.[1]?.trim() ?? "",
      manufacturer: "", badge: item.quantity === 0 ? t("PartsApp.outOfStock") : "",
    })) : []),
  ].filter(row => row.sku || row.badge);
  const articles = [...new Set(rows.flatMap(row => buildAutodocPartUrl({ sku: row.sku }) ? [row.sku.trim()] : []))];
  const pending = parts.isPending || (!editor && (plan.isPending || (!zone && supplies.isPending)));
  const errors = [parts, ...(!editor ? [plan, ...(!zone ? [supplies] : [])] : [])].filter(query => query.isError);
  const vin = passport.data?.vin?.trim();
  const closeVisit = () => { setInstallation(undefined); setPayment(undefined); };

  return <div className="parts-content ownership">
    <section className="parts-panel" aria-labelledby="parts-package">
      <h1 id="parts-package">{t("PartsApp.serviceKitConsumables")}</h1>
      {pending && <p role="status">{t("PartsApp.loadingList")}</p>}
      {errors.length > 0 && <p role="alert">{t("PartsApp.someItemsAreUnavailable")}{" "}
        <button type="button" className="parts-control" onClick={() => errors.forEach(query => void query.refetch())}>{t("PartsApp.retry")}</button>
      </p>}
      {!rows.length && !pending && !errors.length && <p>{t("PartsApp.noPartNumbersSavedForThisCarYet")}</p>}
      {rows.length > 0 && <ul className="parts-package-list">
        {rows.map(row => <li key={row.key}>
          <div><strong>{row.name}</strong>
            {row.sku && <span className="parts-sku">{[row.manufacturer, row.sku].filter(Boolean).join(" · ")}</span>}
            {row.badge && <span className="parts-badge">{row.badge}</span>}
          </div>
          <div className="own-actions"><AutodocLink sku={row.sku} brand={row.manufacturer} /></div>
        </li>)}
      </ul>}
      {articles.length > 0 && <button type="button" className="parts-control" onClick={async () => {
        setNotice(await copyText(articles.join("\n")) ? t("PartsApp.partNumbersCopied") : t("PartsApp.couldNotCopyPartNumbers"));
      }}>{t("PartsApp.copyPartNumbers")}</button>}
    </section>
    <section className="parts-panel">
      <h2>{t("PartsApp.findPartsByVIN")}</h2>
      <p>{t("PartsApp.yourVINIsNeverSentAutomatically")}</p>
      {vin ? <button type="button" className="parts-control" onClick={() => {
        const copied = copyText(vin);
        openExternalUrl(AUTODOC_VIN_CATALOG_URL);
        void copied.then(ok => setNotice(ok ? t("PartsApp.vinCopied") : t("PartsApp.couldNotCopyVIN")));
      }}>{t("PartsApp.copyVINAndOpenSearch")}</button> : <div className="own-actions">
        <ShopLink href={AUTODOC_VIN_CATALOG_URL}>{t("PartsApp.openAutodocCatalog")}</ShopLink>
      </div>}
    </section>
    {notice && <div className="parts-toast" role="status">{notice}
      <button type="button" aria-label={t("PartsApp.dismissNotification")} onClick={() => setNotice("")}>×</button>
    </div>}
    <section className="parts-panel">
      <h2>{t("PartsApp.vehicleDetails")}</h2>
      <Parts car={car} zone={zone} standalone onOpenServiceLog={setLog} onVisit={setInstallation} />
    </section>
    <ServiceLogSheet log={log} isArchived={Boolean(car.archivedAt)} onClose={() => setLog(null)} onDeleted={() => setLog(null)} onNotify={setNotice} />
    {installation && manageCar && <DraggableSheet open title={t("PartsApp.workshopVisit")} onClose={closeVisit} dismissDisabled={busy}>
      <div className="ownership">
        <Suspense fallback={<p role="status">{t("PartsApp.loading")}</p>}>
          {payment ? <WorkOrderCommitSheet payment={payment} installation={installation} onBusy={setBusy} onClose={closeVisit} />
            : <ServicePayment onBusy={setBusy} onVisit={setPayment} onClose={closeVisit} />}
        </Suspense>
      </div>
    </DraggableSheet>}
  </div>;
}
