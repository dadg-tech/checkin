import { createContext, useContext } from "react";
import type { QueryKey } from "@tanstack/react-query";
import { createCarApi } from "./api.ts";

export { defaultCarName } from "./car-name.ts";

const accountKey = (userId: number) => ["account", userId] as const;
export const carsKey = (userId: number) => [...accountKey(userId), "cars"] as const;
export const carKey = (userId: number, carId: number) => [...accountKey(userId), "car", carId] as const;

export function createCarScope(userId: number, carId: number, currency = "RUB") {
  const prefix = carKey(userId, carId);
  return {
    userId,
    carId,
    currency,
    api: createCarApi(carId),
    key: (suffix: QueryKey) => [...prefix, ...suffix],
  };
}

export const CarScopeContext = createContext<ReturnType<typeof createCarScope> | null>(null);

export function useCarScope() {
  const scope = useContext(CarScopeContext);
  if (!scope) {
    throw new Error("Car scope is required");
  }
  return scope;
}
