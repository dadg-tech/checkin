import { useId, useRef, useState, type FormEvent } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { CarOption, FamilyMember } from "@shared/types";
import { api, ApiError, createCarApi, getErrorMessage } from "../lib/api.ts";
import { carsKey } from "../lib/car-scope.ts";
import { generateIdempotencyKey } from "../lib/draft.ts";
import { useGarageAccess } from "../lib/garage-access.tsx";
import { queryKeys } from "../lib/queries.ts";
import { ChevronRightIcon } from "./Icons.tsx";
import { CopyInviteButton } from "./CopyInviteButton.tsx";
import { TelegramLink } from "./TelegramLink.tsx";

type ConfirmTarget = { kind: "member"; id: number; carId: number } | { kind: "invite"; id: number };

export function FamilyAccessSection({ userId, cars, activeCarId, invitationsEnabled, canInvite, isOnline }: {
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
  const [expanded, setExpanded] = useState(false);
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
  const retryKeys = useRef(new Map<number, string>());
  const [confirmTarget, setConfirmTarget] = useState<ConfirmTarget | null>(null);
  const opener = useRef<HTMLButtonElement>(null);
  const familyToggle = useRef<HTMLButtonElement>(null);

  function carLabel(id: number) {
    const car = ownCars.find((option) => option.id === id);
    if (!car) return `Машина №${id}`;
    const duplicate = ownCars.some((other) => other.id !== id && other.name === car.name);
    return car.name + (duplicate ? ` №${id}` : "") + (car.archivedAt ? " · Архив" : "");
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
  function removed() {
    setConfirmTarget(null);
    return refresh();
  }

  const create = useMutation({
    mutationFn: (carId: number) => {
      const requestKey = retryKeys.current.get(carId) ?? generateIdempotencyKey();
      retryKeys.current.set(carId, requestKey);
      return createCarApi(carId).createFamilyInvite(requestKey);
    },
    networkMode: "always",
    onSuccess: (_, carId) => {
      retryKeys.current.delete(carId);
      return refresh();
    },
    onError: (error, carId) => {
      if (error instanceof ApiError && error.status < 500) {
        retryKeys.current.delete(carId);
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
    onSuccess: removed,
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
  const busy = create.isPending || revoke.isPending || remove.isPending || redeem.isPending;
  const inviteDisabled = !isOnline || busy || !canInvite || !invitationsEnabled || !data?.remaining;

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
          aria-expanded={expanded} aria-controls={panelId} onClick={() => setExpanded(!expanded)}>
          <span id={titleId}>Семейный доступ</span>
          {data && <span className="family-count tnum"><span className="sr-only">Занято мест </span>{data.used} из {data.limit}</span>}
          <span className="chevron" aria-hidden="true"><ChevronRightIcon /></span>
        </button>
      </h3>
      <div id={panelId} hidden={!expanded} className="family-card">
        <p className="sheet-section-note">
          Ссылка откроет только выбранную машину. Близкие смогут записывать расходы, заправки, пробег и ТО.
          Редактировать они смогут только свои записи.
        </p>
        {editor ? <p className="sheet-section-note">К семейной машине может приглашать только её владелец.</p> : null}
        {expanded && !isOnline && <p className="sheet-section-note" role="status">Для управления семейным доступом нужен интернет.</p>}
        {status.isLoading ? <p className="sheet-section-note" role="status">Загружаем семью…</p> : null}
        {(status.isError || unscoped) && isOnline ? (
          <div className="sheet-error-box" role="alert">
            <span>{unscoped ? "Семейный доступ обновляется. Повторите через минуту." : getErrorMessage(status.error)}</span>
            <button type="button" className="sheet-retry-btn" disabled={!isOnline || status.isFetching}
              onClick={() => void status.refetch()}>Повторить</button>
          </div>
        ) : null}
        {data ? (
          <>
            {data.members.length ? (
              <ul className="family-list" aria-label="Участники семьи">
                {data.members.map((member) => {
                  const name = member.displayName.trim() || "Участник";
                  const car = carLabel(member.carId);
                  const confirming = confirmTarget?.kind === "member" && confirmTarget.id === member.userId && confirmTarget.carId === member.carId;
                  return (
                    <li key={`${member.userId}:${member.carId}`}>
                      <div>
                        <strong dir="auto">{name}</strong>
                        <p className="sheet-section-note" dir="auto">{car}</p>
                      </div>
                      <button type="button" className="inline-danger-btn" hidden={confirming}
                          aria-label={`Исключить ${member.displayName.trim() || "участника"} из «${car}»`}
                          disabled={!isOnline || busy}
                          onClick={(event) => confirm(event.currentTarget, { kind: "member", id: member.userId, carId: member.carId })}>Исключить</button>
                      {confirming && (
                        <div className="family-confirm" role="group" aria-label={`Подтвердить исключение ${name} из «${car}»`}>
                          <button autoFocus type="button" className="sheet-nav-btn" disabled={busy}
                            onClick={cancel}>Отмена</button>
                          <button type="button" className="inline-danger-btn" disabled={!isOnline || busy}
                            onClick={() => {
                              familyToggle.current?.focus({ preventScroll: true });
                              remove.mutate(member);
                            }}>
                            {remove.isPending ? "Исключаем…" : "Подтвердить"}
                          </button>
                        </div>
                      )}
                    </li>
                  );
                })}
              </ul>
            ) : null}
            {data.invites.length ? (
              <ul className="family-list" aria-label="Приглашения в семью">
                {data.invites.map((entry) => {
                  const invite = create.data?.id === entry.id ? create.data : entry;
                  const car = carLabel(invite.carId);
                  const confirming = confirmTarget?.kind === "invite" && confirmTarget.id === invite.id;
                  return (
                    <li key={invite.id} className="family-invite-item">
                      <strong dir="auto">{car}</strong>
                      {invite.url ? (
                        <>
                          <span className="family-invite-url">{invite.url}</span>
                          <span>Ссылка действует 7 дней. Скопируйте её сейчас.</span>
                        </>
                      ) : <span>Приглашение {invite.id}</span>}
                      <div className="family-invite-actions">
                        {invite.url && (
                          <CopyInviteButton url={invite.url} label="Скопировать" className="sheet-nav-btn family-action-btn" />
                        )}
                        {invite.shareUrl && (
                          <TelegramLink href={invite.shareUrl} className="sheet-nav-btn family-action-btn">
                            Поделиться в Telegram
                          </TelegramLink>
                        )}
                        <button type="button" className="inline-danger-btn" hidden={confirming}
                            aria-label={`Отозвать приглашение ${invite.id} к «${car}»`}
                            disabled={!isOnline || busy}
                            onClick={(event) => confirm(event.currentTarget, { kind: "invite", id: invite.id })}>Отозвать</button>
                      </div>
                      {confirming && (
                        <div className="family-confirm" role="group" aria-label={`Подтвердить отзыв приглашения ${invite.id} к «${car}»`}>
                          <button autoFocus type="button" className="sheet-nav-btn" disabled={busy}
                            onClick={cancel}>Отмена</button>
                          <button type="button" className="inline-danger-btn" disabled={!isOnline || busy}
                            onClick={() => {
                              familyToggle.current?.focus({ preventScroll: true });
                              revoke.mutate(invite.id);
                            }}>
                            {revoke.isPending ? "Отзываем…" : "Подтвердить"}
                          </button>
                        </div>
                      )}
                    </li>
                  );
                })}
              </ul>
            ) : null}
            {activeCars.length ? (
              <>
                <label htmlFor={carSelectId}>Машина для приглашения</label>
                <select
                  id={carSelectId}
                  value={selectedCar?.id ?? ""}
                  disabled={inviteDisabled}
                  onChange={(event) => {
                    setSelectedCarId(Number(event.target.value));
                    create.reset();
                  }}
                >
                  {!selectedCar && <option value="" disabled>Выберите машину</option>}
                  {activeCars.map((car) => <option key={car.id} value={car.id}>{carLabel(car.id)}</option>)}
                </select>
                <button
                  type="button"
                  className="sheet-primary-btn"
                  disabled={inviteDisabled || !selectedCar?.writesAllowed}
                  onClick={() => selectedCar && create.mutate(selectedCar.id)}
                >
                  {create.isPending ? "Создаём ссылку…" : "Ссылка для семьи"}
                </button>
              </>
            ) : <p className="sheet-section-note">Для приглашения нужна своя активная машина.</p>}
            {!invitationsEnabled ? <p className="sheet-section-note">Приглашения сейчас недоступны.</p>
              : !canInvite ? <p className="sheet-section-note">В режиме просмотра создать ссылку нельзя.</p> : null}
            {data.remaining === 0 ? <p className="sheet-section-note">Три места заняты. Отзовите приглашение или закройте участнику доступ ко всем машинам.</p> : null}
          </>
        ) : null}
        {create.isError || revoke.isError || remove.isError ? (
          <p className="sheet-error-box" role="alert">{getErrorMessage(create.error ?? revoke.error ?? remove.error)}</p>
        ) : null}
        <form className="family-redeem" onSubmit={(event) => void submitCode(event)}>
          <label htmlFor={codeId}>Ссылка или код семейного приглашения</label>
          <input id={codeId} value={code} placeholder="https://t.me/... или код" autoComplete="off" autoCapitalize="none" autoCorrect="off" spellCheck={false}
            aria-describedby={redeem.isError ? `${codeId}-error` : undefined}
            onChange={(event) => {
              if (redeem.isError) redeem.reset();
              setCode(event.target.value);
            }} />
          <button type="submit" className="sheet-primary-btn" disabled={!isOnline || busy || code.trim() === ""}>
            {redeem.isPending ? "Принимаем…" : "Принять"}
          </button>
        </form>
        {redeem.isError ? <p className="sheet-error-box" id={`${codeId}-error`} role="alert">{getErrorMessage(redeem.error)}</p> : null}
      </div>
    </section>
  );
}
