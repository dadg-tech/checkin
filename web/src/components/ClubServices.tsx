import { locale, t } from "../lib/i18n.ts";
import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { ClubService, ServiceHighlight, ServiceReviewInput, SessionResponse } from "@shared/types";
import { api, ApiError, getErrorMessage } from "../lib/api.ts";
import { clubMap, mapHeight, mapWidth } from "../lib/club-map.ts";
import { queryKeys } from "../lib/queries.ts";
import { ChevronRightIcon, Icon } from "./Icons.tsx";
import "./ClubServices.css";

const tags = {
  solved: t("ClubServices.issueResolved"), unresolved: t("ClubServices.issueRemains"),
  on_time: t("ClubServices.onTime"), late: t("ClubServices.pickupDelayed"),
  as_quoted: t("ClubServices.matchedTheEstimate"), over_budget: t("ClubServices.aboveTheEstimate"),
} satisfies Record<ServiceHighlight, string>;
const tagKeys = Object.keys(tags) as ServiceHighlight[];

function rating(item: ClubService) {
  return item.reviews ? `★ ${(item.starsTotal / item.reviews).toLocaleString(locale, { minimumFractionDigits: 1, maximumFractionDigits: 1 })} · ${item.reviews}` : t("ClubServices.noReviews");
}

function ServiceMap({ items, selected, select }: {
  items: ClubService[]; selected: ClubService; select: (id: string) => void;
}) {
  const [detail, setDetail] = useState(false);
  const [streets, setStreets] = useState(false);
  const [failed, setFailed] = useState(false);
  const { pins, tiles } = clubMap(items.map(item => item.location), detail ? selected.location : undefined);

  return <>
    <div className="sto-map" role="group" aria-label={t("ClubServices.repairShopLocations")}>
      {streets && tiles.map(tile => (
        <img key={tile.url} src={tile.url} alt="" draggable={false} referrerPolicy="origin" onError={() => setFailed(true)}
          style={{ left: `${100*tile.left/mapWidth}%`, top: `${100*tile.top/mapHeight}%` }} />
      ))}
      {items.map((item, index) => {
        const pin = pins[index]!;
        if (pin.left < 0 || pin.left > mapWidth || pin.top < 0 || pin.top > mapHeight) return null;
        return (
          <button type="button" className="sto-pin" key={item.id} aria-label={t("ClubServices.onMapName", { name: item.name })}
            aria-pressed={selected.id === item.id} onClick={() => select(item.id)}
            style={{ left: `${100*pin.left/mapWidth}%`, top: `${100*pin.top/mapHeight}%` }}>
            <span>{index + 1}</span>
          </button>
        );
      })}
      {streets
        ? <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener noreferrer">© OpenStreetMap contributors</a>
        : <small>{t("ClubServices.northSchematic")}</small>}
    </div>
    <div className="sto-controls">
      <button type="button" onClick={() => setDetail(!detail)}>{detail ? t("ClubServices.showAllLocations") : t("ClubServices.zoomIn")}</button>
      <button type="button" onClick={() => { setStreets(!streets); setFailed(false); }}>
        {streets ? t("ClubServices.hideStreets") : t("ClubServices.showStreets")}
      </button>
    </div>
    {!streets && <small>{t("ClubServices.showStreetsLoadsTheOpenStreetMapMapItDoes")}</small>}
    {failed && <small role="status">{t("ClubServices.theMapOnlyPartiallyLoadedUseTheList")}</small>}
  </>;
}

function ReviewForm({ item, submit }: { item: ClubService; submit: (review: ServiceReviewInput | null) => void }) {
  const [open, setOpen] = useState(false);
  const [review, setReview] = useState<ServiceReviewInput>(item.mine ?? { stars: 0, highlight: "" });
  if (!open) return <button className="sto-edit" type="button" onClick={() => setOpen(true)}>
    {item.mine ? t("ClubServices.yourRatingIsStarsOutOf5Edit", { stars: item.mine.stars }) : t("ClubServices.leaveAReview")}
  </button>;

  return <>
    <legend>{t("ClubServices.howWasYourVisit")}</legend>
    <div className="sto-scores">
      {[1,2,3,4,5].map(stars => (
        <button type="button" key={stars} aria-pressed={review.stars === stars} aria-label={t("ClubServices.starsOutOf5", { stars: stars })}
          onClick={() => setReview({ ...review, stars })}>{stars}</button>
      ))}
    </div>
    <select aria-label={t("ClubServices.whatStoodOut")} value={review.highlight}
      onChange={event => setReview({ ...review, highlight: event.target.value as ServiceReviewInput["highlight"] })}>
      <option value="">{t("ClubServices.ratingOnly")}</option>
      {tagKeys.map(tag => <option key={tag} value={tag}>{tags[tag]}</option>)}
    </select>
    <small>{t("ClubServices.membersSeeTheOverallRatingAndResponseCounts")}</small>
    <div className="sto-controls">
      <button type="button" disabled={!review.stars}
        onClick={() => { submit(review); setOpen(false); }}>{t("ClubServices.save")}</button>
      <button type="button" onClick={() => { setReview(item.mine ?? { stars: 0, highlight: "" }); setOpen(false); }}>{t("ClubServices.cancel")}</button>
    </div>
    {item.mine && <button className="sto-delete" type="button" onClick={() => { submit(null); setOpen(false); }}>{t("ClubServices.deleteReview")}</button>}
  </>;
}

