import { useAppInfo } from "../lib/app-info.ts";
import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { SessionAccess, SessionResponse } from "@shared/types";
import { api, ApiError, getErrorMessage } from "../lib/api.ts";
import { useGarageAccess } from "../lib/garage-access.tsx";
import { queryKeys } from "../lib/queries.ts";
import { ChevronRightIcon, Icon } from "./Icons.tsx";
import { driveInPrice, SubscribeLink, SupportLink, TelegramLink } from "./TelegramLink.tsx";
import { ClubServices } from "./ClubServices.tsx";
import { TripBudget } from "./TripBudget.tsx";
import "./DriveInClub.css";

interface ClubProps {
  userId: number;
  access?: SessionAccess;
  isOnline: boolean;
}

export default function DriveInClub({ userId, access, isOnline }: ClubProps) {
  const { canSubscribe, onRefresh, refreshing, refreshMessage } = useGarageAccess();
  const member = access?.status === "club_member";

  const communityUrl = useAppInfo()?.communityUrl;
  return (
    <div className="profile-content club-content">
      <section className="club-intro" aria-label="О клубе">
        <h2>{member ? "Полный доступ" : "DADG Garage"}</h2>
        {member ? (
          <p>Пробуйте новые функции первыми и выбирайте, что появится в гараже дальше.</p>
        ) : (
          <>
            <p>В закрытом канале публикуем обновления и приглашаем тестировать новые функции.</p>
            {canSubscribe && <p>Подписка даёт доступ к голосованиям и гаражу на пять машин. За всё время можно пригласить двух друзей.</p>}
          </>
        )}
      </section>
      {member && <ClubFeatures userId={userId} isOnline={isOnline} />}

      {!member && (
        <section aria-label="Участие в клубе">
          <h2 className="form-group-label">Проверка доступа</h2>
          <p className="sheet-section-note">
            Если подписка уже есть, вступите в DADG Garage по полученной ссылке и проверьте доступ с того же аккаунта Telegram.
          </p>
          <div className="form-group profile-actions">
            {canSubscribe ? (
              <SubscribeLink className="form-cell disclosure-btn">
                <Icon name="people" />{access?.status === "read_only" ? "Продлить подписку" : "Оформить подписку"}<ChevronRightIcon />
              </SubscribeLink>
            ) : <SupportLink source="profile" />}
            <button type="button" className="disclosure-btn" onClick={onRefresh} disabled={refreshing || !isOnline}>
              <Icon name="repeat" />{refreshing ? "Проверяем…" : "Проверить доступ"}
            </button>
          </div>
          {canSubscribe && <p className="sheet-section-note">{driveInPrice} Итоговую сумму вы увидите до оплаты.</p>}
          {(!isOnline || refreshMessage) && <p className="sheet-section-note" role="status">{isOnline ? refreshMessage : "Для проверки нужен интернет."}</p>}
        </section>
      )}
      {communityUrl && <TelegramLink className="club-channel" href={communityUrl}>Открытый канал DriveIn <Icon name="forward" size={16} /></TelegramLink>}
    </div>
  );
}

function ClubFeatures({ userId, isOnline }: Pick<ClubProps, "userId" | "isOnline">) {
  const [expanded, setExpanded] = useState(false);
  const client = useQueryClient();
  const key = ["account", userId, "clubPoll"] as const;
  const refreshIfDenied = (error: unknown) => {
    if (error instanceof ApiError && error.status === 403) {
      void client.invalidateQueries({ queryKey: queryKeys.session });
    }
  };
  const poll = useQuery({
    queryKey: key,
    queryFn: async ({ signal }) => {
      try {
        return await api.clubPoll(signal);
      } catch (error) {
        if (!signal.aborted) refreshIfDenied(error);
        throw error;
      }
    },
    enabled: isOnline,
    retry: false,
  });
  const vote = useMutation({
    mutationFn: (optionId: string) => api.voteForFeature({ optionId }),
    networkMode: "always",
    onSuccess: async result => {
      await client.cancelQueries({ queryKey: key });
      if (client.getQueryData<SessionResponse>(queryKeys.session)?.user?.id === userId) {
        client.setQueryData(key, result);
      }
    },
    onError: refreshIfDenied,
  });
  const error = poll.error ?? vote.error;
  const denied = error instanceof ApiError && error.status === 403;
  if (denied) return <p role="alert">{getErrorMessage(error)}</p>;

  return (
    <>
      <section>
        <h2 className="form-group-label">Ранний доступ</h2>
        <div className="form-group profile-actions">
          <button type="button" className="disclosure-btn" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
            <Icon name="fuel" />Бюджет поездки<ChevronRightIcon />
          </button>
          <div hidden={!expanded}><TripBudget /></div>
        </div>
        <p className="sheet-section-note">Посчитайте затраты на топливо и разделите сумму на всех. В журнале ничего не сохранится.</p>
      </section>
      <ClubServices key={userId} userId={userId} isOnline={isOnline} />
      <section aria-labelledby="club-question">
        <h2 className="form-group-label" id="club-question">Что добавить в «Чек-ин» дальше?</h2>
        {poll.data && (
          <div className="form-group" aria-busy={vote.isPending}>
            {poll.data.options.map(option => (
              <button type="button" className="form-cell club-option" key={option.id}
                aria-pressed={option.id === poll.data.selectedId}
                disabled={!isOnline || vote.isPending}
                onClick={() => { if (option.id !== poll.data.selectedId) vote.mutate(option.id); }}>
                <span className="club-mark">{option.id === poll.data.selectedId && <Icon name="check" size={16} />}</span>
                {option.title}
                <span className="tnum"><span className="sr-only">Голосов </span>{option.votes}</span>
              </button>
            ))}
          </div>
        )}
        <p className="sheet-section-note" role="status">
          {!isOnline ? "Для голосования нужен интернет." : vote.isPending ? "Сохраняем голос…"
            : poll.isLoading ? "Загружаем варианты…" : poll.data?.selectedId ? "Ваш голос учтён. Выбор можно изменить."
            : "Нажмите на вариант, чтобы проголосовать. У каждого один голос."}
        </p>
        {Boolean(error) && isOnline && (
          <div className="sheet-error-box" role="alert">
            {getErrorMessage(error)}
            <button type="button" className="disclosure-btn" disabled={poll.isFetching}
              onClick={() => { vote.reset(); void poll.refetch(); }}>Обновить результаты</button>
          </div>
        )}
      </section>
    </>
  );
}
