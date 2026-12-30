import { displayCarName } from "../lib/car-name.ts";
import { t } from '../lib/i18n.ts';
import { useId, useRef, useState, type FormEvent } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { CarOption, FamilyMember, FamilyMemberRole } from "@shared/types";
import { api, ApiError, createCarApi, getErrorMessage } from "../lib/api.ts";
import { carKey, carsKey } from "../lib/car-scope.ts";
import { generateIdempotencyKey } from "../lib/draft.ts";
import { useGarageAccess } from "../lib/garage-access.tsx";
import { queryKeys } from "../lib/queries.ts";
import { Icon } from "../ui/Icon.tsx";
import { CopyInviteButton } from "./CopyInviteButton.tsx";
import { TelegramLink } from "./TelegramLink.tsx";

type ConfirmTarget = { kind: "member"; id: number; carId: number } | { kind: "invite"; id: number };

function familyRoles(): Record<FamilyMemberRole, { label: string; description: string }> {
  return {
    editor: { label: t("FamilyAccessSection.roleEditor"), description: t("FamilyAccessSection.roleEditorDescription") },
    fuel_only: { label: t("FamilyAccessSection.roleFuelOnly"), description: t("FamilyAccessSection.roleFuelOnlyDescription") },
    viewer: { label: t("FamilyAccessSection.roleViewer"), description: t("FamilyAccessSection.roleViewerDescription") },
  };
}

