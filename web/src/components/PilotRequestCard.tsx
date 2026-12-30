import { t } from "../lib/i18n.ts";
import { useCallback, useState } from "react";
import type { Attachment, PilotConfirm, PilotNeed, PilotOffer, PilotOption, PilotPartner, PilotRequest, PilotRevision } from "@shared/types";
import { getErrorMessage } from "../lib/api.ts";
import { formatDateRu, todayIso } from "../lib/date.ts";
import { formatKopecks } from "../lib/money.ts";
import { useAttachmentsQuery, useUploadAttachmentMutation } from "../lib/queries.ts";
import { visitCost } from "../lib/pilot-visit.ts";
import { formatSupplyQuantity } from "../lib/supplies.ts";
import { AttachmentPreview } from "./AttachmentSection.tsx";
import { PilotConfirmation } from "./PilotConfirmation.tsx";
import "./PilotRequestCard.css";

interface CardProps {
  request: PilotRequest;
  partners: PilotPartner[];
  disabled: boolean;
  odometerKm: number;
  onNotify: (message: string) => void;
  onAction: (action: "book" | "confirm" | "cancel" | "reject" | "agree", input?: PilotOption | PilotConfirm | { revision: PilotRevision }) => Promise<void>;
}

const status = {
  open: t("PilotRequestCard.collectingQuotes"),
  booked: t("PilotRequestCard.bookingConfirmed"),
  reported: t("PilotRequestCard.reviewTheWorkOrder"),
  confirmed: t("PilotRequestCard.visitConfirmed"),
  cancelled: t("PilotRequestCard.requestCanceled"),
};

export function pilotJobTitle(kind: PilotRequest["kind"], title: string) {
  if (kind === "wash" && title === "Мойка") return t("PilotRequestCard.wash");
  if (kind === "detailing" && title === "Детейлинг") return t("PilotRequestCard.detailing");
  return title;
}

function date(value: string) {
  return formatDateRu(value.slice(0, 10), Number(todayIso().slice(0, 4)));
}

function slot(value: string) {
  return `${date(value)}, ${value.slice(11, 16)}`;
}

function price(amount?: number) {
  return amount == null ? t("PilotRequestCard.notSpecified") : formatKopecks(amount);
}

function units(need: PilotNeed, quantity: number) {
  return formatSupplyQuantity({ unit: need.unit, quantity });
}

function optionTitle(option: PilotOption, offer: PilotOffer) {
  if (option.mode === "pass") return t("PilotRequestCard.coveredByPass");
  if (offer.visits === 4) return t("PilotRequestCard.4WashesInOneMonth");
  if (offer.partner.kind === "care") return t("PilotRequestCard.oneVisit");
  if (option.mode === "turnkey") return t("PilotRequestCard.allInclusive");
  if (option.mode === "original") return t("PilotRequestCard.originalPartsOnly");
  return option.purchases?.length ? t("PilotRequestCard.laborAndPartsBasket") : t("PilotRequestCard.bringYourOwnParts");
}

function Partner({ offer }: { offer: PilotOffer }) {
  return (
    <div>
      <div className="pilot-card-line flex items-baseline flex-wrap justify-between"><strong>{offer.partner.name}</strong><time>{slot(offer.slot)}</time></div>
      <p>{offer.partner.address}</p>
      {offer.details && <p>{offer.details}</p>}
      {offer.discount ? <b className="pilot-card-hot">{t("PilotRequestCard.lastMinuteSlotDiscountDiscountIncluded", { discount: offer.discount })}</b> : null}
    </div>
  );
}

