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
  open: "Сбор предложений",
  booked: "Запись оформлена",
  reported: "Проверьте заказ-наряд",
  confirmed: "Визит подтверждён",
  cancelled: "Заявка отменена",
};

function date(value: string) {
  return formatDateRu(value.slice(0, 10), Number(todayIso().slice(0, 4)));
}

function slot(value: string) {
  return `${date(value)}, ${value.slice(11, 16)}`;
}

function price(amount?: number) {
  return amount == null ? "Не указана" : formatKopecks(amount);
}

function units(need: PilotNeed, quantity: number) {
  return formatSupplyQuantity({ unit: need.unit, quantity });
}

function optionTitle(option: PilotOption, offer: PilotOffer) {
  if (option.mode === "pass") return "По абонементу";
  if (offer.visits === 4) return "4 мойки на месяц";
  if (offer.partner.kind === "care") return "Один визит";
  if (option.mode === "turnkey") return "Под ключ";
  if (option.mode === "original") return "Только оригиналы";
  return option.purchases?.length ? "Работа и корзина" : "Со своими деталями";
}

function Partner({ offer }: { offer: PilotOffer }) {
  return (
    <div>
      <div className="pilot-card-line"><strong>{offer.partner.name}</strong><time>{slot(offer.slot)}</time></div>
      <p>{offer.partner.address}</p>
      {offer.details && <p>{offer.details}</p>}
      {offer.discount ? <b className="pilot-card-hot">Горящее окно · скидка {offer.discount}% уже учтена</b> : null}
    </div>
  );
}

