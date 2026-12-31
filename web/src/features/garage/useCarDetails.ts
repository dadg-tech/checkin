import { ModuleFeaturesContext } from "../../lib/module-features.ts";
import { useContext, useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { CarOption, SessionAccess, User } from "@shared/types";
import { isConnectionError } from "../../lib/api.ts";
import { useCarScope } from "../../lib/car-scope.ts";
import {
  loadOfflineEnvelope,
  saveOfflineCarEnvelope,
  saveOfflineSessionEnvelope,
} from "../../lib/offline-envelope.ts";
import { useCarQuery, useOdometerQuery } from "../../lib/queries.ts";

export type CarSheetFocus = "garage" | "odometer" | "photo" | "cover" | "passport";

interface CarDetailsOptions {
  user: User;
  access?: SessionAccess;
  cars: CarOption[];
}

export function useCarDetails({ user, access, cars }: CarDetailsOptions) {
  const features = useContext(ModuleFeaturesContext);
  const { carId } = useCarScope();
  // Keep the last section mounted while the sheet animates closed.
  const [sheet, setSheet] = useState<{ focus: CarSheetFocus; open: boolean } | null>(null);
  const carSheetOpen = sheet?.open ?? false;
  const returnTarget = useRef<{ carId: number; resume: () => void; abandon?: () => void } | null>(null);
  const openCarSheet = useCallback((focus: CarSheetFocus, resume?: () => void, abandon?: () => void) => {
    returnTarget.current = resume ? { carId, resume, abandon } : null;
    setSheet({ focus, open: true });
  }, [carId]);
  const closeCarSheet = useCallback(() => {
    const target = returnTarget.current;
    returnTarget.current = null;
    setSheet(current => current?.open ? { ...current, open: false } : current);
    if (target?.carId === carId) target.abandon?.();
  }, [carId]);

  const finishCarSheet = useCallback(() => {
    const target = returnTarget.current;
    returnTarget.current = null;
    closeCarSheet();
    if (target?.carId === carId) target.resume();
  }, [carId, closeCarSheet]);

  const carQuery = useCarQuery();
  const odometerQuery = useOdometerQuery(carSheetOpen);
  const connectionIssue = isConnectionError(carQuery.error) ||
    (carSheetOpen && isConnectionError(odometerQuery.error));

  const [offlineEnvelope] = useState(() => {
    const envelope = loadOfflineEnvelope();
    return envelope?.userId === user.id ? envelope : null;
  });
  const fallbackCar = offlineEnvelope?.car && offlineEnvelope.car.id === carId
    ? offlineEnvelope.car : null;
  const car = carQuery.data ?? fallbackCar ?? undefined;
  useEffect(() => {
    if (!carQuery.data || carQuery.data.id !== carId) return;
    if (!saveOfflineCarEnvelope(user.id, carQuery.data)) {
      saveOfflineSessionEnvelope({ user, access, features, cars, car: carQuery.data });
    }
  }, [carQuery.data, carId, user, access, cars, features]);

  const carSheetEverOpened = sheet !== null;
  const carSheetFocus = sheet?.focus ?? "odometer";
  return useMemo(() => ({
    car, carQuery, odometerQuery, connectionIssue, openCarSheet, closeCarSheet, finishCarSheet,
    carSheetOpen, carSheetEverOpened, carSheetFocus,
  }), [
    car, carQuery, odometerQuery, connectionIssue, openCarSheet, closeCarSheet, finishCarSheet,
    carSheetOpen, carSheetEverOpened, carSheetFocus,
  ]);
}
