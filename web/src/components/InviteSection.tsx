import { t } from '../lib/i18n.ts';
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
      {!onCreated && <h3 id={id} className="form-group-label">{t("InviteSection.inviteAFriend")}</h3>}
      {!onCreated && quota?.quota === 2 && (
        <p className="sheet-section-note">{t("InviteSection.aSingleUseLinkGivesYourFriendTheir")}</p>
      )}
      {quota && (
        <p className="sheet-section-note" role="status">
          {quota.remaining === null ? t("InviteSection.unlimitedInvitations") : t("InviteSection.invitationsRemainingRemainingOfQuota", { remaining: quota.remaining, quota: quota.quota })}
        </p>
      )}
      {status.isLoading && <p className="sheet-section-note" role="status">{t("InviteSection.loadingInvitations")}</p>}
      {status.isError && isOnline ? (
        <div className="sheet-error-box" role="alert">
          <span>{getErrorMessage(status.error)}</span>
          <button type="button" className="sheet-retry-btn min-h-tap shrink-0" disabled={!isOnline || status.isFetching}
            onClick={() => void status.refetch()}>{t("InviteSection.retryLoading")}</button>
        </div>
      ) : null}
      {create.isError && (!quotaError || exhausted) ? <p className="sheet-error-box" role="alert">{getErrorMessage(create.error)}</p> : null}
      {!isOnline && <p className="sheet-section-note" id={id + "-offline"} role="status">{t("InviteSection.connectToInvite")}</p>}
      <button type="button" className="sheet-primary-btn"
        aria-describedby={!isOnline ? id + "-offline" : undefined}
        disabled={!isOnline || create.isPending || exhausted || (!retryKey && (!quota || quota.remaining === 0))}
        onClick={() => create.mutate(retryKey ?? generateIdempotencyKey())}
      >
        {create.isPending ? t("InviteSection.creating") : retryKey ? t("InviteSection.retryCreating") : t("InviteSection.createInvitation")}
      </button>
      {invite ? (
        <div className="invite-link grid gap-2 wrap-anywhere" role="status">
          {invite.id && <strong>{t("InviteSection.invitation")}{invite.id}</strong>}
          <p className="sheet-section-note">{t("InviteSection.theLinkIsValidFor7Days")}</p>
          <p className="sheet-section-note">{invite.url}</p>
          <div className="invite-link-actions flex flex-wrap gap-2">
            <CopyInviteButton key={invite.id} url={invite.url} label={t("InviteSection.copyLink")} className="pwa-install-row invite-copy-btn" />
            <TelegramLink href={invite.shareUrl} className="pwa-install-row">{t("InviteSection.shareOnTelegram")}</TelegramLink>
          </div>
        </div>
      ) : null}
    </section>
  );
}