export function ClubServices({ userId, isOnline }: { userId: number; isOnline: boolean }) {
  const [open, setOpen] = useState(false);
  const [selectedId, select] = useState("");
  const [filter, setFilter] = useState("");
  const client = useQueryClient();
  const key = ["account", userId, "clubServices"] as const;
  const refreshAccess = (error: unknown) => {
    if (error instanceof ApiError && error.status === 403) void client.invalidateQueries({ queryKey: queryKeys.session });
  };
  const directory = useQuery({
    queryKey: key,
    queryFn: async ({ signal }) => {
      try { return await api.clubServices(signal); }
      catch (error) { refreshAccess(error); throw error; }
    },
    enabled: isOnline && open,
    retry: false,
  });
  const save = useMutation({
    mutationFn: ({ id, review }: { id: string; review: ServiceReviewInput | null }) => api.reviewService(id, review),
    networkMode: "always",
    onSuccess: async result => {
      await client.cancelQueries({ queryKey: key });
      if (client.getQueryData<SessionResponse>(queryKeys.session)?.user?.id === userId) client.setQueryData(key, result);
    },
    onError: error => {
      refreshAccess(error);
      if (error instanceof ApiError && error.status === 404) void directory.refetch();
    },
  });
  const items = (directory.data?.items ?? []).filter(item =>
    `${item.name} ${item.address}`.toLowerCase().includes(filter.trim().toLowerCase()));
  const selected = items.find(item => item.id === selectedId) ?? items[0];

  return (
    <section>
      <div className="form-group profile-actions">
        <button type="button" className="disclosure-btn" aria-expanded={open} onClick={() => setOpen(!open)}>
          <Icon name="service" />{t("ClubServices.clubRepairShopMap")}<ChevronRightIcon />
        </button>
      </div>
      {open && <div className="sto-directory">
        {!isOnline ? <p role="status">{t("ClubServices.theMapRequiresAnInternetConnection")}</p>
          : directory.error ? <div role="alert">{getErrorMessage(directory.error)}
            <button type="button" onClick={() => void directory.refetch()}>{t("ClubServices.retry")}</button></div>
          : !directory.data ? <p role="status">{t("ClubServices.loadingRepairShops")}</p>
          : !directory.data.items.length ? <p>{t("ClubServices.thereAreNoVerifiedAddressesYetShopsAppear")}</p>
          : <>
            <input type="search" value={filter} placeholder={t("ClubServices.nameCityOrStreet")} aria-label={t("ClubServices.findARepairShop")}
              onChange={e => setFilter(e.target.value)} />
            {selected ? <>
              <ServiceMap items={items} selected={selected} select={select} />
              <div className="sto-list" role="group" aria-label={t("ClubServices.repairShopList")}>
                {items.map((item, index) => (
                  <button type="button" key={item.id} aria-pressed={selected.id === item.id} onClick={() => select(item.id)}>
                    <strong>{index + 1}. {item.name}</strong>
                    <span aria-label={t("ClubServices.ratingAndReviewCount")}>{rating(item)}</span>
                    <small>{item.address}</small>
                  </button>
                ))}
              </div>
              <article className="sto-card form-group">
                <h3>{selected.name}</h3>
                <a target="_blank" rel="noopener noreferrer"
                  href={`https://yandex.ru/maps/?rtext=~${selected.location.latitude},${selected.location.longitude}&rtt=auto`}>
                  {t("ClubServices.directionsInYandexMaps")}
                </a>
                <p>{t("ClubServices.clubReviews")}{selected.reviews}</p>
                {tagKeys.map(tag => selected.highlights[tag] &&
                  <small key={tag}>{tags[tag]} · {selected.highlights[tag]}</small>)}
                <fieldset disabled={save.isPending}>
                  <ReviewForm key={`${selected.id}-${selected.mine?.stars}-${selected.mine?.highlight}`}
                    item={selected} submit={review => save.mutate({ id: selected.id, review })} />
                </fieldset>
                {save.variables?.id === selected.id && (save.error
                  ? <p role="alert">{getErrorMessage(save.error)}</p>
                  : <small role="status">{save.isPending ? t("ClubServices.saving") : save.variables.review ? t("ClubServices.reviewSaved") : t("ClubServices.reviewDeleted")}</small>)}
              </article>
              <small>{t("ClubServices.theClubVerifiesRepairShopAddressesMembersCan")}</small>
            </> : <p role="status">{t("ClubServices.noRepairShopsMatchYourSearch")}</p>}
          </>}
      </div>}
    </section>
  );
}
