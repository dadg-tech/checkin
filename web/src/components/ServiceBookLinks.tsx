import type { HistorySelectionRequest, ServiceBookResponse } from "@shared/types";
import { language, t } from "../lib/i18n.ts";
import { useId, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ApiError, getErrorMessage } from "../lib/api.ts";
import { useCarScope } from "../lib/car-scope.ts";
import type { FriendInviteMoment } from "../lib/friend-invite-prompt.ts";
import { useGarageAccess } from "../lib/garage-access.tsx";
import type { RedactionGuarantee } from "../lib/resale-passport.ts";
import { shareLink } from "../lib/share-link.ts";
import { FriendInvitePrompt } from "./FriendInvitePrompt.tsx";
import { HistorySelection } from "./HistorySelection.tsx";
import { LinkRevokeButton } from "./LinkRevokeButton.tsx";
import { Icon } from "../ui/Icon.tsx";
import { CopyField } from "./TokenControls.tsx";
import { LazyPanel } from "./ChunkBoundary.tsx";

const loadDossierQR = () => import("qrcode.react").then(module => ({ default: module.QRCodeSVG }));

function DossierQR({ path }: { path: string }) {
  const [visible, setVisible] = useState(false);
  return <details onToggle={event => setVisible(event.currentTarget.open)}>
    <summary className="service-book-btn">{t("ServiceBookLinks.showQR")}</summary>
    {visible && <>
      <p className="service-book-screen-note">{t("ServiceBookLinks.qrPrivacy")}</p>
      <LazyPanel
        load={loadDossierQR}
        componentProps={{ value: window.location.origin + path, size: 192, level: "M" as const, marginSize: 4, title: t("ServiceBookLinks.showQR") }}
        loading={<p role="status">{t("App.loading")}</p>}
        errorMessage={t("ServiceBookLinks.qrUnavailable")}
      />
    </>}
  </details>;
}

type LinkAction = "share" | "unshare" | "transfer" | "cancelTransfer";

