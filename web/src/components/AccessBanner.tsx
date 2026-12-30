import { t } from '../lib/i18n.ts';
import { useGarageAccess } from "../lib/garage-access.tsx";
import { driveInPrice, SubscribeLink } from "./TelegramLink.tsx";

export function AccessBanner({ viewer = false }: { viewer?: boolean }) {
  const { readOnly, fuelOnly, editor, canSubscribe, onRefresh, refreshing, refreshMessage, onDismissCheckoutError } = useGarageAccess();
  const checkAccess = (
    <button type="button" className="access-banner-btn min-h-tap inline-flex items-center justify-center" onClick={onRefresh} disabled={refreshing}>
      {refreshing ? t("AccessBanner.checking") : t("AccessBanner.checkAccess")}
    </button>
  );
  if (onDismissCheckoutError) return (
    <section className="access-banner flex flex-col gap-2 shrink-0" role="alert">
      <p>{t("AccessBanner.subscriptionsAreTemporarilyUnavailableIfYouVeAlready")}</p>
      <div className="access-banner-actions flex flex-wrap gap-2">
        {checkAccess}
        <button type="button" className="access-banner-btn min-h-tap inline-flex items-center justify-center" onClick={onDismissCheckoutError}>{t("AccessBanner.gotIt")}</button>
      </div>
      {refreshMessage && <p role="status">{refreshMessage}</p>}
    </section>
  );
  if (!readOnly || fuelOnly) return null;
  if (viewer) return <section className="access-banner shrink-0" role="status">
    <p>{t("AccessBanner.viewer")}</p>
  </section>;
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
        {checkAccess}
      </div>
      {refreshMessage && <p>{refreshMessage}</p>}
    </section>
  );
}