function Breakdown({ request, option, offer }: { request: PilotRequest; option: PilotOption; offer: PilotOffer }) {
  if (option.mode === "turnkey") {
    if (offer.partner.kind === "care") {
      return <p>{offer.visits === 4 ? t("PilotRequestCard.theFirstVisitIsIncludedInThePass") : t("PilotRequestCard.thePartnerProvidesAllNecessarySupplies")}</p>;
    }
    const labor = offer.turnkeyLaborKopecks;
    return (
      <div className="pilot-card-stack">
        <div className="pilot-card-line flex items-baseline flex-wrap justify-between"><span>{t("PilotRequestCard.labor")}</span><b>{labor == null ? t("PilotRequestCard.includedInThePrice") : formatKopecks(labor)}</b></div>
        <div className="pilot-card-line flex items-baseline flex-wrap justify-between"><span>{t("PilotRequestCard.shopMaterials")}</span><b>{labor == null ? t("PilotRequestCard.includedInThePrice") : formatKopecks(option.totalKopecks - labor)}</b></div>
        <p>{t("PilotRequestCard.theRepairShopWillCheckCompatibilityAndProvide")}</p>
        {request.needs.map((need, index) => (
          <div className="pilot-card-line flex items-baseline flex-wrap justify-between" key={index}><span>{need.name}</span><b>{formatSupplyQuantity(need)}</b></div>
        ))}
      </div>
    );
  }
  if (option.mode === "pass") return <p>{t("PilotRequestCard.thisVisitWillUseOneCreditFromPass")}{request.passId}.</p>;
  return (
    <div className="pilot-card-stack">
      <div className="pilot-card-line flex items-baseline flex-wrap justify-between"><span>{t("PilotRequestCard.labor")}</span><b>{price(offer.laborKopecks)}</b></div>
      <p>{t("PilotRequestCard.repairShopMaterialsAreExcluded")}</p>
      {request.needs.map((need, index) => need.fromStock ? (
        <p key={index}>{t("PilotRequestCard.bring")}{need.name}, {units(need, need.fromStock)}</p>
      ) : null)}
      {request.offers.map((shop) => {
        const parts = option.purchases?.filter((part) => part.offerId === shop.id);
        if (!parts?.length) return null;
        return (
          <div className="pilot-card-shop" key={shop.id}>
            <strong>{shop.partner.name}</strong>
            {parts.map((part) => {
              const need = request.needs[part.index]!;
              return (
                <div key={part.index}>
                  <div className="pilot-card-line flex items-baseline flex-wrap justify-between">
                    <span>{need.name}, {units(need, need.quantity - (need.fromStock ?? 0))}</span>
                    <b>{formatKopecks(part.priceKopecks)}</b>
                  </div>
                  <p>{part.original ? t("PilotRequestCard.original") : t("PilotRequestCard.aftermarket")} · {part.sku}</p>
                </div>
              );
            })}
            <div className="pilot-card-line flex items-baseline flex-wrap justify-between">
              <span>{t("PilotRequestCard.deliveryBy")}{slot(shop.slot)}</span><b>{price(shop.deliveryKopecks)}</b>
            </div>
          </div>
        );
      })}
      {option.purchases?.length ? (
        <div>
          <p>{t("PilotRequestCard.theStoresCheckedCompatibilityDeliveryIsChargedOnce")}</p>
          <p>{t("PilotRequestCard.deliveryAddressForTheStore")}{offer.partner.name}, {offer.partner.address}</p>
        </div>
      ) : <p>{t("PilotRequestCard.youDonTNeedToBuyMoreParts")}</p>}
      {request.needs.some(need => need.fromStock) && <p>{t("PilotRequestCard.checkWithTheRepairShopThatYourParts")}</p>}
    </div>
  );
}

