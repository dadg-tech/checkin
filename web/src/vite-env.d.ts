/// <reference types="vite/client" />

declare module "virtual:radar-manifest" {
  import type { RadarManifest } from "../../shared/radar/schema.ts";
  export const radarManifest: RadarManifest;
}

declare module "*radar-compiler.mjs" {
  import type { RadarFamilyId, RadarManifest, RadarPack } from "../../shared/radar/schema.ts";
  export interface CompiledRadarPack {
    pack: RadarPack;
    json: string;
    hash: string;
    fileName: string;
    url: string;
    bytes: number;
  }
  export function compileRadarPacks(rootDir?: string): {
    packs: Map<RadarFamilyId, CompiledRadarPack>;
    manifest: RadarManifest;
  };
}
