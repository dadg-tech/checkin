import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { ClubService, ServiceHighlight, ServiceReviewInput, SessionResponse } from "@shared/types";
import { api, ApiError, getErrorMessage } from "../lib/api.ts";
import { clubMap, mapHeight, mapWidth } from "../lib/club-map.ts";
import { queryKeys } from "../lib/queries.ts";
import { ChevronRightIcon, Icon } from "./Icons.tsx";
import "./ClubServices.css";

const tags = {
  solved: "Проблему решили", unresolved: "Проблема осталась",
  on_time: "В срок", late: "Задержали выдачу",
  as_quoted: "Цена по смете", over_budget: "Дороже сметы",
} satisfies Record<ServiceHighlight, string>;
const tagKeys = Object.keys(tags) as ServiceHighlight[];

function rating(item: ClubService) {
  return item.reviews ? `★ ${(item.starsTotal / item.reviews).toFixed(1).replace(".", ",")} · ${item.reviews}` : "Без отзывов";
}

function ServiceMap({ items, selected, select }: {
  items: ClubService[]; selected: ClubService; select: (id: string) => void;
}) {
  const [detail, setDetail] = useState(false);
  const [streets, setStreets] = useState(false);
  const [failed, setFailed] = useState(false);
  const { pins, tiles } = clubMap(items.map(item => item.location), detail ? selected.location : undefined);

  return <>
    <div className="sto-map" role="group" aria-label="Расположение СТО">
      {streets && tiles.map(tile => (
        <img key={tile.url} src={tile.url} alt="" draggable={false} referrerPolicy="origin" onError={() => setFailed(true)}
          style={{ left: `${100*tile.left/mapWidth}%`, top: `${100*tile.top/mapHeight}%` }} />
      ))}
      {items.map((item, index) => {
        const pin = pins[index]!;
        if (pin.left < 0 || pin.left > mapWidth || pin.top < 0 || pin.top > mapHeight) return null;
        return (
          <button type="button" className="sto-pin" key={item.id} aria-label={`На карте · ${item.name}`}
            aria-pressed={selected.id === item.id} onClick={() => select(item.id)}
            style={{ left: `${100*pin.left/mapWidth}%`, top: `${100*pin.top/mapHeight}%` }}>
            <span>{index + 1}</span>
          </button>
        );
      })}
      {streets
        ? <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener noreferrer">© OpenStreetMap contributors</a>
        : <small>↑ Север · Схема</small>}
    </div>
    <div className="sto-controls">
      <button type="button" onClick={() => setDetail(!detail)}>{detail ? "Все точки" : "Приблизить"}</button>
      <button type="button" onClick={() => { setStreets(!streets); setFailed(false); }}>
        {streets ? "Скрыть улицы" : "Показать улицы"}
      </button>
    </div>
    {!streets && <small>«Показать улицы» загрузит карту с OpenStreetMap. Геолокация телефона не нужна.</small>}
    {failed && <small role="status">Карта загрузилась не полностью. Адреса и маршрут доступны в списке.</small>}
  </>;
}

function ReviewForm({ item, submit }: { item: ClubService; submit: (review: ServiceReviewInput | null) => void }) {
  const [open, setOpen] = useState(false);
  const [review, setReview] = useState<ServiceReviewInput>(item.mine ?? { stars: 0, highlight: "" });
  if (!open) return <button className="sto-edit" type="button" onClick={() => setOpen(true)}>
    {item.mine ? `Ваша оценка — ${item.mine.stars} из 5 · Изменить` : "Оставить отзыв"}
  </button>;

  return <>
    <legend>Как прошёл визит?</legend>
    <div className="sto-scores">
      {[1,2,3,4,5].map(stars => (
        <button type="button" key={stars} aria-pressed={review.stars === stars} aria-label={`${stars} из 5`}
          onClick={() => setReview({ ...review, stars })}>{stars}</button>
      ))}
    </div>
    <select aria-label="Что запомнилось" value={review.highlight}
      onChange={event => setReview({ ...review, highlight: event.target.value as ServiceReviewInput["highlight"] })}>
      <option value="">Только оценка</option>
      {tagKeys.map(tag => <option key={tag} value={tag}>{tags[tag]}</option>)}
    </select>
    <small>Участники увидят общий рейтинг и число отметок без вашего имени. Один отзыв на СТО.</small>
    <div className="sto-controls">
      <button type="button" disabled={!review.stars}
        onClick={() => { submit(review); setOpen(false); }}>Сохранить</button>
      <button type="button" onClick={() => { setReview(item.mine ?? { stars: 0, highlight: "" }); setOpen(false); }}>Отмена</button>
    </div>
    {item.mine && <button className="sto-delete" type="button" onClick={() => { submit(null); setOpen(false); }}>Удалить отзыв</button>}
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
          <Icon name="service" />Карта СТО клуба<ChevronRightIcon />
        </button>
      </div>
      {open && <div className="sto-directory">
        {!isOnline ? <p role="status">Для просмотра карты нужен интернет.</p>
          : directory.error ? <div role="alert">{getErrorMessage(directory.error)}
            <button type="button" onClick={() => void directory.refetch()}>Повторить</button></div>
          : !directory.data ? <p role="status">Загружаем сервисы…</p>
          : !directory.data.items.length ? <p>Проверенных адресов пока нет. СТО появятся после проверки клубом.</p>
          : <>
            <input type="search" value={filter} placeholder="Название, город или улица" aria-label="Найти СТО"
              onChange={e => setFilter(e.target.value)} />
            {selected ? <>
              <ServiceMap items={items} selected={selected} select={select} />
              <div className="sto-list" role="group" aria-label="Список СТО">
                {items.map((item, index) => (
                  <button type="button" key={item.id} aria-pressed={selected.id === item.id} onClick={() => select(item.id)}>
                    <strong>{index + 1}. {item.name}</strong>
                    <span aria-label="Рейтинг и число отзывов">{rating(item)}</span>
                    <small>{item.address}</small>
                  </button>
                ))}
              </div>
              <article className="sto-card form-group">
                <h3>{selected.name}</h3>
                <a target="_blank" rel="noopener noreferrer"
                  href={`https://yandex.ru/maps/?rtext=~${selected.location.latitude},${selected.location.longitude}&rtt=auto`}>
                  Маршрут в Яндекс Картах ↗
                </a>
                <p>Отзывов клуба · {selected.reviews}</p>
                {tagKeys.map(tag => selected.highlights[tag] &&
                  <small key={tag}>{tags[tag]} · {selected.highlights[tag]}</small>)}
                <fieldset disabled={save.isPending}>
                  <ReviewForm key={`${selected.id}-${selected.mine?.stars}-${selected.mine?.highlight}`}
                    item={selected} submit={review => save.mutate({ id: selected.id, review })} />
                </fieldset>
                {save.variables?.id === selected.id && (save.error
                  ? <p role="alert">{getErrorMessage(save.error)}</p>
                  : <small role="status">{save.isPending ? "Сохраняем…" : save.variables.review ? "Отзыв сохранён" : "Отзыв удалён"}</small>)}
              </article>
              <small>Клуб проверяет адреса СТО. Оценки оставляют участники, подтверждение визита не требуется.</small>
            </> : <p role="status">По этому запросу СТО не найдены.</p>}
          </>}
      </div>}
    </section>
  );
}
