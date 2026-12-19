import { t } from "../lib/i18n.ts";
import { useCallback, useEffect, useRef, useState } from "react";
import type { CarResponse, CreateCarRequest, OnboardingRequest } from "@shared/types";
import { getErrorMessage } from "../lib/api.ts";
import { defaultCarName } from "../lib/car-scope.ts";
import { useGarageAccess } from "../lib/garage-access.tsx";
import { buildBotDeepLink, buildWebDeepLink, type GarageDeepLinkAction } from "../lib/garage-link.ts";
import { parseOdometerKm } from "../lib/money.ts";
import {
  INTERFACE_TOUR_HIGHLIGHTS,
  INTERFACE_TOUR_VERSION,
  trackOnboardingEvent,
  type AhaActionKey,
} from "../lib/onboarding.ts";
import { useMarkInterfaceTourMutation, useOnboardingMutation } from "../lib/queries.ts";
import { isTelegramMiniApp, syncTelegramBackButton } from "../lib/telegram.ts";
import { normalizeVin } from "../lib/vin.ts";
import { DraggableSheet } from "./DraggableSheet.tsx";
import { Icon, TelegramIcon } from "./Icons.tsx";
import { StsScan } from "./StsScan.tsx";
import { TelegramLink } from "./TelegramLink.tsx";
import "./VinLookup.css";
import "./OnboardingSheet.css";

type Step = "setup" | "aha" | "tour";
type SetupField = "name" | "current" | "vin";
type OnboardingAction = AhaActionKey | "maintenance_plan" | "passport" | "tires";

interface Props {
  car: CarResponse;
  initialStep: Step;
  botUsername?: string;
  tgReadyTick: number;
  onClose: () => void;
  onAction: (action: OnboardingAction) => void;
}

function mapTourAction(action: GarageDeepLinkAction): OnboardingAction | null {
  if (action === "receipt" || action === "bank" || action === "maintenance_plan" || action === "passport" || action === "tires") {
    return action;
  }
  if (action === "order") return "last_order";
  return null;
}

function tourHighlightIcon(id: string): "receipt" | "calendar" | "layers" {
  if (id === "fast_entry") return "receipt";
  if (id === "progressive_profile") return "calendar";
  return "layers";
}

