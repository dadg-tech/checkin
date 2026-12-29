import { ModuleFeaturesContext } from "../../lib/module-features.ts";
import { useContext, useEffect, useMemo, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { useQueryClient } from "@tanstack/react-query";
import type { SessionAccess, User } from "@shared/types";
import { createCarScope } from "../../lib/car-scope.ts";
import {
  initialCar,
  loadRememberedCar,
  parseGarageDeepLink,
  saveRememberedCar,
  setGarageURL,
} from "../../lib/garage-link.ts";
import { loadOfflineEnvelope, saveOfflineSessionEnvelope } from "../../lib/offline-envelope.ts";
import { refreshJournal, useCarsQuery } from "../../lib/queries.ts";
import { consumeLoginGoal } from "../../lib/login-goals.ts";
import { getTelegramWebApp } from "../../lib/telegram.ts";
import { prefersReducedMotion } from "../../lib/motion.ts";

interface GarageSelectionOptions {
  user: User;
  access?: SessionAccess;
  startParam: string | null;
  tgReadyTick: number;
}

export function useGarageSelection({ user, access, startParam, tgReadyTick }: GarageSelectionOptions) {
  const features = useContext(ModuleFeaturesContext);
  const carsQuery = useCarsQuery(user.id);
  const [rememberedCarId, setRememberedCarId] = useState(() => loadRememberedCar(user.id));
  const [selection, setSelection] = useState<{ id: number; focusSwitcher: boolean } | null>(null);
  const queryClient = useQueryClient();
  const [launchLink, setLaunchLink] = useState(() => parseGarageDeepLink(window.location.search, startParam));
  const [offlineEnvelope] = useState(() => {
    const envelope = loadOfflineEnvelope();
    return envelope?.userId === user.id ? envelope : null;
  });
  const cars = carsQuery.data?.cars ?? offlineEnvelope?.cars ?? [];
  const launchHandledRef = useRef(false);
  const switchToken = useRef(0);
  useEffect(() => {
    if (!carsQuery.data) return;
    saveOfflineSessionEnvelope({ user, access, features, cars: carsQuery.data.cars });
  }, [carsQuery.data, user, access, features]);
  const { linkedCar, activeCars, selected } = initialCar(cars, launchLink, rememberedCarId);
  const linkAvailable = launchLink?.carId === undefined || linkedCar !== undefined;
  const selectedCar = cars.find(car => car.id === selection?.id) ?? selected;
  const scope = useMemo(
    () => selectedCar && createCarScope(user.id, selectedCar.id, selectedCar.currency),
    [user.id, selectedCar?.id, selectedCar?.currency],
  );

  useEffect(() => {
    if (!scope) return;
    const tg = getTelegramWebApp();
    const refresh = () => refreshJournal(queryClient, scope.key);
    const onVisibility = () => { if (!document.hidden) refresh(); };
    tg?.onEvent?.("activated", refresh);
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      tg?.offEvent?.("activated", refresh);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [scope, queryClient, tgReadyTick]);

  useEffect(() => {
    if (!launchHandledRef.current && !selection && !launchLink && startParam) {
      setLaunchLink(parseGarageDeepLink(window.location.search, startParam));
    }
  }, [selection, launchLink, startParam]);

  useEffect(() => {
    if (!carsQuery.data || !launchLink || launchHandledRef.current) return;
    launchHandledRef.current = true;
    const goal = consumeLoginGoal(launchLink.tab === null ? launchLink.action : undefined);
    if (goal && scope && linkAvailable) scope.api.recordRetentionEvent({ event: `login_goal_${goal}` });
    setGarageURL(linkedCar?.id ?? null);
  }, [carsQuery.data, launchLink, linkedCar?.id, scope, linkAvailable]);

  useEffect(() => {
    if (selectedCar && selectedCar.archivedAt === null) {
      saveRememberedCar(user.id, selectedCar.id);
      setRememberedCarId(selectedCar.id);
    }
  }, [user.id, selectedCar]);

  function selectCar(id: number, focusSwitcher = false, direction?: -1 | 1) {
    const token = ++switchToken.current;
    const apply = () => {
      setGarageURL(id);
      setLaunchLink(null);
      setSelection({ id, focusSwitcher });
    };
    const root = document.documentElement;
    if (direction && document.startViewTransition && !prefersReducedMotion()) {
      root.dataset.carSwitch = direction > 0 ? "next" : "prev";
      const transition = document.startViewTransition(() => {
        if (token !== switchToken.current) return;
        flushSync(apply);
      });
      void transition.ready.catch(() => {});
      void transition.finished.catch(() => {}).finally(() => {
        if (switchToken.current === token) delete root.dataset.carSwitch;
      });
      return;
    }
    delete root.dataset.carSwitch;
    apply();
  }

  const showLinkError = carsQuery.data !== undefined && !linkAvailable;
  const focusAfterSelection = selection ? (selection.focusSwitcher ? "switcher" : "tab") : null;
  return {
    carsQuery, cars, activeCars, selectedCar, scope, selectCar, focusAfterSelection,
    launchLink: linkAvailable ? launchLink : null,
    showLinkError,
  } as const;
}
