import { useState } from "react";
import type { CarResponse, ServiceZone } from "@shared/types";
import { defaultCarName, displayCarName } from "../lib/car-name.ts";
import { useModuleFeatures } from "../lib/module-features.ts";
import { t } from "../lib/i18n.ts";
import { useCarPassportQuery } from "../lib/queries.ts";
import { useMobile } from "./context.ts";
import { hasTelemetryReadings, HomeTelemetryReadings } from "./HomeTelemetry.tsx";
import { useLatestTelemetry } from "./telemetry.ts";
import { Glyph, MobileSheet } from "./ui.tsx";
import studio from "./bmw-g30-studio.webp";
import top from "./bmw-g30-top.webp";

function matchingBmw(car: CarResponse) {
  const identity = car.name + " " + car.spec;
  return car.bodyCode.toUpperCase() === "G30" || /\bG30\b/i.test(identity) || (!car.bodyCode && /\bBMW\s+530i\b/i.test(identity));
}

export function useDefaultStudio(car: CarResponse, vin?: string) {
  return useModuleFeatures().bmw && car.name === defaultCarName && !car.spec && !car.plate && !car.photoUrl && vin === "";
}

export function homeVehicleImage(car: CarResponse, defaultStudio = false) {
  if (car.coverSource === "custom" || car.photoUrl) return car.photoPreviewUrl || car.photoUrl || car.coverUrl;
  if (defaultStudio || matchingBmw(car)) return studio;
  return car.coverUrl || undefined;
}

const nodes = [
  { id: "engine", label: t("VehicleViewer.engine"), title: t("VehicleViewer.engine"), icon: "wrench", tint: "fuel", photo: [38, 62], map: [50, 25], zone: "engine" },
  { id: "battery", label: t("VehicleViewer.battery"), title: t("VehicleViewer.battery"), icon: "shield", tint: "green", photo: [28, 48], map: [32, 36], zone: "electrical" },
  { id: "brakes", label: t("VehicleViewer.pads"), title: t("VehicleViewer.brakingSystem"), icon: "gauge", tint: "amber", photo: [20, 72], map: [27, 57], zone: "brakes" },
  { id: "obd", label: "OBD", title: t("VehicleViewer.obdPort"), icon: "link", tint: "teal", photo: [68, 62], map: [70, 43], zone: null },
] as const satisfies readonly { id: string; label: string; title: string; icon: string; tint: string; photo: readonly number[]; map: readonly number[]; zone: ServiceZone | null }[];

