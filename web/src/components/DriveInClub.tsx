import { t } from "../lib/i18n.ts";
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

const pollOptionEnglish: Record<string, string> = {
  services: "Map of repair shops based on club reviews",
  maintenance: "Compare maintenance prices across cities",
  shared_trip: "Trips with shared expenses",
};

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
      <section className="club-intro" aria-label={t("DriveInClub.aboutTheClub")}>
        <h2>{member ? t("DriveInClub.fullAccess") : "DADG Garage"}</h2>
        {member ? (
          <p>{t("DriveInClub.tryNewFeaturesFirstAndVoteOnWhat")}</p>
        ) : (
          <>
            <p>{t("DriveInClub.wePostUpdatesAndInviteMembersToTest")}</p>
            {canSubscribe && <p>{t("DriveInClub.yourSubscriptionIncludesVotingAndAFiveCar")}</p>}
          </>
        )}
      </section>
      {member && <ClubFeatures userId={userId} isOnline={isOnline} />}

      {!member && (
        <section aria-label={t("DriveInClub.clubMembership")}>
          <h2 className="form-group-label">{t("DriveInClub.accessCheck")}</h2>
          <p className="sheet-section-note">
            {t("DriveInClub.ifYouAlreadySubscribeJoinDADGGarageUsing")}
          </p>
          <div className="form-group profile-actions">
            {canSubscribe ? (
              <SubscribeLink className="form-cell disclosure-btn">
                <Icon name="people" />{access?.status === "read_only" ? t("DriveInClub.renewSubscription") : t("DriveInClub.subscribe")}<ChevronRightIcon />
              </SubscribeLink>
            ) : <SupportLink source="profile" />}
            <button type="button" className="disclosure-btn" onClick={onRefresh} disabled={refreshing || !isOnline}>
              <Icon name="repeat" />{refreshing ? t("DriveInClub.checking") : t("DriveInClub.checkAccess")}
            </button>
          </div>
          {canSubscribe && <p className="sheet-section-note">{driveInPrice}{t("DriveInClub.youLlSeeTheTotalBeforeYouPay")}</p>}
          {(!isOnline || refreshMessage) && <p className="sheet-section-note" role="status">{isOnline ? refreshMessage : t("DriveInClub.checkingAccessRequiresAnInternetConnection")}</p>}
        </section>
      )}
      {communityUrl && <TelegramLink className="club-channel" href={communityUrl}>{t("DriveInClub.publicCheckInChannel")}<Icon name="forward" size={16} /></TelegramLink>}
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
        <h2 className="form-group-label">{t("DriveInClub.earlyAccess")}</h2>
        <div className="form-group profile-actions">
          <button type="button" className="disclosure-btn" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
            <Icon name="fuel" />{t("DriveInClub.tripBudget")}<ChevronRightIcon />
          </button>
          <div hidden={!expanded}><TripBudget /></div>
        </div>
        <p className="sheet-section-note">{t("DriveInClub.estimateFuelCostsAndSplitTheTotalAmong")}</p>
      </section>
      <ClubServices key={userId} userId={userId} isOnline={isOnline} />
      <section aria-labelledby="club-question">
        <h2 className="form-group-label" id="club-question">{t("DriveInClub.whatShouldCheckInAddNext")}</h2>
        {poll.data && (
          <div className="form-group" aria-busy={vote.isPending}>
            {poll.data.options.map(option => (
              <button type="button" className="form-cell club-option" key={option.id}
                aria-pressed={option.id === poll.data.selectedId}
                disabled={!isOnline || vote.isPending}
                onClick={() => { if (option.id !== poll.data.selectedId) vote.mutate(option.id); }}>
                <span className="club-mark">{option.id === poll.data.selectedId && <Icon name="check" size={16} />}</span>
                {t(option.title, pollOptionEnglish[option.id] ?? option.title)}
                <span className="tnum"><span className="sr-only">{t("DriveInClub.votes")}</span>{option.votes}</span>
              </button>
            ))}
          </div>
        )}
        <p className="sheet-section-note" role="status">
          {!isOnline ? t("DriveInClub.votingRequiresAnInternetConnection") : vote.isPending ? t("DriveInClub.savingVote")
            : poll.isLoading ? t("DriveInClub.loadingOptions") : poll.data?.selectedId ? t("DriveInClub.yourVoteWasCountedYouCanChangeIt")
            : t("DriveInClub.tapAnOptionToVoteEachMemberGets")}
        </p>
        {Boolean(error) && isOnline && (
          <div className="sheet-error-box" role="alert">
            {getErrorMessage(error)}
            <button type="button" className="disclosure-btn" disabled={poll.isFetching}
              onClick={() => { vote.reset(); void poll.refetch(); }}>{t("DriveInClub.refreshResults")}</button>
          </div>
        )}
      </section>
    </>
  );
}