function Breakdown({ request, option, offer }: { request: PilotRequest; option: PilotOption; offer: PilotOffer }) {
  if (option.mode === "turnkey") {
    if (offer.partner.kind === "care") {
      return <p>{offer.visits === 4 ? "Первый визит входит в абонемент." : "Всё необходимое предоставляет партнёр."}</p>;
    }
    const labor = offer.turnkeyLaborKopecks;
    return (
      <div className="pilot-card-stack">
        <div className="pilot-card-line"><span>Работа</span><b>{labor == null ? "В составе цены" : formatKopecks(labor)}</b></div>
        <div className="pilot-card-line"><span>Материалы СТО</span><b>{labor == null ? "В составе цены" : formatKopecks(option.totalKopecks - labor)}</b></div>
        <p>СТО проверит совместимость и предоставит все материалы. Доставка из магазина и ваши запасы не нужны.</p>
        {request.needs.map((need, index) => (
          <div className="pilot-card-line" key={index}><span>{need.name}</span><b>{formatSupplyQuantity(need)}</b></div>
        ))}
      </div>
    );
  }
  if (option.mode === "pass") return <p>Визит спишется с абонемента №{request.passId}.</p>;
  return (
    <div className="pilot-card-stack">
      <div className="pilot-card-line"><span>Работа</span><b>{price(offer.laborKopecks)}</b></div>
      <p>Материалы СТО не включены.</p>
      {request.needs.map((need, index) => need.fromStock ? (
        <p key={index}>С собой · {need.name}, {units(need, need.fromStock)}</p>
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
                  <div className="pilot-card-line">
                    <span>{need.name}, {units(need, need.quantity - (need.fromStock ?? 0))}</span>
                    <b>{formatKopecks(part.priceKopecks)}</b>
                  </div>
                  <p>{part.original ? "Оригинал" : "Аналог"} · {part.sku}</p>
                </div>
              );
            })}
            <div className="pilot-card-line">
              <span>Доставка к {slot(shop.slot)}</span><b>{price(shop.deliveryKopecks)}</b>
            </div>
          </div>
        );
      })}
      {option.purchases?.length ? (
        <div>
          <p>Магазины проверили совместимость. Доставка учтена один раз для каждого магазина.</p>
          <p>Адрес доставки для магазина · {offer.partner.name}, {offer.partner.address}</p>
        </div>
      ) : <p>Докупать детали и заказывать доставку не нужно.</p>}
      {request.needs.some(need => need.fromStock) && <p>Применимость своих деталей уточните у СТО.</p>}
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
      {!services.length && <p>Свободных окон пока нет. Обновите заявку позже или отмените её, чтобы выбрать других партнёров.</p>}
      {request.stockUnavailable && <p role="alert">Запаса из заявки уже не хватает. Выберите ТО под ключ или оформите новую заявку с актуальными остатками.</p>}
      {services.length > 0 && <p>Время по Казани. Запись в пилоте появится после выбора варианта. Внешнее расписание СТО не синхронизируется.</p>}
      {services.map((offer) => {
        const options = complete.filter((option) => option.offerId === offer.id);
        const waitingForParts = !request.stockUnavailable && !!offer.laborKopecks && !options.some(o => o.mode === "basket" || o.mode === "original");
        return (
          <section key={offer.id} className="pilot-card-offer">
            <Partner offer={offer} />
            {offer.unavailable ? (
              <p>{offer.unavailable === "busy" ? "Окно уже занято." : "Срок предложения истёк."} Выберите другое время.</p>
            ) : waitingForParts ? (
              <p>Работа · {price(offer.laborKopecks)}. Итого пока неизвестно. Для корзины нужны цены и доставка всех деталей к визиту.</p>
            ) : !options.length && <p>Запись недоступна. Проверьте сроки и полноту предложения.</p>}
            {options.map((option) => (
              <details key={JSON.stringify(option)} className="pilot-card-option">
                <summary tabIndex={0}>
                  <span>{optionTitle(option, offer)}</span>
                  <b>{formatKopecks(option.totalKopecks)}</b>
                  {complete.length > 1 && option.totalKopecks === minimum && offer.partner.kind === "service" &&
                    <small>Минимум среди полных вариантов</small>}
                </summary>
                <Breakdown request={request} option={option} offer={offer} />
                <div className="pilot-card-line"><strong>Итого</strong><strong>{formatKopecks(option.totalKopecks)}</strong></div>
                <p>Оплата напрямую у партнёров.</p>
                <button type="button" disabled={disabled} className="pilot-card-primary" onClick={() => book(option)}>
                  Записаться · {slot(offer.slot)}
                </button>
              </details>
            ))}
          </section>
        );
      })}
      {shops.length > 0 && (
        <details>
          <summary tabIndex={0}>Предложения магазинов · {shops.length}</summary>
          {shops.map((shop) => (
            <div className="pilot-card-shop" key={shop.id}>
              <strong>{shop.partner.name}</strong>
              <p>Доставка к {slot(shop.slot)} по Казани · {price(shop.deliveryKopecks)}</p>
              {shop.unavailable && <p>Срок предложения истёк.</p>}
              {shop.parts?.map((part, index) => (
                <div key={index}>
                  <div className="pilot-card-line">
                    <span>{request.needs[part.index]?.name}</span><b>{price(part.priceKopecks)}</b>
                  </div>
                  <p>{part.original ? "Оригинал" : "Аналог"} · {part.sku}</p>
                  <p>{part.compatible ? "Магазин проверил совместимость" : "Совместимость не подтверждена"}</p>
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
      onNotify("Максимальный размер фото 10 МБ");
      return;
    }
    try {
      await upload.mutateAsync({ target, file: new File([file], `${phase} · ${file.name}`, { type: file.type }) });
      onNotify("Фото сохранено в истории обслуживания");
    } catch (error) {
      onNotify(getErrorMessage(error));
    }
  }
  return (
    <details onToggle={(event) => setOpen(event.currentTarget.open)}>
      <summary tabIndex={0}>Паспорт детейлинга · фото до и после</summary>
      {query.isError && <p role="alert">{getErrorMessage(query.error)}</p>}
      {query.isLoading && <p>Загружаем фотографии…</p>}
      <div className="pilot-card-photos">
        {["До", "После"].map((phase) => (
          <div key={phase} className="pilot-card-stack">
            <label>
              {phase} · добавить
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
  const agreedDetails = agreement?.details || offer?.details || request.scope || request.title;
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
    <article className="pilot-card tnum" aria-label={`Заявка №${request.id} · ${request.title}`} aria-busy={busy}>
      <header>
        <div className="pilot-card-line"><b>{status[state]}</b><span>№{request.id}</span></div>
        <h3>{request.title}</h3>
        <p>{[request.vehicle, request.class].filter(Boolean).join(" · ")}</p>
        {request.scope && <p>{request.scope}</p>}
        {request.note && <p>{request.note}</p>}
      </header>
      {!!request.declined?.length && <p>Отказ от заявки · {request.declined.map(id => partners.find(p => p.id === id)?.name ?? id).join(", ")}</p>}
      {state === "open" && request.needs.length > 0 && (
        <details>
          <summary tabIndex={0}>Список расходников · {request.needs.length}</summary>
          {request.needs.map((need, index) => (
            <div key={index}>
              <div className="pilot-card-line"><span>{need.name}</span><b>{formatSupplyQuantity(need)}</b></div>
              {need.fromStock ? <p>Из гаража · {units(need, need.fromStock)}</p> : null}
              {need.quantity > (need.fromStock ?? 0) && <p>Нужно купить · {units(need, need.quantity - (need.fromStock ?? 0))}</p>}
            </div>
          ))}
        </details>
      )}
      {state === "open" && <Offers request={request} disabled={locked} book={(option) => void act("book", option)} />}
      {offer && booking && state !== "cancelled" && (
        <section className="pilot-card-offer">
          <Partner offer={offer} />
          <p>Время по Казани · {optionTitle(booking, offer)}</p>
          <div className="pilot-card-line"><span>При записи</span><b>{formatKopecks(booking.totalKopecks)}</b></div>
          <Breakdown request={request} offer={offer} option={booking} />
          {agreement && cost && !proposal && (
            <div className="pilot-card-terms">
              <div className="pilot-card-line"><strong>Согласовано</strong><strong>{formatKopecks(agreement.amountKopecks + cost.external)}</strong></div>
              <p>{agreement.details}</p>
            </div>
          )}
        </section>
      )}
      {state === "booked" && !revision && <p>После визита партнёр пришлёт заказ-наряд. Расходы попадут в гараж после вашего подтверждения.</p>}
      {proposal && !cost && state !== "cancelled" && <p role="alert">Нет полной разбивки цены. Обновите заявку перед подтверждением.</p>}
      {proposal && cost && agreedService != null && state !== "cancelled" && (
        <section className="pilot-card-stack">
          <div className="pilot-card-terms">
            <div className="pilot-card-line"><strong>Согласовано</strong><strong>{formatKopecks(agreedService + cost.external)}</strong></div>
            <p>{agreedDetails}</p>
          </div>
          <strong>{report ? `Заказ-наряд · ${date(report.date)}` : "Новые условия"}</strong>
          <div>{proposal.details}</div>
          {report && <p>{report.warrantyMonths > 0 ? `Гарантия · ${report.warrantyMonths} мес.` : "Гарантия не указана"}</p>}
          <div className="pilot-card-line"><span>{report ? "По наряду партнёра" : "Услуги партнёра"}</span><b>{formatKopecks(proposal.amountKopecks)}</b></div>
          {cost.external > 0 && <div className="pilot-card-line"><span>Детали с доставкой</span><b>{formatKopecks(cost.external)}</b></div>}
          <div className="pilot-card-line"><strong>{report ? "Итого за визит" : "Новый итог"}</strong><strong>{formatKopecks(proposal.amountKopecks + cost.external)}</strong></div>
          {changed && <div className="pilot-card-terms">
            <div className="pilot-card-line"><span>Разница</span><b>{difference > 0 ? "+" : ""}{formatKopecks(difference)}</b></div>
            {proposal.details !== agreedDetails && <p>Описание работ изменилось.</p>}
          </div>}
          {revision && state === "booked" && (
            <>
              <p>Согласуйте новые условия до начала работ или отмените запись.</p>
              <button type="button" className="pilot-card-primary" disabled={locked} onClick={() => void act("agree", { revision })}>Согласовать изменения</button>
            </>
          )}
          {report && state === "reported" && (
            <>
              <PilotConfirmation key={JSON.stringify([report, agreement])} request={request} disabled={locked} cost={cost}
                changed={changed} odometerKm={odometerKm} report={report} submit={(input) => void act("confirm", input)} />
              <button type="button" disabled={locked} onClick={() => void act("reject", { report, supplies: [] })}>Вернуть на исправление</button>
            </>
          )}
          {state === "confirmed" && request.payments?.map(payment => (
            <div key={payment.expenseId} className="pilot-card-line">
              <span>Платёж №{payment.expenseId}</span><b>{formatKopecks(payment.amountKopecks)}</b>
            </div>
          ))}
        </section>
      )}
      {state === "confirmed" && request.kind === "detailing" && request.logId && (
        <Passport logId={request.logId} disabled={locked} onNotify={onNotify} />
      )}
      {(state === "open" || state === "booked") && (
        cancelling ? (
          <div className="pilot-card-line">
            <button type="button" disabled={locked} onClick={() => setCancelling(false)}>Оставить</button>
            <button type="button" disabled={locked} className="pilot-card-danger" onClick={() => void act("cancel")}>Да, отменить</button>
          </div>
        ) : (
          <button type="button" disabled={locked} onClick={() => setCancelling(true)}>
            {state === "open" ? "Отменить заявку" : "Отменить запись"}
          </button>
        )
      )}
      {error && <p role="alert">{error}</p>}
    </article>
  );
}