function Offers({ request, disabled, book }: Pick<CardProps, "request" | "disabled"> & { book: (option: PilotOption) => void }) {
  const shops = request.offers.filter((offer) => offer.partner.kind === "shop");
  const complete = request.options.filter(option => visitCost(request, option));
  const minimum = complete[0]?.totalKopecks;
  function lowestTotal(offer: PilotOffer) {
    return complete.find((option) => option.offerId === offer.id)?.totalKopecks ?? Infinity;
  }
  const services = request.offers
    .filter((offer) => offer.partner.kind !== "shop")
    .sort((a, b) => lowestTotal(a) - lowestTotal(b) || a.slot.localeCompare(b.slot));
  return (
    <>
      {!services.length && <p>{t("PilotRequestCard.noSlotsAreAvailableYetRefreshLaterOr")}</p>}
      {request.stockUnavailable && <p role="alert">{t("PilotRequestCard.yourRemainingStockNoLongerCoversThisRequest")}</p>}
      {services.length > 0 && <p>{t("PilotRequestCard.timesAreLocalToKazanThePilotRecords")}</p>}
      {services.map((offer) => {
        const options = complete.filter((option) => option.offerId === offer.id);
        const waitingForParts = !request.stockUnavailable && !!offer.laborKopecks && !options.some(o => o.mode === "basket" || o.mode === "original");
        return (
          <section key={offer.id} className="pilot-card-offer">
            <Partner offer={offer} />
            {offer.unavailable ? (
              <p>{offer.unavailable === "busy" ? t("PilotRequestCard.thisSlotIsTaken") : t("PilotRequestCard.thisQuoteHasExpired")}{t("PilotRequestCard.chooseADifferentTime")}</p>
            ) : waitingForParts ? (
              <p>{t("PilotRequestCard.labor2")}{price(offer.laborKopecks)}{t("PilotRequestCard.theTotalIsPendingUntilEveryPartHas")}</p>
            ) : !options.length && <p>{t("PilotRequestCard.bookingUnavailableCheckTheTimingAndQuoteDetails")}</p>}
            {options.map((option) => (
              <details key={JSON.stringify(option)} className="pilot-card-option">
                <summary tabIndex={0}>
                  <span>{optionTitle(option, offer)}</span>
                  <b>{formatKopecks(option.totalKopecks)}</b>
                  {complete.length > 1 && option.totalKopecks === minimum && offer.partner.kind === "service" &&
                    <small>{t("PilotRequestCard.lowestPriceAmongCompleteOffers")}</small>}
                </summary>
                <Breakdown request={request} option={option} offer={offer} />
                <div className="pilot-card-line flex items-baseline flex-wrap justify-between"><strong>{t("PilotRequestCard.total")}</strong><strong>{formatKopecks(option.totalKopecks)}</strong></div>
                <p>{t("PilotRequestCard.payPartnersDirectly")}</p>
                <button type="button" disabled={disabled} className="pilot-card-primary" onClick={() => book(option)}>
                  {t("PilotRequestCard.book")}{slot(offer.slot)}
                </button>
              </details>
            ))}
          </section>
        );
      })}
      {shops.length > 0 && (
        <details>
          <summary tabIndex={0}>{t("PilotRequestCard.storeQuotes")}{shops.length}</summary>
          {shops.map((shop) => (
            <div className="pilot-card-shop" key={shop.id}>
              <strong>{shop.partner.name}</strong>
              <p>{t("PilotRequestCard.deliveryBy")}{slot(shop.slot)}{t("PilotRequestCard.inKazan")}{price(shop.deliveryKopecks)}</p>
              {shop.unavailable && <p>{t("PilotRequestCard.thisQuoteHasExpired")}</p>}
              {shop.parts?.map((part, index) => (
                <div key={index}>
                  <div className="pilot-card-line flex items-baseline flex-wrap justify-between">
                    <span>{request.needs[part.index]?.name}</span><b>{price(part.priceKopecks)}</b>
                  </div>
                  <p>{part.original ? t("PilotRequestCard.original") : t("PilotRequestCard.aftermarket")} · {part.sku}</p>
                  <p>{part.compatible ? t("PilotRequestCard.storeVerifiedCompatibility") : t("PilotRequestCard.compatibilityUnverified")}</p>
                </div>
              ))}
            </div>
          ))}
        </details>
      )}
    </>
  );
}

function Passport({ logId, disabled, onNotify }: Pick<CardProps, "disabled" | "onNotify"> & { logId: number }) {
  const [open, setOpen] = useState(false);
  const [preview, setPreview] = useState<Attachment | null>(null);
  const closePreview = useCallback(() => setPreview(null), []);
  const target = { serviceLogId: logId };
  const query = useAttachmentsQuery(target, open);
  const upload = useUploadAttachmentMutation();
  async function addPhoto(phase: string, file: File) {
    if (file.size > 10 * 1024 * 1024) {
      onNotify(t("PilotRequestCard.maximumPhotoSizeIs10MB"));
      return;
    }
    try {
      await upload.mutateAsync({ target, file: new File([file], `${phase} · ${file.name}`, { type: file.type }) });
      onNotify(t("PilotRequestCard.photoSavedInServiceHistory"));
    } catch (error) {
      onNotify(getErrorMessage(error));
    }
  }
  return (
    <details onToggle={(event) => setOpen(event.currentTarget.open)}>
      <summary tabIndex={0}>{t("PilotRequestCard.detailingRecordBeforeAndAfterPhotos")}</summary>
      {query.isError && <p role="alert">{getErrorMessage(query.error)}</p>}
      {query.isLoading && <p>{t("PilotRequestCard.loadingPhotos")}</p>}
      <div className="pilot-card-photos grid grid-cols-2 gap-2">
        {["До", "После"].map((phase) => (
          <div key={phase} className="pilot-card-stack">
            <label>
              {phase === "До" ? t("PilotRequestCard.before") : t("PilotRequestCard.after")}{t("PilotRequestCard.add")}
              <input type="file" className="sr-only" accept="image/jpeg,image/png,image/webp" disabled={disabled || upload.isPending}
                onChange={(event) => {
                  const file = event.target.files?.[0];
                  event.target.value = "";
                  if (file) void addPhoto(phase, file);
                }} />
            </label>
            {query.data?.items.filter((file) => file.originalName.startsWith(phase + " · ") && file.contentType.startsWith("image/")).map((file) => (
              <button key={file.id} className="pilot-photo-preview" type="button" onClick={() => setPreview(file)}>
                <img alt={file.originalName} src={file.fileUrl} loading="lazy" />
              </button>
            ))}
          </div>
        ))}
      </div>
      {preview && <AttachmentPreview attachment={preview} onClose={closePreview} />}
    </details>
  );
}