export function OnboardingSheet({ car, initialStep, botUsername, tgReadyTick, onClose, onAction }: Props) {
  const { manageCar, readOnly } = useGarageAccess();
  const [step, setStep] = useState<Step>(initialStep);
  const [draft, setDraft] = useState<CreateCarRequest>({ name: car.name === defaultCarName ? "" : car.name });
  const [current, setCurrent] = useState(car.odometerKm ? String(car.odometerKm) : "");
  const [error, setError] = useState<{ field: SetupField; message: string }>();
  const heading = useRef<HTMLHeadingElement>(null);
  const form = useRef<HTMLFormElement>(null);
  const trackedSetup = useRef(false);
  const trackedAha = useRef(false);
  const trackedTour = useRef(false);

  const save = useOnboardingMutation(car.id);
  const markTourSeen = useMarkInterfaceTourMutation();
  const busy = save.isPending;
  const km = parseOdometerKm(current);
  const canManageActive = manageCar && !car.archivedAt;
  const canWriteActive = !readOnly && !car.archivedAt;
  const inMiniApp = isTelegramMiniApp();

  useEffect(() => {
    heading.current?.focus({ preventScroll: true });
    heading.current?.scrollIntoView({ block: "nearest" });
  }, [step]);

  useEffect(() => {
    if (step === "setup" && !trackedSetup.current) {
      trackedSetup.current = true;
      trackOnboardingEvent({ step: "welcome", outcome: "viewed", detail: "owner" });
      trackOnboardingEvent({ step: "car_profile", outcome: "viewed" });
    } else if (step === "aha" && !trackedAha.current) {
      trackedAha.current = true;
      trackOnboardingEvent({ step: "aha_prompt", outcome: "viewed" });
    } else if (step === "tour" && !trackedTour.current) {
      trackedTour.current = true;
      trackOnboardingEvent({ step: "interface_tour", outcome: "viewed", detail: "tour_v1" });
    }
  }, [step]);

  useEffect(() => {
    const input = form.current?.querySelector<HTMLInputElement>('input[aria-invalid="true"]');
    input?.focus({ preventScroll: true });
    (input?.parentElement ?? form.current?.querySelector('[role="alert"]'))?.scrollIntoView({ block: "nearest" });
  }, [error, save.error]);

  const handleDismiss = useCallback(() => {
    if (busy) return;
    if (step === "setup") {
      trackOnboardingEvent({ step: "car_profile", outcome: "abandoned" });
    } else if (step === "aha") {
      trackOnboardingEvent({ step: "aha_prompt", outcome: "abandoned" });
    } else if (step === "tour") {
      trackOnboardingEvent({ step: "interface_tour", outcome: "dismissed", detail: "tour_v1" });
      markTourSeen.mutate(INTERFACE_TOUR_VERSION);
    }
    onClose();
  }, [busy, step, markTourSeen, onClose]);

  useEffect(() => syncTelegramBackButton(true, handleDismiss), [handleDismiss, tgReadyTick]);

  function handleSetupSubmit() {
    if (busy) return;
    const trimmedName = draft.name.trim();
    if (!trimmedName) {
      setError({ field: "name", message: t("Укажите марку и модель или название машины.", "Enter a make and model or a car name.") });
      return;
    }
    if (current.trim() && !km) {
      setError({ field: "current", message: t("Укажите целый пробег от 1 до 9 999 999 км.", "Enter a whole number from 1 to 9,999,999 km.") });
      return;
    }
    if (km && km < car.odometerKm) {
      setError({ field: "current", message: t("Пробег меньше последнего замера. Проверьте показания.", "Mileage is below the last reading. Check the odometer.") });
      return;
    }
    const trimmedVin = draft.vin?.trim() ?? "";
    const normalizedVin = trimmedVin ? normalizeVin(trimmedVin) : null;
    if (trimmedVin && !normalizedVin) {
      setError({ field: "vin", message: t("Проверьте 17 символов VIN или оставьте поле пустым.", "Check the 17-character VIN or leave it blank.") });
      return;
    }

    const body: OnboardingRequest = {
      name: trimmedName,
      odometerKm: km ?? undefined,
      plate: draft.plate?.trim() || undefined,
      vin: normalizedVin ?? undefined,
    };
    setError(undefined);
    save.mutate(body, {
      onSuccess: () => {
        markTourSeen.mutate(INTERFACE_TOUR_VERSION);
        setStep("aha");
      },
    });
  }

  function handleSkipSetup() {
    if (busy) return;
    setError(undefined);
    save.mutate(
      { skip: true },
      {
        onSuccess: () => {
          markTourSeen.mutate(INTERFACE_TOUR_VERSION);
          onClose();
        },
      },
    );
  }

  function selectAhaAction(action: AhaActionKey) {
    trackOnboardingEvent({ step: "aha_prompt", outcome: "action_selected", detail: action });
    onAction(action);
  }

  function handleSkipAha() {
    trackOnboardingEvent({ step: "aha_prompt", outcome: "skipped" });
    onClose();
  }

  function handleCompleteTour() {
    trackOnboardingEvent({ step: "interface_tour", outcome: "completed", detail: "tour_v1" });
    markTourSeen.mutate(INTERFACE_TOUR_VERSION);
    onClose();
  }

  function handleTourAction(action: OnboardingAction) {
    trackOnboardingEvent({ step: "interface_tour", outcome: "completed", detail: "tour_v1" });
    markTourSeen.mutate(INTERFACE_TOUR_VERSION);
    onAction(action);
  }

  const ahaBotUrl = buildBotDeepLink(botUsername, "receipt", car.id);
  const tourBotUrl = buildBotDeepLink(botUsername, "start");
  const tourWebUrl = inMiniApp && typeof window !== "undefined"
    ? buildWebDeepLink(window.location.origin, car.id, "tour")
    : null;

  const title = step === "setup" ? t("Настройка машины", "Car setup") : step === "aha" ? t("Первый шаг", "First step") : t("Обновлённый Чек-ин", "Check-in updates");

  const bottomAction =
    step === "setup" ? (
      <button type="submit" form="onboarding" className="sheet-primary-btn" disabled={busy}>
        {busy ? t("Сохраняем…", "Saving…") : t("Сохранить и продолжить", "Save and continue")}
      </button>
    ) : step === "aha" ? (
      <button type="button" className="sheet-primary-btn" onClick={handleSkipAha}>
        {t("Перейти в гараж", "Go to garage")}
      </button>
    ) : (
      <button type="button" className="sheet-primary-btn" onClick={handleCompleteTour}>
        {t("Понятно", "Got it")}
      </button>
    );

  return (
    <DraggableSheet
      open
      formLayout
      focusOnOpen
      dismissDisabled={busy}
      onClose={handleDismiss}
      title={title}
      rightAction={
        <button type="button" className="sheet-nav-btn" disabled={busy} onClick={handleDismiss}>
          {t("Закрыть", "Close")}
        </button>
      }
      bottomAction={bottomAction}
    >
      {step === "setup" ? (
        <form
          id="onboarding"
          ref={form}
          className="setup-body"
          noValidate
          onSubmit={(event) => {
            event.preventDefault();
            handleSetupSubmit();
          }}
          onInput={() => {
            setError(undefined);
            if (save.isError) save.reset();
          }}
        >
          <h3 ref={heading} tabIndex={-1}>{t("Какая у вас машина?", "What car do you drive?")}</h3>
          <p>{t("Достаточно названия машины. Пробег и другие данные можно добавить позже.", "Only the car name is required. You can add mileage and other details later.")}</p>

          <fieldset disabled={busy}>
            <div className="setup-field">
              <label htmlFor="setup-name">{t("Марка и модель", "Make and model")}</label>
              <input
                id="setup-name"
                type="text"
                required
                maxLength={80}
                placeholder={t("Например, Kia Rio", "e.g. Kia Rio")}
                value={draft.name}
                aria-invalid={error?.field === "name" ? true : undefined}
                aria-describedby={error?.field === "name" ? "setup-error" : undefined}
                onChange={(event) => {
                  setDraft((prev) => ({ ...prev, name: event.target.value }));
                  setError(undefined);
                }}
              />
              {error?.field === "name" && (
                <span id="setup-error" className="setup-error" role="alert">
                  {error.message}
                </span>
              )}
            </div>

            <div className="setup-field">
              <label htmlFor="setup-current">{t("Текущий пробег, км", "Current mileage, km")}</label>
              <input
                id="setup-current"
                type="text"
                inputMode="numeric"
                placeholder={t("Можно указать позже", "Can be added later")}
                value={current}
                aria-invalid={error?.field === "current" ? true : undefined}
                aria-describedby={error?.field === "current" ? "setup-error" : undefined}
                onChange={(event) => setCurrent(event.target.value)}
              />
              {error?.field === "current" && (
                <span id="setup-error" className="setup-error" role="alert">
                  {error.message}
                </span>
              )}
            </div>

            <div className="setup-sts-card">
              <div className="setup-sts-head">
                <Icon name="camera" size={18} />
                <strong>{t("Быстрое заполнение по СТС", "Fill from registration certificate")}</strong>
              </div>
              <StsScan
                value={draft}
                disabled={busy}
                onApply={({ name, vin, plate }) => {
                  trackOnboardingEvent({ step: "car_profile", outcome: "sts_scanned", detail: "sts" });
                  setError(undefined);
                  setDraft((prev) => ({
                    ...prev,
                    name: name || prev.name,
                    vin: vin ? vin : prev.vin,
                    plate: plate ? plate : prev.plate,
                  }));
                }}
              />
            </div>

            {draft.plate !== undefined && (
              <div className="setup-field">
                <label htmlFor="setup-plate">{t("Госномер", "License plate")}</label>
                <input
                  id="setup-plate"
                  type="text"
                  maxLength={24}
                  autoCapitalize="characters"
                  autoComplete="off"
                  spellCheck={false}
                  value={draft.plate}
                  onChange={(event) => setDraft((prev) => ({ ...prev, plate: event.target.value }))}
                />
              </div>
            )}

            {draft.vin !== undefined && (
              <div className="setup-field">
                <label htmlFor="setup-vin">VIN</label>
                <input
                  id="setup-vin"
                  type="text"
                  maxLength={17}
                  autoCapitalize="characters"
                  autoComplete="off"
                  spellCheck={false}
                  value={draft.vin}
                  aria-invalid={error?.field === "vin" ? true : undefined}
                  aria-describedby={error?.field === "vin" ? "setup-error" : undefined}
                  onChange={(event) => {
                    setDraft((prev) => ({ ...prev, vin: event.target.value }));
                    setError(undefined);
                  }}
                />
                {error?.field === "vin" && (
                  <span id="setup-error" className="setup-error" role="alert">
                    {error.message}
                  </span>
                )}
              </div>
            )}

            <button type="button" className="sheet-nav-btn" onClick={handleSkipSetup}>
              {t("Пропустить настройку", "Skip setup")}
            </button>
          </fieldset>

          {save.isError && (
            <div role="alert" className="sheet-error-box">
              {getErrorMessage(save.error)}
            </div>
          )}
        </form>
      ) : step === "aha" ? (
        <div className="setup-body">
          <h3 ref={heading} tabIndex={-1}>{t("Машина настроена", "Car ready")}</h3>
          <p>{t("Введите сумму и выберите категорию или загрузите документ.", "Enter an amount and choose a category, or import a document.")}</p>

          <div className="form-group">
            <button
              type="button"
              className="setup-link setup-link-compact"
              disabled={!canWriteActive}
              onClick={() => selectAhaAction("manual")}
            >
              <Icon name="edit" />
              <span>
                <strong>{t("Ввести расход вручную", "Enter expense manually")}</strong>
              </span>
              <Icon name="next" size={16} />
            </button>
          </div>

          <div className="form-group">
            <button
              type="button"
              className="setup-link"
              disabled={!canWriteActive}
              onClick={() => selectAhaAction("receipt")}
            >
              <Icon name="receipt" />
              <span>
                <strong>{t("Фото чека", "Receipt photo")}</strong>
                <small>{t("Сфотографируйте чек АЗС, мойки или сервиса — сумма и дата заполнятся сами.", "Photograph a fuel, car wash or service receipt to fill in the date and amount.")}</small>
              </span>
              <Icon name="next" size={16} />
            </button>

            {canManageActive && (
              <button
                type="button"
                className="setup-link"
                onClick={() => selectAhaAction("last_order")}
              >
                <Icon name="checklist" />
                <span>
                  <strong>{t("Заказ-наряд (фото или PDF)", "Work order (photo or PDF)")}</strong>
                  <small>{t("Загрузите последний визит на СТО — перенесём расходы и историю работ.", "Upload your latest workshop visit to import costs and service history.")}</small>
                </span>
                <Icon name="next" size={16} />
              </button>
            )}

            {canManageActive && (
              <button
                type="button"
                className="setup-link"
                onClick={() => selectAhaAction("bank")}
              >
                <Icon name="layers" />
                <span>
                  <strong>{t("Выписка из банка", "Bank statement")}</strong>
                  <small>{t("Импортируйте траты на машину за месяц из банковской выписки.", "Import a month of car expenses from a bank statement.")}</small>
                </span>
                <Icon name="next" size={16} />
              </button>
            )}
          </div>

          {ahaBotUrl && (
            <TelegramLink href={ahaBotUrl} className="setup-external-link">
              <TelegramIcon />
              <span>{t("Или отправьте фото чека в Telegram-бот", "Or send a receipt photo to the Telegram bot")}</span>
              <Icon name="next" size={15} />
            </TelegramLink>
          )}
        </div>
      ) : (
        <div className="setup-body">
          <h3 ref={heading} tabIndex={-1}>{t("Что нового в интерфейсе", "What’s new")}</h3>
          <p>{t("Сделали первый ввод быстрее, а настройки ТО, VIN и шин — прямо на месте в разделах.", "Get started faster. Set up service, VIN and tires in their own sections.")}</p>

          <div className="setup-tour-list">
            {INTERFACE_TOUR_HIGHLIGHTS.map((item) => {
              const mapped = mapTourAction(item.action);
              const allowed =
                mapped === "bank" || mapped === "last_order"
                  ? canManageActive
                  : mapped === "receipt" || mapped === "maintenance_plan"
                    ? canWriteActive
                    : mapped !== null;

              return (
                <article key={item.id} className="setup-tour-card">
                  <div className="setup-tour-card-head">
                    <span className="setup-tour-icon" aria-hidden="true">
                      <Icon name={tourHighlightIcon(item.id)} size={20} />
                    </span>
                    <div className="setup-tour-text">
                      <strong>{item.title}</strong>
                      <p>{item.description}</p>
                    </div>
                  </div>
                  {mapped && allowed && (
                    <button
                      type="button"
                      className="setup-tour-try"
                      onClick={() => handleTourAction(mapped)}
                    >
                      {t("Попробовать", "Try it")}
                      <Icon name="next" size={14} />
                    </button>
                  )}
                </article>
              );
            })}
          </div>

          {(tourBotUrl || tourWebUrl) && (
            <div className="setup-tour-links">
              {tourBotUrl && (
                <TelegramLink href={tourBotUrl} className="setup-external-link">
                  <TelegramIcon />
                  <span>{t("Открыть Telegram-бот", "Open Telegram bot")}</span>
                  <Icon name="next" size={15} />
                </TelegramLink>
              )}
              {tourWebUrl && (
                <a
                  href={tourWebUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="setup-external-link"
                >
                  <Icon name="forward" size={18} />
                  <span>{t("Открыть в браузере", "Open in browser")}</span>
                  <Icon name="next" size={15} />
                </a>
              )}
            </div>
          )}
        </div>
      )}
    </DraggableSheet>
  );
}