export function ServiceBookLinks({
  inMiniApp,
  isOffline,
  redactionGuarantees,
  maskedVin,
  report,
}: {
  inMiniApp: boolean;
  isOffline: boolean;
  redactionGuarantees: readonly RedactionGuarantee[];
  maskedVin: string | null;
  report: ServiceBookResponse;
}) {
  const { api, key, carId } = useCarScope();
  const { manageCar } = useGarageAccess();
  const client = useQueryClient();
  const linksKey = key(["serviceBookLinks"]);
  const links = useQuery({
    queryKey: linksKey,
    queryFn: ({ signal }) => api.getBookLinks(signal),
    gcTime: 0,
    retry: false,
    networkMode: "always",
  });
  const [transferOpen, setTransferOpen] = useState<boolean>();
  const transferId = useId();
  const transferToggle = useRef<HTMLButtonElement>(null);
  const publishButton = useRef<HTMLButtonElement>(null);
  const [transferPath, setTransferPath] = useState("");
  const [dossierFeedback, setDossierFeedback] = useState("");
  const [transferFeedback, setTransferFeedback] = useState("");
  const [hideAmounts, setHideAmounts] = useState(true);
  const [dossier, setDossier] = useState<{ path: string; hideAmounts: boolean }>();
  const [inviteMoment, setInviteMoment] = useState<FriendInviteMoment | null>(null);
  const action = useMutation({
    gcTime: 0,
    networkMode: "always",
    mutationFn: async ({ kind, selection }: { kind: LinkAction; selection?: HistorySelectionRequest }) => {
      switch (kind) {
        case "share": return (await api.shareDossier({ hideAmounts })).path;
        case "unshare": await api.revokeDossier(); return "";
        case "transfer": return selection ? (await api.createHistoryTransfer(selection)).path : "";
        case "cancelTransfer": await api.revokeHistoryTransfer(); return "";
      }
    },
    onError: (error, { kind }) => {
      if (kind === "cancelTransfer" && error instanceof ApiError && error.status === 404) {
        setTransferPath("");
      }
      void links.refetch();
    },
  });
  const disabled = isOffline || action.isPending || links.isFetching;
  const shareActive = links.data?.shareActive;
  const canReuseDossier = shareActive && dossier?.hideAmounts === hideAmounts;
  const transferActive = links.data?.transferActive;

  function share(path: string) {
    void shareLink(window.location.origin + path, inMiniApp, t("ServiceBookLinks.checkInServiceBook"), t("ServiceBookLinks.dossierLinkCopied"))
      .then(setDossierFeedback);
  }

  function changeLink(kind: LinkAction, selection?: HistorySelectionRequest) {
    setDossierFeedback("");
    setTransferFeedback("");
    if (kind === "share" && canReuseDossier && dossier) {
      action.reset();
      share(dossier.path);
      return;
    }
    action.mutate({ kind, selection }, {
      onSuccess: (path) => {
        if (kind === "share" || kind === "unshare") {
          setDossier(path ? { path, hideAmounts } : undefined);
          client.setQueryData(linksKey, { ...links.data, shareActive: Boolean(path) });
          if (path) {
            share(path);
            if (kind === "share") setInviteMoment("dossier_share");
          } else {
            setInviteMoment(null);
            setDossierFeedback(t("ServiceBookLinks.dossierLinkRevoked"));
            requestAnimationFrame(() => publishButton.current?.focus());
          }
        } else {
          client.setQueryData(linksKey, { ...links.data, transferActive: Boolean(path), transferLegacy: undefined });
          setTransferPath(path);
          if (!path) {
            setTransferFeedback(t("ServiceBookLinks.transferCanceledTheHistoryStaysWithYou"));
            requestAnimationFrame(() => transferToggle.current?.focus());
          }
        }
      },
    });
  }

  const privacyBlock = (
    <div className="service-book-privacy grid gap-2 mb-3 p-3 bg-group min-w-0">
      <div className="service-book-privacy-head flex flex-wrap items-center justify-between gap-x-2 gap-y-1 min-w-0">
        <h3 className="service-book-privacy-title">{t("ServiceBookLinks.serverSidePrivacy")}</h3>
        <span className="service-book-privacy-tag text-secondary">/v/#token</span>
      </div>
      <p className="service-book-screen-note">
        {t("ServiceBookLinks.theServerRemovesPrivateDataBeforeSendingThe")}
      </p>
      <ul className="service-book-privacy-list grid grid-cols-1 gap-[6px] min-w-0">
        {redactionGuarantees.map((item) => (
          <li key={item.id} data-guarantee={item.id}>
            <strong>{item.title}</strong>
            <span>{item.description}</span>
          </li>
        ))}
      </ul>
      <p className="service-book-privacy-vin text-secondary wrap-anywhere">
        {t("ServiceBookLinks.vinOnThePublicPage")}{" "}
        {maskedVin ? <span className="tnum">{maskedVin}</span> : t("ServiceBookLinks.missingOrIncomplete")}
      </p>
    </div>
  );

  if (!links.data) {
    return (
      <>
        {privacyBlock}
        {links.isError ? (
          <div role="alert" className="service-book-toolbar-row flex flex-wrap items-center justify-between gap-2.5 min-w-0">
            <p className="service-book-screen-note">{t("ServiceBookLinks.couldNotCheckLinks")}{getErrorMessage(links.error)}</p>
            <button type="button" className="service-book-btn" disabled={disabled} onClick={() => void links.refetch()}>
              {t("ServiceBookLinks.checkAgain")}
            </button>
          </div>
        ) : <p role="status" className="service-book-screen-note">{t("ServiceBookLinks.checkingLinks")}</p>}
      </>
    );
  }

  return (
    <>
      {privacyBlock}
      {(manageCar || shareActive) && (
        <>
          <div className="service-book-publish flex-wrap">
            {manageCar && (
              <>
                <label className="service-book-toolbar-row flex flex-wrap items-center justify-between gap-2.5 min-w-0">
                  <input type="checkbox" checked={hideAmounts} disabled={disabled}
                    onChange={event => setHideAmounts(event.currentTarget.checked)} />
                  {t("ServiceBookLinks.hidePrices")}
                </label>
                {disabled
                  ? <button type="button" className="service-book-btn" disabled>{t("HistorySelection.previewDossier")}</button>
                  : <a className="service-book-btn" href={`${api.dossierPreviewPath(hideAmounts)}&lang=${language}`} target="_blank" rel="noopener noreferrer">
                    {t("HistorySelection.previewDossier")}
                  </a>}
                <button type="button" ref={publishButton} className="service-book-btn primary" disabled={disabled}
                  onClick={() => changeLink("share")}>
                  <Icon name="upload" size={20} />
                  {shareActive && !canReuseDossier ? t("ServiceBookLinks.replaceDossierLink") : t("ServiceBookLinks.shareDossierLink")}
                </button>
              </>
            )}
            <p className="service-book-screen-note">
              {t("ServiceBookLinks.theLinkIsValidFor30DaysAnyone")}
            </p>
          </div>
          {shareActive && (
            <div className="service-book-link grid gap-2 min-w-0">
              {dossier ? (
                <>
                  <CopyField label={t("ServiceBookLinks.dossierLink")} value={window.location.origin + dossier.path} onFeedback={setDossierFeedback} />
                  <p className="service-book-screen-note">
                    {t("ServiceBookLinks.pricesOnTheActiveLinkAre")}{dossier.hideAmounts ? t("ServiceBookLinks.hidden") : t("ServiceBookLinks.visible")}.
                  </p>
                  {canReuseDossier && <DossierQR key={dossier.path} path={dossier.path} />}
                </>
              ) : (
                <p className="service-book-screen-note">{t("ServiceBookLinks.theLinkIsActiveCreatingANewLink")}</p>
              )}
              <div className="service-book-toolbar-row flex flex-wrap items-center justify-between gap-2.5 min-w-0">
                {dossier && <a className="service-book-btn" href={dossier.path} target="_blank" rel="noopener noreferrer">{t("ServiceBookLinks.openDossier")}</a>}
                <LinkRevokeButton disabled={disabled} label={t("ServiceBookLinks.revokeLink")}
                  prompt={t("ServiceBookLinks.confirmRevokeDossier")} onConfirm={() => changeLink("unshare")} />
              </div>
            </div>
          )}
        </>
      )}
      {dossierFeedback && <p className="service-book-screen-note" role="status">{dossierFeedback}</p>}
      <FriendInvitePrompt moment={inviteMoment} inMiniApp={inMiniApp} />

      {(manageCar || transferActive) && (
        <div className="service-book-transfer">
          <button type="button" ref={transferToggle} className="service-book-disclosure flex justify-between items-center min-h-tap gap-2 wrap-anywhere"
            aria-expanded={!!transferOpen} aria-controls={transferId}
            onClick={() => setTransferOpen(!transferOpen)}>
            {t(transferActive ? "ServiceBookLinks.transferAwaitingConfirmation" : "ServiceBookLinks.transferHistoryToTheBuyer")}
            <Icon name="next" size={16} className="shrink-0" />
          </button>
          <div id={transferId} hidden={!transferOpen}>
            {transferOpen !== undefined && (
              <div className="service-book-link grid gap-2 min-w-0">
                <p className="service-book-screen-note">
                  {t(links.data.transferLegacy ? "ServiceBookLinks.sendTheLinkOnlyToTheBuyerThe" : "HistorySelection.linkHelp")}
                </p>
                {transferActive ? (
                  <>
                    {transferPath ? (
                      <CopyField label={t("ServiceBookLinks.singleUseBuyerLink")}
                        value={window.location.origin + transferPath} onFeedback={setTransferFeedback} />
                    ) : (
                      <p className="service-book-screen-note">
                        {t("ServiceBookLinks.theLinkAppearsOnlyWhenYouCreateIt")}
                      </p>
                    )}
                    <LinkRevokeButton disabled={disabled} label={t("ServiceBookLinks.cancelTransfer")}
                      prompt={t("ServiceBookLinks.confirmCancelTransfer")} onConfirm={() => changeLink("cancelTransfer")} />
                  </>
                ) : (
                  <HistorySelection key={carId} report={report} disabled={disabled}
                    onCreate={selection => changeLink("transfer", selection)} />
                )}
              </div>
            )}
          </div>
        </div>
      )}
      {action.isError && <p className="service-book-screen-note" role="alert">{action.variables.kind === "cancelTransfer" && action.error instanceof ApiError && action.error.status === 404
        ? t("HistorySelection.offerUnavailable") : getErrorMessage(action.error)}</p>}
      {transferFeedback && <p className="service-book-screen-note" role="status">{transferFeedback}</p>}
    </>
  );
}
