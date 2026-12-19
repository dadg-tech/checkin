import type { IssuedInvite } from "@shared/types";
import { useId } from "react";
import { skipToken, useMutation, useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query";
import { api, ApiError, getErrorMessage } from "../lib/api.ts";
import { generateIdempotencyKey } from "../lib/draft.ts";
import { CopyInviteButton } from "./CopyInviteButton.tsx";
import { TelegramLink } from "./TelegramLink.tsx";

type InviteAttempt = { retryKey?: string; invite?: IssuedInvite };
export const inviteKey = (userId: number) => ["account", userId, "invites"] as const;

export function forgetIssuedInvite(client: QueryClient, userId: number, inviteId: number) {
  client.setQueryData<InviteAttempt>([...inviteKey(userId), "attempt"], (current) =>
    current?.invite?.id === inviteId ? {} : undefined);
}

export function InviteSection({ userId, isOnline, onCreated }: {
  userId: number;
  isOnline: boolean;
  onCreated?: () => void;
}) {
  const id = useId();
  const key = inviteKey(userId);
  const client = useQueryClient();
  const status = useQuery({
    queryKey: key,
    queryFn: ({ signal }) => api.getInviteStatus(signal),
    enabled: isOnline,
    networkMode: "always",
    retry: false,
  });
  // The sheet unmounts on close. Keep the attempt with the account until logout.
  const attemptKey = [...key, "attempt"] as const;
  const { data: attempt } = useQuery<InviteAttempt>({
    queryKey: attemptKey,
    queryFn: skipToken,
    gcTime: Infinity,
  });
  const retryKey = attempt?.retryKey;
  const invite = attempt?.invite;

  const create = useMutation({
    mutationFn: api.createInvite,
    networkMode: "always",
    onMutate: (requestKey) => {
      client.setQueryData(attemptKey, { retryKey: requestKey });
    },
    onSuccess: async (issued) => {
      const { remaining, quota } = issued;
      await client.cancelQueries({ queryKey: key });
      client.setQueryData(key, { remaining, quota });
      client.setQueryData(attemptKey, { invite: issued });
      onCreated?.();
    },
    onError: async (error: Error) => {
      if (error instanceof ApiError && error.status < 500) client.setQueryData(attemptKey, {});
      if (error instanceof ApiError && error.code === "invite_quota") {
        await client.invalidateQueries({ queryKey: key });
      }
    },
  });
  const quota = status.data;
  const quotaError = create.error instanceof ApiError && create.error.code === "invite_quota";
  const exhausted = quotaError && !quota?.remaining;
  return (
    <section className="form-group invite-card" aria-labelledby={onCreated ? undefined : id}>
      {!onCreated && <h3 id={id} className="form-group-label">Пригласить друга</h3>}
      {!onCreated && quota?.quota === 2 && (
        <p className="sheet-section-note">По одноразовой ссылке друг получит свой гараж на одну машину. За всё время можно создать две ссылки.</p>
      )}
      {quota && (
        <p className="sheet-section-note" role="status">
          {quota.remaining === null ? "Приглашения без ограничений" : `Осталось приглашений: ${quota.remaining} из ${quota.quota}`}
        </p>
      )}
      {status.isLoading && <p className="sheet-section-note" role="status">Загружаем приглашения…</p>}
      {status.isError && isOnline ? (
        <div className="sheet-error-box" role="alert">
          <span>{getErrorMessage(status.error)}</span>
          <button type="button" className="sheet-retry-btn" disabled={!isOnline || status.isFetching}
            onClick={() => void status.refetch()}>Повторить загрузку</button>
        </div>
      ) : null}
      {create.isError && (!quotaError || exhausted) ? <p className="sheet-error-box" role="alert">{getErrorMessage(create.error)}</p> : null}
      <button type="button" className="sheet-primary-btn"
        disabled={!isOnline || create.isPending || exhausted || (!retryKey && (!quota || quota.remaining === 0))}
        onClick={() => create.mutate(retryKey ?? generateIdempotencyKey())}
      >
        {create.isPending ? "Создаём…" : retryKey ? "Повторить создание" : "Создать приглашение"}
      </button>
      {invite ? (
        <div className="invite-link" role="status">
          {invite.id && <strong>Приглашение №{invite.id}</strong>}
          <p className="sheet-section-note">Ссылка действует 7 дней.</p>
          <p className="sheet-section-note">{invite.url}</p>
          <div className="invite-link-actions">
            <CopyInviteButton key={invite.id} url={invite.url} label="Скопировать ссылку" className="pwa-install-row invite-copy-btn" />
            <TelegramLink href={invite.shareUrl} className="pwa-install-row">Поделиться в Telegram</TelegramLink>
          </div>
        </div>
      ) : null}
    </section>
  );
}
