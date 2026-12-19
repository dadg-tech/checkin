import type { ComponentType } from "react";
import type { ServiceMapProps } from "./ServiceMap.tsx";
import type { BmwXrayProps } from "./BmwXray.tsx";

import type { GarageView } from "../../lib/garage-motion.ts";

type ServiceMapModule = { default: ComponentType<ServiceMapProps> };
type BmwXrayModule = {
  default: ComponentType<BmwXrayProps>;
  prewarmStage: typeof import("./stage.ts").prewarmStage;
};

let serviceMapPromise: Promise<ServiceMapModule> | null = null;
let bmwXrayPromise: Promise<BmwXrayModule> | null = null;
let bmwXrayReady = false;

export function loadServiceMap(): Promise<ServiceMapModule> {
  if (!serviceMapPromise) {
    serviceMapPromise = import("./ServiceMap.tsx").catch((error) => {
      serviceMapPromise = null;
      throw error;
    });
  }
  return serviceMapPromise;
}

export function loadBmwXray(): Promise<BmwXrayModule> {
  if (!bmwXrayPromise) {
    bmwXrayPromise = import("./BmwXray.tsx").then(({ BmwXray, prewarmStage }) => {
      bmwXrayReady = true;
      return { default: BmwXray, prewarmStage };
    }, (error) => {
      bmwXrayPromise = null;
      throw error;
    });
  }
  return bmwXrayPromise;
}

export function isBmwXrayReady(): boolean {
  return bmwXrayReady;
}

export function prewarmGarageMode(mode: GarageView) {
  if (mode === "overview") return;
  return Promise.all([
    loadServiceMap().catch(() => {}),
    mode === "xray" && prewarmBmwXray(),
  ]);
}

export function prewarmBmwXray() {
  return loadBmwXray().then(({ prewarmStage }) => prewarmStage()).catch(() => {});
}
