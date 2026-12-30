import type { CarResponse } from "@shared/types";
import { defaultCarName, displayCarName } from "../lib/car-name.ts";
import { useModuleFeatures } from "../lib/module-features.ts";
import { t } from "../lib/i18n.ts";
import { useCarPassportQuery } from "../lib/queries.ts";
import { zoneNames } from "../lib/service-map.ts";
import { useMobile } from "./context.ts";
import { hasTelemetryReadings, HomeTelemetryReadings } from "./HomeTelemetry.tsx";
import { useLatestTelemetry } from "./telemetry.ts";
import { Glyph, MobileSheet } from "./ui.tsx";
import { studioCar } from "../ui/HeroImage.tsx";

function matchingBmw(car: CarResponse) {
  const identity = car.name + " " + car.spec;
  return car.bodyCode.toUpperCase() === "G30" || /\bG30\b/i.test(identity) || (!car.bodyCode && /\bBMW\s+530i\b/i.test(identity));
}

export function useDefaultStudio(car: CarResponse, vin?: string) {
  return useModuleFeatures().bmw && car.name === defaultCarName && !car.spec && !car.plate && !car.photoUrl && vin === "";
}

export function homeVehicleImage(car: CarResponse, defaultStudio = false) {
  if (car.coverSource === "custom" || car.photoUrl) return car.photoPreviewUrl || car.photoUrl || car.coverUrl;
  if (defaultStudio || matchingBmw(car)) return studioCar;
  return car.coverUrl || undefined;
}

export function VehicleViewer({ onClose }: { onClose: () => void }) {
  const { car, sheets, openVehicleView, isOnline, platform } = useMobile();
  const passport = useCarPassportQuery(true);
  const telemetry = useLatestTelemetry();
  const defaultStudio = useDefaultStudio(car, passport.data?.vin);
  const bmw = useModuleFeatures().bmw && (defaultStudio || matchingBmw(car));
  const name = displayCarName(car.name);
  const reading = telemetry.data;
  const hasSample = hasTelemetryReadings(reading);
  const electrical = zoneNames.electrical;

  return <MobileSheet title={name} sub={t("Home.latestReading")}
    className={"panel-viewer home-vehicle-viewer" + (platform === "mobile" ? " panel-phone-full" : "")} onClose={onClose}>
    <div className="viewer-sheet" data-sheet-drag="">
      <div className="viewer-info" data-viewer-info="" aria-live="polite">
        <span className="op-ico tint-teal"><Glyph name="link" /></span>
        <div className="home-viewer-info-copy">
          <div className="t">{t("VehicleViewer.obdPort")}</div>
          {hasSample ? <>
            {(!isOnline || telemetry.isPaused || telemetry.isError) && <p className="home-viewer-details">
              {t(!isOnline || telemetry.isPaused ? "RoadTripDetails.youAreOffline" : "VehicleViewer.couldNotLoadTheReading")} · {t("VehicleViewer.savedReading")}
            </p>}
            <HomeTelemetryReadings reading={reading} />
          </> : <>
            <p className="home-viewer-details">{!isOnline || telemetry.isPaused ? t("VehicleViewer.readingUnavailableOffline")
              : telemetry.isError ? t("VehicleViewer.couldNotLoadTheReading")
              : telemetry.isPending ? t("VehicleViewer.loadingReading") : t("VehicleViewer.noOBDData")}</p>
          </>}
          {isOnline && telemetry.isError && <button className="btn-ghost" type="button" disabled={telemetry.isFetching} aria-busy={telemetry.isFetching} onClick={() => void telemetry.refetch()}>{t("VehicleViewer.retry")}</button>}
        </div>
      </div>
    </div>
    <div className="home-viewer-actions">
      <button type="button" title={t("VehicleViewer.vehiclePassport")} aria-label={t("VehicleViewer.vehiclePassport")}
        onClick={() => { onClose(); sheets.handleOpenCarSheet("passport"); }}>
        <Glyph name="doc" /><span>{t("VehicleViewer.vehiclePassport")}</span>
      </button>
      <button type="button" title={`${t("VehicleViewer.systemsMap")} · ${electrical}`} aria-label={`${t("VehicleViewer.systemsMap")} · ${electrical}`}
        onClick={() => { onClose(); openVehicleView("diagram", "electrical"); }}>
        <Glyph name="map" /><span>{t("VehicleViewer.systemsMap")}</span>
      </button>
      {bmw && <button type="button" title={`${t("VehicleViewer.xRay")} · ${electrical}`} aria-label={`${t("VehicleViewer.xRay")} · ${electrical}`}
        onClick={() => { onClose(); openVehicleView("xray", "electrical"); }}>
        <Glyph name="box" /><span>{t("VehicleViewer.xRay")}</span>
      </button>}
    </div>
  </MobileSheet>;
}
