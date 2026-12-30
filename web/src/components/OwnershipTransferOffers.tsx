import { useId, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { TransferOffer, TransferOfferListResponse } from "@shared/types";
import { ApiError, getErrorMessage } from "../lib/api.ts";
import { useCarScope } from "../lib/car-scope.ts";
import { useGarageAccess } from "../lib/garage-access.tsx";
import { ownershipTransferFragment } from "../lib/history-transfer-location.ts";
import { t } from "../lib/i18n.ts";
import { defaultTransferScope, transferExpiry, transferScopeFields, transferScopeLabels, transferScopeText } from "../lib/ownership-transfer.ts";
import { Icon } from "../ui/Icon.tsx";
import { CopyField, formatTokenDate } from "./TokenControls.tsx";

const statusLabels = {
  active: "OwnershipTransfer.active",
  accepted: "OwnershipTransfer.accepted",
  expired: "OwnershipTransfer.expired",
  revoked: "OwnershipTransfer.revoked",
} as const;

export function OwnershipTransferOffers({ archived, isOffline }: { archived: boolean; isOffline: boolean }) {
  const { carId } = useCarScope();
  const [open, setOpen] = useState<boolean>();
  const panelId = useId();
  return (
    <div className="service-book-transfer">
      <button type="button" className="service-book-disclosure flex justify-between items-center min-h-tap gap-2 wrap-anywhere" aria-expanded={!!open} aria-controls={panelId}
        onClick={() => setOpen(!open)}>
        {t(archived ? "OwnershipTransfer.offers" : "OwnershipTransfer.title")}
        <Icon name="next" size={16} className="shrink-0" />
      </button>
      <div id={panelId} hidden={!open}>
        {open !== undefined && <OffersPanel key={carId} archived={archived} isOffline={isOffline} />}
      </div>
    </div>
  );
}

function OffersPanel({ archived, isOffline }: { archived: boolean; isOffline: boolean }) {
  const { api, key } = useCarScope();
  const { manageCar } = useGarageAccess();
  const queryClient = useQueryClient();
  const queryKey = key(["transferOffers"]);
  const [scope, setScope] = useState(defaultTransferScope);
  const [link, setLink] = useState<{ id: number; url: string }>();
  const [confirmId, setConfirmId] = useState<number>();
  const [feedback, setFeedback] = useState("");
  const offers = useQuery({
    queryKey,
    queryFn: ({ signal }) => api.getTransferOffers(signal),
    enabled: !isOffline,
    retry: false,
  });
  const create = useMutation({
    gcTime: 0,
    networkMode: "always",
    mutationFn: api.createTransferOffer,
  });
  const revoke = useMutation({
    networkMode: "always",
    mutationFn: api.revokeTransferOffer,
  });
  const canCreate = manageCar && !archived;
  const busy = create.isPending || revoke.isPending;
  const disabled = isOffline || busy;
  const actionError = create.error ?? revoke.error;

  function refreshOffers() {
    void queryClient.invalidateQueries({ queryKey });
  }

  function createOffer() {
    setFeedback("");
    revoke.reset();
    create.mutate(scope, {
      onSuccess: ({ token, ...offer }) => {
        queryClient.setQueryData<TransferOfferListResponse>(queryKey, (data) => ({
          offers: [offer, ...(data?.offers ?? [])],
        }));
        setLink({ id: offer.id, url: `${window.location.origin}/#${ownershipTransferFragment}=${token}` });
        create.reset();
        refreshOffers();
      },
      onError: refreshOffers,
    });
  }

  function revokeOffer(id: number) {
    setFeedback("");
    create.reset();
    revoke.mutate(id, {
      onSuccess: () => {
        setConfirmId(undefined);
        if (link?.id === id) setLink(undefined);
        setFeedback(t("OwnershipTransfer.linkRevoked"));
        queryClient.setQueryData<TransferOfferListResponse>(queryKey, data => data && ({
          offers: data.offers.map(offer => offer.id === id ? { ...offer, status: "revoked" } : offer),
        }));
        refreshOffers();
      },
      onError: (error) => {
        if (error instanceof ApiError && error.status === 404) {
          setConfirmId(undefined);
          if (link?.id === id) setLink(undefined);
        }
        refreshOffers();
      },
    });
  }

  async function share(url: string) {
    try {
      await navigator.share({ title: t("OwnershipTransfer.title"), url });
    } catch (error) {
      if (!(error instanceof DOMException && error.name === "AbortError")) {
        setFeedback(t("OwnershipTransfer.shareError"));
      }
    }
  }

  function changeScope(field: keyof typeof scope, checked: boolean) {
    setScope(previous => {
      const next = { ...previous, [field]: checked };
      if (!next.includeServiceHistory) {
        next.includeParts = false;
        next.includeWarranties = false;
      }
      if (!next.includeServiceHistory && !next.includeMaintenancePlan) {
        next.includeAmounts = false;
        next.includeNotes = false;
      }
      return next;
    });
  }

  function fieldDisabled(field: keyof typeof scope) {
    if (field === "includeParts" || field === "includeWarranties") return !scope.includeServiceHistory;
    if (field === "includeAmounts" || field === "includeNotes") return !scope.includeServiceHistory && !scope.includeMaintenancePlan;
    return false;
  }

  function offerRow(offer: TransferOffer) {
    return (
      <li key={offer.id}>
        <div className="service-book-toolbar-row flex flex-wrap items-center justify-between gap-2.5 min-w-0">
          <strong>{t(archived && offer.status === "active" ? "OwnershipTransfer.archived" : statusLabels[offer.status])}</strong>
          <span>{t("OwnershipTransfer.created", { date: formatTokenDate(offer.createdAt) })}</span>
        </div>
        <p>{transferScopeText(offer)}</p>
        <time dateTime={offer.expiresAt}>{transferExpiry(offer.expiresAt)}</time>
        {offer.status === "active" && (
          <div className="service-book-toolbar-row flex flex-wrap items-center justify-between gap-2.5 min-w-0">
            {confirmId === offer.id ? (
              <>
                <p>{t("OwnershipTransfer.revokePrompt")}</p>
                <button type="button" className="inline-danger-btn" disabled={disabled}
                  onClick={() => revokeOffer(offer.id)}>{t("OwnershipTransfer.confirmRevoke")}</button>
                <button type="button" className="service-book-btn" disabled={busy}
                  onClick={() => setConfirmId(undefined)}>{t("TokenControls.cancel")}</button>
              </>
            ) : (
              <button type="button" className="inline-danger-btn" disabled={disabled}
                onClick={() => setConfirmId(offer.id)}>{t("OwnershipTransfer.revoke")}</button>
            )}
          </div>
        )}
      </li>
    );
  }

  return (
    <div className="service-book-link grid gap-2 min-w-0">
      {isOffline && <p role="status">{t("OwnershipTransfer.offline")}</p>}
      {canCreate ? (
        <>
          <p className="service-book-screen-note">{t("OwnershipTransfer.sellerHelp")}</p>
          <fieldset className="transfer-scope min-w-0 grid gap-1" disabled={disabled}>
            <legend>{t("OwnershipTransfer.chooseScope")}</legend>
            {transferScopeFields.map(field => (
              <label key={field}>
                <input type="checkbox" checked={scope[field]} disabled={fieldDisabled(field)}
                  onChange={event => changeScope(field, event.currentTarget.checked)} />
                {t(transferScopeLabels[field])}
              </label>
            ))}
          </fieldset>
          <button type="button" className="service-book-btn primary" disabled={disabled} onClick={createOffer}>
            {create.isPending ? t("OwnershipTransfer.creating") : t("OwnershipTransfer.create")}
          </button>
        </>
      ) : !archived && <p className="service-book-screen-note">{t("OwnershipTransfer.readOnly")}</p>}
      {link && offers.data?.offers.some(offer => offer.id === link.id && offer.status === "active") && (
        <>
          <p className="service-book-screen-note">{t("OwnershipTransfer.oneTimeLink")}</p>
          <CopyField label={t("OwnershipTransfer.link")} value={link.url} onFeedback={setFeedback} />
          {typeof navigator.share === "function" && (
            <button type="button" className="service-book-btn" onClick={() => void share(link.url)}>{t("OwnershipTransfer.share")}</button>
          )}
        </>
      )}
      {feedback && <p role="status">{feedback}</p>}
      {actionError && <p role="alert">{actionError === revoke.error && revoke.error instanceof ApiError && revoke.error.status === 404
        ? t("OwnershipTransfer.unavailable") : getErrorMessage(actionError)}</p>}
      <h3 className="service-book-privacy-title">{t("OwnershipTransfer.offers")}</h3>
      {offers.isError && (
        <div className="service-book-toolbar-row flex flex-wrap items-center justify-between gap-2.5 min-w-0">
          <p role="alert">{t("OwnershipTransfer.listError")}</p>
          <button type="button" className="service-book-btn" disabled={isOffline || offers.isFetching}
            onClick={() => void offers.refetch()}>{t("TokenControls.retry")}</button>
        </div>
      )}
      {offers.isLoading && <p role="status">{t("App.loading")}</p>}
      {offers.data && (offers.data.offers.length
        ? <ul className="mcp-tokens">{offers.data.offers.map(offerRow)}</ul>
        : <p>{t("OwnershipTransfer.noOffers")}</p>)}
    </div>
  );
}
