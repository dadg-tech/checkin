import type { ServiceZone } from "@shared/types";
import { Icon } from "../../ui/Icon.tsx";

const symbols = {
  engine: "engine",
  transmission: "transmission",
  front: "strut",
  rear: "suspension",
  brakes: "brakes",
  wheels: "tires",
  body: "car",
  electrical: "electrical",
} as const satisfies Record<ServiceZone, string>;

export function ZoneSymbol({ zone }: { zone: ServiceZone }) {
  return <Icon name={symbols[zone]} size={24} />;
}
