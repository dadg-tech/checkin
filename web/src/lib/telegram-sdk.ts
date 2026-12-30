import {
  hideBackButton, hapticFeedbackImpactOccurred, hapticFeedbackNotificationOccurred,
  hapticFeedbackSelectionChanged, init, isTMA, isViewportMounted, mountBackButton,
  mountMiniAppSync, unmountMiniApp, openQrScanner, closeQrScanner, isQrScannerOpened,
  setMiniAppHeaderColor, setMiniAppBackgroundColor, setMiniAppBottomBarColor,
  mountViewport, offBackButtonClick, onBackButtonClick, showBackButton,
  unmountBackButton, unmountViewport, viewportState,
} from "@telegram-apps/sdk-react";

// Keep this module behind the Mini App launch check. The browser bundle needs no native bridge.
export function startTelegramSdk(onViewport: () => void) {
  if (!isTMA()) return;
  const dispose = init({ acceptCustomStyles: false });
  let unsubscribe: (() => void) | undefined;
  let disposed = false;
  let mounted = false;
  let scanning = false;
  const close = () => {
    disposed = true;
    unsubscribe?.();
    if (scanning && isQrScannerOpened()) closeQrScanner.ifAvailable();
    if (mounted) unmountMiniApp();
    unmountViewport();
    unmountBackButton();
    dispose();
  };
  try {
    if (mountMiniAppSync.isAvailable()) {
      mountMiniAppSync();
      mounted = true;
    }
    const back = mountBackButton.isAvailable();
    if (back) mountBackButton();
    if (mountViewport.isAvailable()) {
      void mountViewport({ timeout: 2500 }).then(() => {
        if (disposed) return;
        unsubscribe = viewportState.sub(onViewport);
        onViewport();
      }).catch(() => {
        // The WebApp viewport remains active when older hosts omit an inset response.
      });
    }
    const supportsCustomHeader = setMiniAppHeaderColor.supports.rgb;
    return {
      close,
      colors: mounted ? {
        header: setMiniAppHeaderColor.isAvailable() && supportsCustomHeader() ? setMiniAppHeaderColor : undefined,
        background: setMiniAppBackgroundColor.isAvailable() ? setMiniAppBackgroundColor : undefined,
        bottom: setMiniAppBottomBarColor.isAvailable() ? setMiniAppBottomBarColor : undefined,
      } : undefined,
      scan: openQrScanner.isAvailable() ? (text: string, onText: (code: string) => void) => {
        if (scanning || isQrScannerOpened()) return false;
        const result = openQrScanner({ text, capture: code => !!code.trim() });
        scanning = true;
        void result.then(code => {
          if (!disposed && code?.trim()) onText(code.trim());
        }).catch(() => {
          // Closing the host scanner leaves the receipt draft unchanged.
        }).finally(() => { scanning = false; });
        return true;
      } : undefined,
      viewport: () => isViewportMounted() ? viewportState() : undefined,
      backButton: back ? {
        show: showBackButton, hide: hideBackButton, onClick: onBackButtonClick, offClick: offBackButtonClick,
      } : undefined,
      haptics: hapticFeedbackSelectionChanged.isAvailable() ? {
        selectionChanged: hapticFeedbackSelectionChanged,
        impactOccurred: hapticFeedbackImpactOccurred,
        notificationOccurred: hapticFeedbackNotificationOccurred,
      } : undefined,
    };
  } catch (error) {
    close();
    throw error;
  }
}
