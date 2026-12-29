import { useEffect, useState } from "react";
import type { ToastState } from "../components/ToastPill.tsx";
import { t } from "../lib/i18n.ts";
import { channelError, connectPushDevice, pushOfferEvent, useNotificationChannels, usePushDevice } from "../lib/notification-channels.ts";
import { detectWebPushSupport } from "../lib/web-push.ts";

type Offer = "idle" | "offered" | "connecting" | "connected" | "dismissed" | { error: string };

export function usePushOffer(userId: number, enabled: boolean, installed: boolean): ToastState | null {
  const [offer, setOffer] = useState<Offer>("idle");
  const dismissalKey = "checkin:push-offer:" + userId;
  const checking = enabled && offer === "offered";
  const { channels, setChannels, loadError } = useNotificationChannels(userId, checking);
  const push = channels?.webPush;
  const { canConnect, currentDevice, refresh } = usePushDevice(userId, checking, push);
  const paused = push && !push.enabled && push.subscriptions.length > 0;

  useEffect(() => {
    if (checking && (currentDevice || paused)) setOffer("dismissed");
  }, [checking, currentDevice, paused]);

  useEffect(() => {
    if (!enabled || offer !== "idle") return;
    function suggest() {
      const { supported, needsIosInstall, permission } = detectWebPushSupport();
      if (!supported || needsIosInstall || permission === "denied") return;
      try {
        if (!localStorage.getItem(dismissalKey)) setOffer("offered");
      } catch {
        setOffer("offered");
      }
    }
    function onSaved(event: Event) {
      if (event instanceof CustomEvent && event.detail === userId) suggest();
    }
    if (installed) suggest();
    window.addEventListener(pushOfferEvent, onSaved);
    return () => window.removeEventListener(pushOfferEvent, onSaved);
  }, [enabled, installed, offer, userId, dismissalKey]);

  useEffect(() => {
    if (offer !== "connected") return;
    const timeout = window.setTimeout(() => setOffer("dismissed"), 3000);
    return () => window.clearTimeout(timeout);
  }, [offer]);

  function dismiss() {
    setOffer("dismissed");
    try {
      localStorage.setItem(dismissalKey, "1");
    } catch {
      return;
    }
  }

  async function connect(key: string) {
    setOffer("connecting");
    try {
      setChannels(await connectPushDevice(key));
      await refresh();
      setOffer("connected");
    } catch (err) {
      setOffer({ error: channelError(err) });
    }
  }

  if (!enabled || offer === "idle" || offer === "dismissed") return null;
  if (offer === "connecting") return { message: t("NotificationChannelsSection.connecting") };
  if (offer === "connected") return { message: t("NotificationChannelsSection.deviceConnected"), success: true };
  if (typeof offer === "object") return { message: offer.error, onDismiss: () => setOffer("dismissed") };

  if (!push || !canConnect || loadError || paused || push.subscriptions.length >= 10) return null;
  return {
    message: t("NotificationChannelsSection.offer"),
    actionLabel: t("NotificationChannelsSection.enable"),
    onAction: () => void connect(push.vapidPublicKey),
    onDismiss: dismiss,
  };
}
