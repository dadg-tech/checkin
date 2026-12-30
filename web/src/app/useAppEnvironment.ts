import { useEventListener, useMediaQuery } from "usehooks-ts";
import { useCallback, useEffect, useLayoutEffect, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { browserPlatform } from "../infrastructure/browserPlatform.ts";
import { watchDraftExpiry } from "../lib/expense-drafts.ts";
import { usePwaInstallState } from "../lib/pwa.ts";
import {
  getMiniAppStartParam,
  initTelegramWebApp,
  subscribeTelegramTheme,
} from "../lib/telegram.ts";
import {
  applyThemePreference,
  loadThemePreference,
  saveThemePreference,
  type ThemePreference,
} from "../lib/theme.ts";
import { bindViewportMetrics } from "../lib/viewport.ts";

export function useAppEnvironment() {
  const queryClient = useQueryClient();
  const [themePref, setThemePref] = useState<ThemePreference>(() => loadThemePreference());
  const [isOnline, setIsOnline] = useState<boolean>(() =>
    typeof navigator === "undefined" ? true : navigator.onLine,
  );
  const [tgReadyTick, setTgReadyTick] = useState(0);

  useEffect(watchDraftExpiry, []);

  // Initialize Telegram Mini App SDK (non-blocking) & unified viewport/keyboard metrics
  useEffect(() => {
    return initTelegramWebApp(() => {
      setTgReadyTick((tick) => tick + 1);
    });
  }, []);

  useEffect(() => {
    return bindViewportMetrics();
  }, []);

  useEventListener("online", () => {
    setIsOnline(true);
    void queryClient.invalidateQueries();
  });
  useEventListener("offline", () => setIsOnline(false));

  const handleChangeTheme = useCallback((nextPref: ThemePreference) => {
    setThemePref(nextPref);
    saveThemePreference(nextPref);
  }, []);

  const inMiniApp = browserPlatform.getRuntimeMode() === "telegram";
  const startParam = getMiniAppStartParam();
  const installState = usePwaInstallState(inMiniApp);

  return {
    themePref,
    handleChangeTheme,
    isOnline,
    tgReadyTick,
    inMiniApp,
    startParam,
    installState,
  };
}

// Apply & sync theme preference (browser OS + Telegram colorScheme)
export function useThemeEffect(themePref: ThemePreference, tgReadyTick: number) {
  const dark = useMediaQuery("(prefers-color-scheme: dark)");
  useLayoutEffect(() => {
    applyThemePreference(themePref);
    return subscribeTelegramTheme(() => applyThemePreference(themePref));
  }, [themePref, tgReadyTick, dark]);
}
