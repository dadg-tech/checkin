import { createContext, useContext } from "react";
import type { ModuleFeatures } from "@shared/types";

export function moduleAvailability(features?: ModuleFeatures) {
  const { bmw, club, pilot } = features ?? { bmw: true, club: false, pilot: true };
  return { bmw, club, pilot, bmwClub: bmw && club };
}

export const ModuleFeaturesContext = createContext<ModuleFeatures | undefined>(undefined);

export function useModuleFeatures() {
  return moduleAvailability(useContext(ModuleFeaturesContext));
}
