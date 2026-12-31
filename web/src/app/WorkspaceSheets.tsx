import { Command } from "cmdk";
import { Suspense, lazy, useCallback, useMemo, useRef, useState, type ComponentProps } from "react";
import { LazyPanel } from "../components/ChunkBoundary.tsx";
import { LazySheet } from "../components/LazySheet.tsx";
import { GarageSheets } from "./GarageSheets.tsx";
import { useCarScope } from "../lib/car-scope.ts";
import { t } from "../lib/i18n.ts";
import { useWorkspaceSession } from "../mobile/context.ts";
import { DocumentInboxSheet } from "../mobile/DocumentInboxSheet.tsx";
import { MobileSheet } from "../mobile/ui.tsx";
import { useSheetTelegramBack } from "../ui/useDiscardChanges.tsx";
import { usePageEscape } from "../ui/usePageEscape.ts";

const loadSearch = () => import("./CommandSearch.tsx");
const MobileParking = lazy(() => import("../mobile/Parking.tsx"));
const ServiceBook = lazy(() =>
  import("../components/ServiceBook.tsx").then((m) => ({ default: m.ServiceBook })),
);

export function useWorkspaceSheetHost() {
  const [viewport, setViewport] = useState<HTMLDivElement | null>(null);
  const [openSheetCount, setOpenSheetCount] = useState(0);
  const sheetOpenerRef = useRef<HTMLElement | null>(null);
  const registerOpenSheet = useCallback(() => {
    const active = document.activeElement;
    if (active instanceof HTMLElement && active.closest(".app-canvas") && !sheetOpenerRef.current?.isConnected) {
      sheetOpenerRef.current = active;
    }
    setOpenSheetCount((count) => count + 1);
    return () => setOpenSheetCount((count) => count - 1);
  }, []);
  const sheetHost = useMemo(() => ({ viewport, registerOpenSheet }), [viewport, registerOpenSheet]);
  const [parkingOpen, setParkingOpen] = useState(false);
  const closeParking = useCallback(() => setParkingOpen(false), []);
  return { sheetHost, sheetOpenerRef, setViewport, openSheetCount, parkingOpen, closeParking, setParkingOpen };
}

export function CommandSearch({ close }: { close: () => void }) {
  const { platform, car } = useWorkspaceSession();
  const [query, setQuery] = useState("");
  const [inbox, setInbox] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const focusInput = useCallback(() => input.current?.focus({ preventScroll: true }), []);
  const setInput = useCallback((node: HTMLInputElement | null) => {
    input.current = node;
    if (node) {
      focusInput();
      queueMicrotask(() => {
        if (input.current === node) focusInput();
      });
    }
  }, [focusInput]);

  if (inbox) return <DocumentInboxSheet key={car.id} open close={close} />;

  return <MobileSheet instantOpen title={t("WorkspaceChrome.searchTheApp")} onClose={close}
    className={"workspace-search [&_.panel-head_h2]:animate-none! [&>.panel-body]:flex [&>.panel-body]:flex-col [&>.panel-body]:gap-2 [&>.panel-body]:overflow-hidden!" + (platform === "mobile" ? " h-full" : "")}>
    <Command className="command-palette flex min-h-0 flex-col gap-2" label={t("WorkspaceChrome.searchRecordsAndActions")} shouldFilter={false} loop>
      <Command.Input inputMode="search" ref={setInput} className="input flex-none min-h-tap text-[length:max(16px,var(--text-body))]! leading-[1.35] py-2" autoComplete="off"
        placeholder={t("WorkspaceChrome.searchPlaceholder")} value={query} onValueChange={setQuery} />
      <LazyPanel load={loadSearch} componentProps={{ query, focusInput, openInbox: () => setInbox(true), close }}
        loading={<p role="status">{t("LazySheet.loading")}</p>}
        errorMessage={t("WorkspaceChrome.searchLoadError")}
        renderError={alert => <div onClick={focusInput} onKeyDown={event => {
          if (event.key === "Enter") event.stopPropagation();
        }}>{alert}</div>} />
    </Command>
  </MobileSheet>;
}

interface WorkspaceSheetsProps {
  parkingOpen: boolean;
  closeParking: () => void;
  garage: ComponentProps<typeof GarageSheets>;
}

export function WorkspaceSheets({ parkingOpen, closeParking, garage }: WorkspaceSheetsProps) {
  const { userId, carId } = useCarScope();
  return <>
    <LazySheet open={parkingOpen} title={t("App.parking")} onClose={closeParking}>
      <MobileParking key={`${userId}:${carId}`} onClose={closeParking} />
    </LazySheet>
    <GarageSheets {...garage} />
  </>;
}

type ServiceBookProps = Pick<ComponentProps<typeof ServiceBook>, "compact" | "archived" | "isOffline" | "inMiniApp"> & {
  origin: "car" | "service";
  onBack: () => void;
};

function ServiceBookLoading({ onBack, backLabel }: { onBack: () => void; backLabel: string }) {
  usePageEscape(onBack);
  useSheetTelegramBack(onBack);
  return (
    <main className="service-book-fallback flex flex-col items-start gap-3" aria-busy="true">
      <button type="button" className="service-book-fallback-back inline-flex items-center justify-center min-h-tap" onClick={onBack}>{backLabel}</button>
      <h1 className="service-book-fallback-title">{t("App.serviceBook")}</h1>
      <p className="service-book-fallback-status" role="status">{t("App.loadingServiceBook")}</p>
    </main>
  );
}

export function WorkspaceServiceBook({ origin, onBack, ...props }: ServiceBookProps) {
  const backLabel = origin === "car" ? t("ServiceBook.backToCar") : t("ServiceBook.backToService");
  return (
    <Suspense fallback={<ServiceBookLoading onBack={onBack} backLabel={backLabel} />}>
      <ServiceBook {...props} onBack={onBack} backLabel={backLabel} />
    </Suspense>
  );
}