export function FamilyAccessSection({ userId, cars, activeCarId, invitationsEnabled, canInvite, isOnline, initiallyOpen = false }: {
  initiallyOpen?: boolean;
  userId: number;
  cars: CarOption[];
  activeCarId?: number;
  invitationsEnabled: boolean;
  canInvite: boolean;
  isOnline: boolean;
}) {
  const titleId = useId();
  const panelId = useId();
  const carSelectId = useId();
  const inviteRoleDescriptionId = useId();
  const [inviteRole, setInviteRole] = useState<FamilyMemberRole>("viewer");
  const roles = familyRoles();
  const roleOptions = Object.entries(roles).map(([value, { label }]) => <option key={value} value={value}>{label}</option>);
  const [expanded, setExpanded] = useState(initiallyOpen);
  const codeId = useId();
  const client = useQueryClient();
  const { editor } = useGarageAccess();
  const ownCars = cars.filter((car) => car.accessRole === "owner");
  const activeCars = ownCars.filter((car) => car.archivedAt === null);
  const [selectedCarId, setSelectedCarId] = useState(() =>
    activeCars.find((car) => car.id === activeCarId)?.id ?? activeCars[0]?.id,
  );
  const selectedCar = activeCars.find((car) => car.id === selectedCarId);
  const [code, setCode] = useState("");
  const codeInput = useRef<HTMLInputElement>(null);
  const retryKeys = useRef(new Map<string, string>());
  const [confirmTarget, setConfirmTarget] = useState<ConfirmTarget | null>(null);
  const opener = useRef<HTMLButtonElement>(null);
  const familyToggle = useRef<HTMLButtonElement>(null);

  function carLabel(id: number) {
    const car = ownCars.find((option) => option.id === id);
    if (!car) return t("FamilyAccessSection.carId", { id: id });
    const duplicate = ownCars.some((other) => other.id !== id && other.name === car.name);
    return displayCarName(car.name) + (duplicate ? ` №${id}` : "") + (car.archivedAt ? t("FamilyAccessSection.archived") : "");
  }

  function confirm(button: HTMLButtonElement, target: ConfirmTarget) {
    opener.current = button;
    setConfirmTarget(target);
  }
  function cancel() {
    const button = opener.current;
    setConfirmTarget(null);
    requestAnimationFrame(() => button?.focus());
  }
  const key = queryKeys.family(userId);
  const status = useQuery({
    queryKey: key,
    queryFn: ({ signal }) => api.getFamily(signal),
    enabled: isOnline,
    retry: false,
    networkMode: "always",
  });
  const refresh = () => client.invalidateQueries({ queryKey: key });
  const updateRole = useMutation({
    mutationFn: ({ member, role }: { member: FamilyMember; role: FamilyMemberRole }) =>
      createCarApi(member.carId).updateFamilyMemberRole(member.userId, role),
    networkMode: "always",
    onSuccess: refresh,
  });
  function removed() {
    setConfirmTarget(null);
    return refresh();
  }

  const create = useMutation({
    mutationFn: ({ carId, role }: { carId: number; role: FamilyMemberRole }) => {
      const retryKey = `${carId}:${role}`;
      const requestKey = retryKeys.current.get(retryKey) ?? generateIdempotencyKey();
      retryKeys.current.set(retryKey, requestKey);
      return createCarApi(carId).createFamilyInvite(requestKey, role);
    },
    networkMode: "always",
    onSuccess: (_, { carId, role }) => {
      retryKeys.current.delete(`${carId}:${role}`);
      setInviteRole("viewer");
      return refresh();
    },
    onError: (error, { carId, role }) => {
      if (error instanceof ApiError && error.status < 500) {
        retryKeys.current.delete(`${carId}:${role}`);
        return refresh();
      }
    },
  });
  const revoke = useMutation({
    mutationFn: api.revokeFamilyInvite,
    networkMode: "always",
    onSuccess: removed,
  });
  const remove = useMutation({
    mutationFn: ({ userId, carId }: FamilyMember) => createCarApi(carId).removeFamilyMember(userId),
    networkMode: "always",
    onSuccess: async (_, member) => {
      const queryKey = [...carKey(userId, member.carId), ...queryKeys.maintenance];
      await Promise.all([removed(), client.invalidateQueries({ queryKey })]);
    },
  });
  const redeem = useMutation({
    mutationFn: api.redeemFamilyInvite,
    networkMode: "always",
    onSuccess: async () => {
      setCode("");
      await Promise.all([refresh(), client.invalidateQueries({ queryKey: carsKey(userId) })]);
    },
  });
  // During a rolling update the old API may still return garage-wide links.
  const unscoped = status.data?.members.some((member) => !member.carId) || status.data?.invites.some((invite) => !invite.carId);
  const data = unscoped ? undefined : status.data;
  const busy = create.isPending || revoke.isPending || remove.isPending || redeem.isPending || updateRole.isPending;
  const inviteDisabled = !isOnline || busy || !canInvite || !data?.remaining;
  const blockedReason = !isOnline ? t("FamilyAccessSection.connectToTheInternetToManageFamilyAccess")
    : !invitationsEnabled ? t("FamilyAccessSection.aTelegramBotMustBeConfiguredOnThe")
    : !canInvite || (selectedCar && !selectedCar.writesAllowed) ? t("FamilyAccessSection.youCannotCreateALinkWithReadOnly")
    : !data?.remaining ? t("FamilyAccessSection.allThreePlacesAreTakenRevokeAnInvitation")
    : !selectedCar ? t("FamilyAccessSection.selectACar") : "";

  function changeCode(value: string) {
    if (redeem.isError) redeem.reset();
    setCode(value);
  }

  async function submitCode(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const next = code.trim();
    if (!next || busy || !isOnline) return;
    redeem.mutate(next);
  }

  return (
    <section className="form-group" aria-labelledby={titleId}>
      <h3>
        <button ref={familyToggle} type="button" className="disclosure-btn mcp-toggle"
          aria-expanded={expanded} aria-controls={panelId} onClick={() => {
            setInviteRole("viewer");
            setExpanded(!expanded);
          }}>
          <span id={titleId}>{t("FamilyAccessSection.familyAccess")}</span>
          {data && <span className="family-count tnum">{t("FamilyAccessSection.usedOfLimitSlotsUsed", { used: data.used, limit: data.limit })}</span>}
          <span className="chevron" aria-hidden="true"><Icon name="next" size={12} weight="bold" /></span>
        </button>
      </h3>
      <div id={panelId} hidden={!expanded} className="family-card">
        {editor ? <p className="sheet-section-note">{t("FamilyAccessSection.onlyTheCarSOwnerCanInvitePeople")}</p> : null}
        {!isOnline && (!data || !activeCars.length) && <p className="sheet-section-note" role="status">{blockedReason}</p>}
        {status.isLoading ? <p className="sheet-section-note" role="status">{t("FamilyAccessSection.loadingFamilyMembers")}</p> : null}
        {(status.isError || unscoped) && isOnline ? (
          <div className="sheet-error-box" role="alert">
            <span>{unscoped ? t("FamilyAccessSection.familyAccessIsUpdatingTryAgainInA") : getErrorMessage(status.error)}</span>
            <button type="button" className="sheet-retry-btn min-h-tap shrink-0" disabled={!isOnline || status.isFetching}
              onClick={() => void status.refetch()}>{t("FamilyAccessSection.retry")}</button>
          </div>
        ) : null}
        {data ? (
          <>
            {activeCars.length > 0 && !invitationsEnabled && <p className="sheet-section-note" role="status">{blockedReason}</p>}
            {data.members.length ? (
              <ul className="family-list" aria-label={t("FamilyAccessSection.familyMembers")}>
                {data.members.map((member) => {
                  const name = member.displayName.trim() || t("FamilyAccessSection.member");
                  const car = carLabel(member.carId);
                  const confirming = confirmTarget?.kind === "member" && confirmTarget.id === member.userId && confirmTarget.carId === member.carId;
                  return (
                    <li key={`${member.userId}:${member.carId}`}>
                      <div>
                        <strong dir="auto">{name}</strong>
                        <p className="sheet-section-note" dir="auto">{car}</p>
                        <select aria-label={t("FamilyAccessSection.memberRole", { name })}
                          aria-describedby={`${panelId}-role-${member.userId}-${member.carId}`}
                          disabled={!isOnline || busy || !activeCars.some((car) => car.id === member.carId && car.writesAllowed)}
                          value={member.role ?? "editor"}
                          onChange={event => updateRole.mutate({ member, role: event.target.value as FamilyMemberRole })}>
                          {roleOptions}
                        </select>
                        <p className="sheet-section-note" id={`${panelId}-role-${member.userId}-${member.carId}`}>
                          {roles[member.role ?? "editor"].description}
                        </p>
                      </div>
                      <button type="button" className="inline-danger-btn" hidden={confirming}
                          aria-label={t(`Исключить ${member.displayName.trim() || "участника"} из «${car}»`, `Remove ${member.displayName.trim() || "member"} from “${car}”`)}
                          disabled={!isOnline || busy}
                          onClick={(event) => confirm(event.currentTarget, { kind: "member", id: member.userId, carId: member.carId })}>{t("FamilyAccessSection.remove")}</button>
                      {confirming && (
                        <div className="family-confirm" role="group" aria-label={t("FamilyAccessSection.confirmRemovalOfNameFromCar", { name: name, car: car })}>
                          <button autoFocus type="button" className="sheet-nav-btn" disabled={busy}
                            onClick={cancel}>{t("FamilyAccessSection.cancel")}</button>
                          <button type="button" className="inline-danger-btn" disabled={!isOnline || busy}
                            onClick={() => {
                              familyToggle.current?.focus({ preventScroll: true });
                              remove.mutate(member);
                            }}>
                            {remove.isPending ? t("FamilyAccessSection.removing") : t("FamilyAccessSection.confirm")}
                          </button>
                        </div>
                      )}
                    </li>
                  );
                })}
              </ul>
            ) : null}
            {data.invites.length ? (
              <ul className="family-list" aria-label={t("FamilyAccessSection.familyInvitations")}>
                {data.invites.map((entry) => {
                  const invite = create.data?.id === entry.id ? create.data : entry;
                  const car = carLabel(invite.carId);
                  const confirming = confirmTarget?.kind === "invite" && confirmTarget.id === invite.id;
                  return (
                    <li key={invite.id} className="family-invite-item">
                      <strong dir="auto">{car} · {roles[invite.role ?? "editor"].label}</strong>
                      {invite.url ? (
                        <>
                          <span className="family-invite-url">{invite.url}</span>
                          <span>{t("FamilyAccessSection.theLinkIsValidFor7DaysCopy")}</span>
                        </>
                      ) : <span>{t("FamilyAccessSection.invitation")} {invite.id}</span>}
                      <div className="family-invite-actions">
                        {invite.url && (
                          <CopyInviteButton url={invite.url} label={t("FamilyAccessSection.copy")} className="sheet-nav-btn family-action-btn" />
                        )}
                        {invite.shareUrl && (
                          <TelegramLink href={invite.shareUrl} className="sheet-nav-btn family-action-btn">
                            {t("FamilyAccessSection.shareOnTelegram")}
                          </TelegramLink>
                        )}
                        <button type="button" className="inline-danger-btn" hidden={confirming}
                            aria-label={t("FamilyAccessSection.revokeInvitationIdForCar", { id: invite.id, car: car })}
                            disabled={!isOnline || busy}
                            onClick={(event) => confirm(event.currentTarget, { kind: "invite", id: invite.id })}>{t("FamilyAccessSection.revoke")}</button>
                      </div>
                      {confirming && (
                        <div className="family-confirm" role="group" aria-label={t("FamilyAccessSection.confirmRevocationOfInvitationIdForCar", { id: invite.id, car: car })}>
                          <button autoFocus type="button" className="sheet-nav-btn" disabled={busy}
                            onClick={cancel}>{t("FamilyAccessSection.cancel")}</button>
                          <button type="button" className="inline-danger-btn" disabled={!isOnline || busy}
                            onClick={() => {
                              familyToggle.current?.focus({ preventScroll: true });
                              revoke.mutate(invite.id);
                            }}>
                            {revoke.isPending ? t("FamilyAccessSection.revoking") : t("FamilyAccessSection.confirm")}
                          </button>
                        </div>
                      )}
                    </li>
                  );
                })}
              </ul>
            ) : null}
            {activeCars.length > 0 && invitationsEnabled && (
              <section className="family-create" aria-labelledby={panelId + "-create"}>
                <h4 id={panelId + "-create"}>{t("FamilyAccessSection.shareYourCar")}</h4>
                <p className="sheet-section-note">{t("FamilyAccessSection.theLinkGivesAccessToTheSelectedCar")}</p>
                <label htmlFor={carSelectId}>{t("FamilyAccessSection.carToShare")}</label>
                <select
                  id={carSelectId}
                  value={selectedCar?.id ?? ""}
                  disabled={inviteDisabled}
                  onChange={(event) => {
                    setSelectedCarId(Number(event.target.value));
                    setInviteRole("viewer");
                    create.reset();
                  }}
                >
                  {!selectedCar && <option value="" disabled>{t("FamilyAccessSection.selectACar")}</option>}
                  {activeCars.map((car) => <option key={car.id} value={car.id}>{carLabel(car.id)}</option>)}
                </select>
                <label>
                  {t("FamilyAccessSection.inviteRole")}
                  <select value={inviteRole} disabled={inviteDisabled} aria-describedby={inviteRoleDescriptionId}
                    onChange={event => {
                      setInviteRole(event.target.value as FamilyMemberRole);
                      create.reset();
                    }}>
                    {roleOptions}
                  </select>
                </label>
                <p className="sheet-section-note" id={inviteRoleDescriptionId}>{roles[inviteRole].description}</p>
                <button
                  type="button"
                  className="sheet-primary-btn"
                  disabled={inviteDisabled || !selectedCar?.writesAllowed}
                  aria-describedby={blockedReason ? panelId + "-blocked" : undefined}
                  onClick={() => selectedCar && create.mutate({ carId: selectedCar.id, role: inviteRole })}
                >
                  {create.isPending ? t("FamilyAccessSection.creatingLink") : t("FamilyAccessSection.createAFamilyLink")}
                </button>
                {blockedReason && <p className="sheet-section-note" id={panelId + "-blocked"}>{blockedReason}</p>}
              </section>
            )}
            {!activeCars.length && <p className="sheet-section-note">{t("FamilyAccessSection.youNeedAnActiveCarOfYourOwn")}</p>}
          </>
        ) : null}
        {create.isError || revoke.isError || remove.isError || updateRole.isError ? (
          <p className="sheet-error-box" role="alert">{getErrorMessage(create.error ?? revoke.error ?? remove.error ?? updateRole.error)}</p>
        ) : null}
        <form className="family-redeem" data-reveal-on-focus aria-labelledby={codeId + "-title"} onSubmit={(event) => void submitCode(event)}>
          <h4 id={codeId + "-title"}>{t("FamilyAccessSection.acceptAnInvitation")}</h4>
          <label htmlFor={codeId}>{t("FamilyAccessSection.familyInvitationLinkOrCode")}</label>
          <div className="family-code relative">
            <input id={codeId} ref={codeInput} value={code} placeholder={t("FamilyAccessSection.httpsTMeOrCode")} autoComplete="off" autoCapitalize="none" autoCorrect="off" spellCheck={false} enterKeyHint="go"
              aria-describedby={redeem.isError ? `${codeId}-error` : undefined}
              onChange={(event) => changeCode(event.target.value)} />
            {code && <button type="button" aria-label={t("FamilyAccessSection.clearInvitationField")}
              onMouseDown={event => event.preventDefault()}
              onClick={() => {
                changeCode("");
                codeInput.current?.focus({ preventScroll: true });
              }}>
              <Icon name="close" size={16} />
            </button>}
          </div>
          <button type="submit" className="sheet-primary-btn" disabled={!isOnline || busy || code.trim() === ""}>
            {redeem.isPending ? t("FamilyAccessSection.accepting") : t("FamilyAccessSection.accept")}
          </button>
        </form>
        {redeem.isError ? <p className="sheet-error-box" id={`${codeId}-error`} role="alert">{getErrorMessage(redeem.error)}</p> : null}
      </div>
    </section>
  );
}
