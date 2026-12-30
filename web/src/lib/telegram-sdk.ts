import {
  hideBackButton, hapticFeedbackImpactOccurred, hapticFeedbackNotificationOccurred,
  hapticFeedbackSelectionChanged, init, isTMA, isViewportMounted, mountBackButton,
  mountViewport, offBackButtonClick, onBackButtonClick, showBackButton,
  unmountBackButton, unmountViewport, viewportState,
} from "@telegram-apps/sdk-react";

// Keep this module behind the Mini App launch check. The browser bundle needs no native bridge.
export function startTelegramSdk(onViewport: () => void) {
  if (!isTMA()) return;
  const dispose = init({ acceptCustomStyles: false });
  let unsubscribe: (() => void) | undefined;
  let disposed = false;
  const close = () => {
    disposed = true;
    unsubscribe?.();
    unmountViewport();
    unmountBackButton();
    dispose();
  };
  try {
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
    return {
      close,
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
