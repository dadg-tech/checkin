import { t } from '../lib/i18n.ts';
import { useGarageAccess } from "../lib/garage-access.tsx";
import { driveInPrice, SubscribeLink } from "./TelegramLink.tsx";

export function AccessBanner() {
  const { readOnly, editor, canSubscribe, onRefresh, refreshing, refreshMessage, onDismissCheckoutError } = useGarageAccess();
  if (onDismissCheckoutError) return (
    <section className="access-banner" role="alert">
      <p>{t("AccessBanner.subscriptionsAreTemporarilyUnavailableIfYouVeAlready")}</p>
      <div className="access-banner-actions">
        <button type="button" className="access-banner-btn" onClick={onDismissCheckoutError}>{t("AccessBanner.gotIt")}</button>
      </div>
    </section>
  );
  if (!readOnly) return null;
  return (
    <section className="access-banner" role="status">
      <p>
        {editor
          ? t("AccessBanner.theOwnerSGarageIsCurrentlyReadOnly")
          : <>{t("AccessBanner.youCanBrowseTheGarageSaveTheService")}
            {canSubscribe && ` ${driveInPrice}`}</>}
      </p>
      <div className="access-banner-actions">
        {!editor && canSubscribe ? (
          <SubscribeLink className="access-banner-btn">{t("AccessBanner.renewSubscription")}</SubscribeLink>
        ) : null}
        <button type="button" className="access-banner-btn" onClick={onRefresh} disabled={refreshing}>
          {refreshing ? t("AccessBanner.checking") : t("AccessBanner.checkAccess")}
        </button>
      </div>
      {refreshMessage && !editor && <p>{refreshMessage}</p>}
    </section>
  );
}
