import { useNotificationChannels } from "../lib/notification-channels.ts";
import { useInboundEmailQuery, useSessionQuery } from "../lib/queries.ts";
import { useMobile } from "./context.ts";

export function useSettingsConnections() {
  const { car, selectedCar, isOnline, isArchived, user } = useMobile();
  const owner = !isArchived && selectedCar.accessRole === "owner";
  const session = useSessionQuery().data;
  const rubles = (selectedCar.currency ?? "RUB") === "RUB";
  const canSetUpMail = rubles && session?.isAdmin && session.user?.id === user.id;
  const mail = useInboundEmailQuery(car.id, owner && isOnline);
  const mailUnconfigured = mail.data?.available === false;
  const hasDrafts = !!mail.data?.pendingDrafts.length;
  const { channels, loadError } = useNotificationChannels(user.id, isOnline && !!session?.botUsername);
  return {
    owner, rubles, canSetUpMail, mail, mailUnconfigured, hasDrafts, channels, loadError,
    showMail: owner && (mail.data?.available || canSetUpMail || hasDrafts || mail.isError),
    showTelegram: !!session?.botUsername && channels?.telegram.available !== false,
  };
}
