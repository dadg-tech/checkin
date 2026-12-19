import { useRef, useState } from "react";
import type { IssuedInvite } from "@shared/types";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api, ApiError, getErrorMessage } from "../lib/api.ts";
import { generateIdempotencyKey } from "../lib/draft.ts";
import {
  canShowFriendInvitePrompt, dismissFriendInvitePrompt, isFriendInvitePromptDismissed,
  type FriendInviteMoment,
} from "../lib/friend-invite-prompt.ts";
import { useGarageAccess } from "../lib/garage-access.tsx";
import { shareLink } from "../lib/share-link.ts";
import { isTelegramMiniApp } from "../lib/telegram.ts";
import { inviteKey } from "./InviteSection.tsx";
import "./FriendInvitePrompt.css";

interface FriendInvitePromptProps {
  moment: FriendInviteMoment | null;
  inMiniApp?: boolean;
}

export function FriendInvitePrompt({ moment, inMiniApp }: FriendInvitePromptProps) {
  const { userId, readOnly, invitationsEnabled } = useGarageAccess();
  const client = useQueryClient();
  const [dismissed, setDismissed] = useState(() => isFriendInvitePromptDismissed(userId));
  const [finished, setFinished] = useState(false);
  const [issued, setIssued] = useState<IssuedInvite | null>(null);
  const [feedback, setFeedback] = useState("");
  const attemptKey = useRef<string | null>(null);
  const eligible = moment !== null && !readOnly && invitationsEnabled && !dismissed && !finished && userId > 0;
  const status = useQuery({
    queryKey: inviteKey(userId),
    queryFn: ({ signal }) => api.getInviteStatus(signal),
    enabled: eligible && issued === null,
    networkMode: "always",
    retry: false,
  });
  const create = useMutation({
    mutationFn: api.createInvite,
    networkMode: "always",
    onSuccess: (invite) => {
      attemptKey.current = null;
      const { remaining, quota } = invite;
      client.setQueryData(inviteKey(userId), { remaining, quota });
      setIssued(invite);
      void shareLink(invite.url, inMiniApp ?? isTelegramMiniApp(), "Чек-ин", "Ссылка-приглашение скопирована.")
        .then(setFeedback);
    },
    onError: (error) => {
      if (error instanceof ApiError && error.code === "invite_quota") {
        void client.invalidateQueries({ queryKey: inviteKey(userId) });
      }
    },
  });

  const visible = eligible && (issued !== null || canShowFriendInvitePrompt({
    moment,
    readOnly,
    invitationsEnabled,
    inviteStatus: status.data,
    dismissed,
  }));
  if (!visible) return null;

  function invite() {
    setFeedback("");
    attemptKey.current ??= generateIdempotencyKey();
    create.mutate(attemptKey.current);
  }

  function dismiss() {
    dismissFriendInvitePrompt(userId);
    setDismissed(true);
  }

  return (
    <section className="friend-invite-prompt" aria-label="Приглашение друга">
      {issued ? (
        <>
          <p className="friend-invite-title" role="status">{feedback || "Ссылка-приглашение готова."}</p>
          <p className="friend-invite-link">{issued.url}</p>
          <div className="friend-invite-actions">
            <button type="button" className="friend-invite-secondary" onClick={() => setFinished(true)}>Скрыть</button>
          </div>
        </>
      ) : (
        <>
          <p className="friend-invite-title">Понравилось? Пригласите друга в Чек-ин</p>
          <p className="friend-invite-note">Одноразовая ссылка откроет другу свой гараж на одну машину.</p>
          {create.isError && <p className="friend-invite-error" role="alert">{getErrorMessage(create.error)}</p>}
          <div className="friend-invite-actions">
            <button type="button" className="friend-invite-primary" disabled={create.isPending} onClick={invite}>
              {create.isPending ? "Создаём…" : "Пригласить друга"}
            </button>
            <button type="button" className="friend-invite-secondary" disabled={create.isPending} onClick={dismiss}>
              Не сейчас
            </button>
          </div>
        </>
      )}
    </section>
  );
}