export function PilotRequestCard({ request, partners, disabled, odometerKm, onAction, onNotify }: CardProps) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [cancelling, setCancelling] = useState(false);
  const { booking, report, revision, agreement, state } = request;
  const offer = request.offers.find((item) => item.id === booking?.offerId);
  const cost = booking && visitCost(request, booking);
  const title = pilotJobTitle(request.kind, request.title);
  const agreedDetails = agreement?.details || offer?.details || request.scope || title;
  const agreedService = agreement?.amountKopecks ?? cost?.service;
  const proposal = report ?? revision;
  const difference = proposal && agreedService != null ? proposal.amountKopecks - agreedService : 0;
  const changed = difference !== 0 || proposal?.details !== agreedDetails;
  const locked = busy || disabled;
  async function act(...params: Parameters<CardProps["onAction"]>) {
    if (locked) return;
    setBusy(true);
    setError("");
    try {
      await onAction(...params);
      setCancelling(false);
    } catch (err) {
      setError(getErrorMessage(err));
    } finally {
      setBusy(false);
    }
  }
  return (
    <article className="pilot-card tnum" aria-label={t("PilotRequestCard.requestIdTitle", { id: request.id, title: title })} aria-busy={busy}>
      <header>
        <div className="pilot-card-line flex items-baseline flex-wrap justify-between"><b>{status[state]}</b><span>№{request.id}</span></div>
        <h3>{title}</h3>
        <p>{[request.vehicle, request.class].filter(Boolean).join(" · ")}</p>
        {request.scope && <p>{request.scope}</p>}
        {request.note && <p>{request.note}</p>}
      </header>
      {!!request.declined?.length && <p>{t("PilotRequestCard.declinedBy")}{request.declined.map(id => partners.find(p => p.id === id)?.name ?? id).join(", ")}</p>}
      {state === "open" && request.needs.length > 0 && (
        <details>
          <summary tabIndex={0}>{t("PilotRequestCard.suppliesList")}{request.needs.length}</summary>
          {request.needs.map((need, index) => (
            <div key={index}>
              <div className="pilot-card-line flex items-baseline flex-wrap justify-between"><span>{need.name}</span><b>{formatSupplyQuantity(need)}</b></div>
              {need.fromStock ? <p>{t("PilotRequestCard.fromGarageStock")}{units(need, need.fromStock)}</p> : null}
              {need.quantity > (need.fromStock ?? 0) && <p>{t("PilotRequestCard.toBuy")}{units(need, need.quantity - (need.fromStock ?? 0))}</p>}
            </div>
          ))}
        </details>
      )}
      {state === "open" && <Offers request={request} disabled={locked} book={(option) => void act("book", option)} />}
      {offer && booking && state !== "cancelled" && (
        <section className="pilot-card-offer">
          <Partner offer={offer} />
          <p>{t("PilotRequestCard.kazanLocalTime")}{optionTitle(booking, offer)}</p>
          <div className="pilot-card-line flex items-baseline flex-wrap justify-between"><span>{t("PilotRequestCard.atBooking")}</span><b>{formatKopecks(booking.totalKopecks)}</b></div>
          <Breakdown request={request} offer={offer} option={booking} />
          {agreement && cost && !proposal && (
            <div className="pilot-card-terms">
              <div className="pilot-card-line flex items-baseline flex-wrap justify-between"><strong>{t("PilotRequestCard.agreed")}</strong><strong>{formatKopecks(agreement.amountKopecks + cost.external)}</strong></div>
              <p>{agreement.details}</p>
            </div>
          )}
        </section>
      )}
      {state === "booked" && !revision && <p>{t("PilotRequestCard.thePartnerWillSendAWorkOrderAfter")}</p>}
      {proposal && !cost && state !== "cancelled" && <p role="alert">{t("PilotRequestCard.anItemizedPriceIsMissingRefreshTheRequest")}</p>}
      {proposal && cost && agreedService != null && state !== "cancelled" && (
        <section className="pilot-card-stack">
          <div className="pilot-card-terms">
            <div className="pilot-card-line flex items-baseline flex-wrap justify-between"><strong>{t("PilotRequestCard.agreed")}</strong><strong>{formatKopecks(agreedService + cost.external)}</strong></div>
            <p>{agreedDetails}</p>
          </div>
          <strong>{report ? t("PilotRequestCard.workOrderDate", { date: date(report.date) }) : t("PilotRequestCard.revisedTerms")}</strong>
          <div>{proposal.details}</div>
          {report && <p>{report.warrantyMonths > 0 ? t("PilotRequestCard.warrantyWarrantyMonthsMo", { warrantyMonths: report.warrantyMonths }) : t("PilotRequestCard.noWarrantySpecified")}</p>}
          <div className="pilot-card-line flex items-baseline flex-wrap justify-between"><span>{report ? t("PilotRequestCard.fromThePartnerSWorkOrder") : t("PilotRequestCard.partnerServices")}</span><b>{formatKopecks(proposal.amountKopecks)}</b></div>
          {cost.external > 0 && <div className="pilot-card-line flex items-baseline flex-wrap justify-between"><span>{t("PilotRequestCard.partsAndDelivery")}</span><b>{formatKopecks(cost.external)}</b></div>}
          <div className="pilot-card-line flex items-baseline flex-wrap justify-between"><strong>{report ? t("PilotRequestCard.visitTotal") : t("PilotRequestCard.revisedTotal")}</strong><strong>{formatKopecks(proposal.amountKopecks + cost.external)}</strong></div>
          {changed && <div className="pilot-card-terms">
            <div className="pilot-card-line flex items-baseline flex-wrap justify-between"><span>{t("PilotRequestCard.difference")}</span><b>{difference > 0 ? "+" : ""}{formatKopecks(difference)}</b></div>
            {proposal.details !== agreedDetails && <p>{t("PilotRequestCard.theWorkDescriptionChanged")}</p>}
          </div>}
          {revision && state === "booked" && (
            <>
              <p>{t("PilotRequestCard.acceptTheRevisedTermsBeforeWorkBeginsOr")}</p>
              <button type="button" className="pilot-card-primary" disabled={locked} onClick={() => void act("agree", { revision })}>{t("PilotRequestCard.acceptChanges")}</button>
            </>
          )}
          {report && state === "reported" && (
            <>
              <PilotConfirmation key={JSON.stringify([report, agreement])} request={request} disabled={locked} cost={cost}
                changed={changed} odometerKm={odometerKm} report={report} submit={(input) => void act("confirm", input)} />
              <button type="button" disabled={locked} onClick={() => void act("reject", { report, supplies: [] })}>{t("PilotRequestCard.sendBackForCorrection")}</button>
            </>
          )}
          {state === "confirmed" && request.payments?.map(payment => (
            <div key={payment.expenseId} className="pilot-card-line flex items-baseline flex-wrap justify-between">
              <span>{t("PilotRequestCard.payment")}{payment.expenseId}</span><b>{formatKopecks(payment.amountKopecks)}</b>
            </div>
          ))}
        </section>
      )}
      {state === "confirmed" && request.kind === "detailing" && request.logId && (
        <Passport logId={request.logId} disabled={locked} onNotify={onNotify} />
      )}
      {(state === "open" || state === "booked") && (
        cancelling ? (
          <div className="pilot-card-line flex items-baseline flex-wrap justify-between">
            <button type="button" disabled={locked} onClick={() => setCancelling(false)}>{t("PilotRequestCard.keep")}</button>
            <button type="button" disabled={locked} className="pilot-card-danger" onClick={() => void act("cancel")}>{t("PilotRequestCard.yesCancel")}</button>
          </div>
        ) : (
          <button type="button" disabled={locked} onClick={() => setCancelling(true)}>
            {state === "open" ? t("PilotRequestCard.cancelRequest") : t("PilotRequestCard.cancelBooking")}
          </button>
        )
      )}
      {error && <p role="alert">{error}</p>}
    </article>
  );
}
