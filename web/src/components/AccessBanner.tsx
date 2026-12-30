import { t } from '../lib/i18n.ts';
import { useGarageAccess } from "../lib/garage-access.tsx";
import { driveInPrice, SubscribeLink } from "./TelegramLink.tsx";

export function AccessBanner() {
  const { readOnly, fuelOnly, editor, canSubscribe, onRefresh, refreshing, refreshMessage, onDismissCheckoutError } = useGarageAccess();
  if (onDismissCheckoutError) return (
    <section className="access-banner flex flex-col gap-2 shrink-0" role="alert">
      <p>{t("AccessBanner.subscriptionsAreTemporarilyUnavailableIfYouVeAlready")}</p>
      <div className="access-banner-actions flex flex-wrap gap-2">
        <button type="button" className="access-banner-btn min-h-tap inline-flex items-center justify-center" onClick={onDismissCheckoutError}>{t("AccessBanner.gotIt")}</button>
      </div>
    </section>
  );
  if (!readOnly || fuelOnly) return null;
  return (
    <section className="access-banner flex flex-col gap-2 shrink-0" role="status">
      <p>
        {editor
          ? t("AccessBanner.theOwnerSGarageIsCurrentlyReadOnly")
          : <>{t("AccessBanner.youCanBrowseTheGarageSaveTheService")}
            {canSubscribe && ` ${driveInPrice}`}</>}
      </p>
      <div className="access-banner-actions flex flex-wrap gap-2">
        {!editor && canSubscribe ? (
          <SubscribeLink className="access-banner-btn min-h-tap inline-flex items-center justify-center">{t("AccessBanner.renewSubscription")}</SubscribeLink>
        ) : null}
        <button type="button" className="access-banner-btn min-h-tap inline-flex items-center justify-center" onClick={onRefresh} disabled={refreshing}>
          {refreshing ? t("AccessBanner.checking") : t("AccessBanner.checkAccess")}
        </button>
      </div>
      {refreshMessage && !editor && <p>{refreshMessage}</p>}
    </section>
  );
}
