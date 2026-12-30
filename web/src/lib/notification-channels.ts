import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { NotificationChannelsState } from "@shared/types";
import { api, ApiError, getErrorMessage } from "./api.ts";
import { language, locale, t } from "./i18n.ts";
import { isActiveUser } from "./queries/keys.ts";
import { detectWebPushSupport, getBrowserPushDevice, guessDeviceLabel, subscribeBrowserPush } from "./web-push.ts";

const SUBSCRIPTION_INCOMPLETE = "subscription_incomplete";
const PERMISSION_DISMISSED = "permission_dismissed";

export function deliveryStatus({ telegram, webPush, ntfy, email }: NotificationChannelsState, inactive = t("NotificationChannelsSection.off")) {
  const active = [];
  if (telegram.available && telegram.enabled) active.push("Telegram");
  const count = webPush.subscriptions.length;
  if (webPush.available && webPush.enabled && count) {
    const plural = new Intl.PluralRules(locale).select(count);
    const unit = language === "en" ? (count === 1 ? "device" : "devices")
      : plural === "one" ? "устройство" : plural === "few" ? "устройства" : "устройств";
    active.push(count + " " + unit);
  }
  if (ntfy.available && ntfy.enabled && ntfy.topic) active.push("ntfy");
  if (email.available && email.enabled && email.verified && email.address) active.push(t("NotificationChannelsSection.emailTitle"));
  return active.join(" · ") || inactive;
}

export function useNotificationChannels(userId: number, enabled: boolean) {
  const client = useQueryClient();
  const queryKey = ["account", userId, "notification-channels"] as const;
  const query = useQuery({
    queryKey,
    queryFn: ({ signal }) => api.notificationChannels(signal),
    enabled,
    retry: false,
    gcTime: 0,
  });

  function setChannels(state: NotificationChannelsState) {
    if (!isActiveUser(client, userId)) return;
    void client.cancelQueries({ queryKey });
    client.setQueryData(queryKey, state);
  }

  return { channels: query.data, loading: query.isFetching, loadError: query.error, reload: query.refetch, setChannels };
}

export function usePushDevice(userId: number, enabled: boolean, push?: NotificationChannelsState["webPush"]) {
  const query = useQuery({
    queryKey: ["account", userId, "push-device"],
    queryFn: async () => {
      const support = detectWebPushSupport();
      const device = support.supported ? await getBrowserPushDevice() : null;
      return { ...support, supported: !!device, hash: device?.hash ?? null };
    },
    enabled,
    retry: false,
    gcTime: 0,
    refetchOnWindowFocus: "always",
  });
  const support = query.data;
  const currentDevice = support?.hash ? push?.subscriptions.find(device => device.endpointHash === support.hash) : undefined;
  const canConnect = push?.available && !!push.vapidPublicKey && support?.supported &&
    !support.needsIosInstall && support.permission !== "denied" && !currentDevice;
  return { support, currentDevice, canConnect, refresh: query.refetch };
}

export async function connectPushDevice(key: string) {
  const permission = Notification.permission === "default" ? await Notification.requestPermission() : Notification.permission;
  if (permission === "denied") throw new DOMException("Permission denied", "NotAllowedError");
  if (permission !== "granted") throw new Error(PERMISSION_DISMISSED);
  const subscription = await subscribeBrowserPush(key);
  const { endpoint, keys } = subscription.toJSON();
  const { p256dh, auth } = keys ?? {};
  if (!endpoint || !p256dh || !auth) throw new Error(SUBSCRIPTION_INCOMPLETE);
  return api.saveWebPushSubscription({ endpoint, keys: { p256dh, auth }, deviceLabel: guessDeviceLabel() });
}

export function channelError(error: unknown): string {
  if (error instanceof ApiError) {
    switch (error.code) {
      case "subscription_limit":
        return t("NotificationChannelsSection.subscriptionLimit");
      case "verification_rate_limit":
        return t("NotificationChannelsSection.verificationRateLimit");
      case "invalid_verification_code":
        return t("NotificationChannelsSection.invalidVerificationCode");
      case "notification_channel_unavailable":
        return t("NotificationChannelsSection.channelUnavailable");
      case "notification_delivery_failed":
        return t("NotificationChannelsSection.deliveryFailed");
      default:
        break;
    }
  }
  if (error instanceof Error) {
    if (error.name === "NotAllowedError" || error.name === "PermissionDeniedError") {
      return t("NotificationChannelsSection.browserPermissionDenied");
    }
    if (error.message === PERMISSION_DISMISSED) return t("NotificationChannelsSection.permissionDismissed");
    if (error.message === SUBSCRIPTION_INCOMPLETE) {
      return t("NotificationChannelsSection.subscriptionFailed");
    }
  }
  return getErrorMessage(error);
}

export const pushOfferEvent = "checkin:offer-push";

export function offerPush(userId: number) {
  window.dispatchEvent(new CustomEvent(pushOfferEvent, { detail: userId }));
}
