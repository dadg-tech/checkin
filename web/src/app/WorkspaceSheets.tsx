import { Suspense, lazy, useCallback, useMemo, useState, type ComponentProps } from "react";
import { LazySheet } from "../components/LazySheet.tsx";
import { GarageSheets } from "../features/garage/GarageSheets.tsx";
import { t } from "../lib/i18n.ts";

const MobileParking = lazy(() => import("../mobile/Parking.tsx"));
const ServiceBook = lazy(() =>
  import("../components/ServiceBook.tsx").then((m) => ({ default: m.ServiceBook })),
);

export function useWorkspaceSheetHost() {
  const [viewport, setViewport] = useState<HTMLDivElement | null>(null);
  const [openSheetCount, setOpenSheetCount] = useState(0);
  const registerOpenSheet = useCallback(() => {
    setOpenSheetCount((count) => count + 1);
    return () => setOpenSheetCount((count) => count - 1);
  }, []);
  const sheetHost = useMemo(() => ({ viewport, registerOpenSheet }), [viewport, registerOpenSheet]);
  const [parkingOpen, setParkingOpen] = useState(false);
  const closeParking = useCallback(() => setParkingOpen(false), []);
  return { sheetHost, setViewport, openSheetCount, parkingOpen, closeParking, setParkingOpen };
}

interface WorkspaceSheetsProps {
  parkingOpen: boolean;
  closeParking: () => void;
  garage: ComponentProps<typeof GarageSheets>;
}

export function WorkspaceSheets({ parkingOpen, closeParking, garage }: WorkspaceSheetsProps) {
  return <>
    <LazySheet open={parkingOpen} title={t("App.parking")} onClose={closeParking}>
      <MobileParking onClose={closeParking} />
    </LazySheet>
    <GarageSheets {...garage} />
  </>;
}

type ServiceBookProps = Pick<ComponentProps<typeof ServiceBook>, "compact" | "archived" | "isOffline" | "inMiniApp"> & {
  origin: "car" | "service";
  onBack: () => void;
};

export function WorkspaceServiceBook({ origin, onBack, ...props }: ServiceBookProps) {
  const backLabel = origin === "car" ? t("ServiceBook.backToCar") : t("ServiceBook.backToService");
  return (
    <Suspense fallback={
      <main style={{ padding: "24px 16px", maxWidth: "820px", margin: "0 auto" }} aria-busy="true">
        <h1 style={{ margin: "0 0 12px" }}>{t("App.serviceBook")}</h1>
        <button type="button" onClick={onBack}>{backLabel}</button>
        <p role="status">{t("App.loadingServiceBook")}</p>
      </main>
    }>
      <ServiceBook {...props} onBack={onBack} backLabel={backLabel} />
    </Suspense>
  );
}
