/// <reference types="vite/client" />

declare module "virtual:radar-manifest" {
  import type { RadarManifest } from "../../shared/radar/schema.ts";
  export const radarManifest: RadarManifest;
}
