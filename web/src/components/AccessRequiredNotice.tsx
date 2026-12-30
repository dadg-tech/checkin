import { t } from '../lib/i18n.ts';
import { Icon } from "../ui/Icon.tsx";
import { driveInPrice, SubscribeLink } from "./TelegramLink.tsx";

export function AccessRequiredNotice({ canSubscribe, onCheck }: { canSubscribe?: boolean; onCheck?: () => void }) {
  return (
    <div className="auth-notice" role="alert">
      <strong>{t("AccessRequiredNotice.garageAccess")}</strong>
      {canSubscribe
        ? t("AccessRequiredNotice.signInWithAnInvitationOrSubscribeThrough")
        : t("AccessRequiredNotice.signInWithAnInvitationIfYouAlready")}
      {canSubscribe && ` ${driveInPrice}`}
      {canSubscribe && <SubscribeLink className="access-subscribe">{t("AccessRequiredNotice.subscribe")} <Icon name="forward" size={16} /></SubscribeLink>}
      {onCheck && <button type="button" className="auth-secondary-btn" onClick={onCheck}>{t("AccessRequiredNotice.checkAccess")}</button>}
    </div>
  );
}