export function VehicleViewer({ onClose, initialNode }: { onClose: () => void; initialNode?: "obd" }) {
  const { car, maintenance, sheets, openVehicleView, isOnline, platform } = useMobile();
  const passport = useCarPassportQuery(true);
  const telemetry = useLatestTelemetry();
  const [mode, setMode] = useState<"3d" | "map">("3d");
  const [selected, setSelected] = useState(() => initialNode ? nodes.findIndex(part => part.id === initialNode) : 0);
  const isMap = mode === "map";
  const defaultStudio = useDefaultStudio(car, passport.data?.vin);
  const photo = homeVehicleImage(car, defaultStudio);
  const bmw = defaultStudio || matchingBmw(car);
  const node = nodes[selected] ?? nodes[0];
  const toolsLabel = isMap ? t("VehicleViewer.mapInVehicleTools") : t("VehicleViewer.modelInVehicleTools");
  const info = maintenance.maintenanceQuery.data?.subsystems?.items.find(item => item.zone === node.zone);
  const status = info?.status === "urgent" ? t("VehicleViewer.needsAttention") : info?.status === "soon" ? t("VehicleViewer.serviceDueSoon") : info?.status === "ok" ? t("VehicleViewer.onSchedule") : null;
  const engine = passport.data?.engine;
  const name = displayCarName(car.name);
  const reading = telemetry.data;
  const hasSample = hasTelemetryReadings(reading);
  const details = status ?? t("VehicleViewer.noServiceDataForThisComponent");

  return <MobileSheet title={name} sub={isMap ? t("VehicleViewer.componentMap4Points") : t("VehicleViewer.3dModelFullInspection")}
    className={"panel-viewer home-vehicle-viewer" + (platform === "mobile" ? " panel-phone-full" : "")} onClose={onClose}>
    <div className="modal-tabs-wrap viewer-tabs-row">
      <div className="viewer-tabs" role="group" aria-label={t("VehicleViewer.vehicleView")}>
        <button type="button" className={!isMap ? "on" : undefined} aria-pressed={!isMap} onClick={() => setMode("3d")}><Glyph name="box" className="xs" /> {t("VehicleViewer.3dModel")}</button>
        <button type="button" className={isMap ? "on" : undefined} aria-pressed={isMap} onClick={() => setMode("map")}><Glyph name="map" className="xs" /> {t("VehicleViewer.map")}</button>
      </div>
      <span className="meta home-viewer-hint">{t("VehicleViewer.tapAComponent")}</span>
    </div>
    <div className={"viewer-stage" + (isMap ? " stage-map" : "")} data-sheet-drag={!isMap || undefined}>
      {isMap ? <><div className="map-grid-bg" />{bmw && <img className="viewer-top" src={top} alt={t("VehicleViewer.vehicleComponentMap")} />}</> : <><div className="viewer-glow" />{photo && <img className="viewer-car" draggable={false} src={photo} alt={name} />}</>}
      {nodes.map((part, index) => {
        const pos = isMap ? part.map : part.photo;
        return <button key={part.id} className={"map-node" + (selected === index ? " on" : "")} type="button" data-node={part.id} aria-pressed={selected === index} onClick={() => setSelected(index)} style={{ left: pos[0] + "%", top: pos[1] + "%" }}><i className="tnum">{index + 1}</i><span>{part.label}</span></button>;
      })}
    </div>
    <div className="viewer-info" data-viewer-info="" aria-live="polite">
      <span className={"op-ico tint-" + node.tint}><Glyph name={node.icon} /></span>
      <div className="home-viewer-info-copy"><div className="t">{node.title}</div>
        {node.id === "obd" ? hasSample ? <HomeTelemetryReadings reading={reading} /> : <>
          <p className="home-viewer-details">{!isOnline || telemetry.isPaused ? t("VehicleViewer.readingUnavailableOffline")
            : telemetry.isError ? t("VehicleViewer.couldNotLoadTheReading")
            : telemetry.isPending ? t("VehicleViewer.loadingReading") : t("VehicleViewer.noOBDData")}</p>
          {isOnline && telemetry.isError && <button className="btn-ghost" type="button" onClick={() => void telemetry.refetch()}>{t("VehicleViewer.retry")}</button>}
        </> : <>
          <p className="home-viewer-details" data-status={info?.status}>
            {node.id === "engine" && engine ? engine + " · " : ""}
            <span className="home-viewer-status">{(info?.status === "urgent" || info?.status === "soon") && <Glyph name="alert" className="xs" />}{details}</span>
            {info && info.recordCount > 0 ? <span className="tnum">{" · " + t("VehicleViewer.records") + info.recordCount}</span> : ""}
          </p>
          {node.id === "battery" && reading?.batteryV != null && <HomeTelemetryReadings reading={reading} batteryOnly />}
        </>}
      </div>
      <div className="home-viewer-actions">
        <button type="button" title={t("VehicleViewer.vehicleCard")} aria-label={t("VehicleViewer.vehicleCard")}
          onClick={() => { onClose(); sheets.handleOpenCarSheet("passport"); }}><Glyph name="doc" /></button>
        <button type="button" title={toolsLabel} aria-label={toolsLabel}
          onClick={() => { onClose(); openVehicleView(isMap ? "diagram" : "xray", node.zone); }}><Glyph name={isMap ? "map" : "box"} /></button>
      </div>
    </div>
  </MobileSheet>;
}
