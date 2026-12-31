import "../styles/records.css";
import "../styles/secondary.css";
import { CurrencyField } from "./CurrencyField.tsx";
import { ReadingInput } from "./ReadingInput.tsx";
import { regional } from "../lib/regional.ts";
import { t } from "../lib/i18n.ts";
import { useCallback, useEffect, useRef, useState } from "react";
import type { CarResponse, CreateCarRequest, OnboardingRequest } from "@shared/types";
import { getErrorMessage } from "../lib/api.ts";
import { defaultCarName } from "../lib/car-scope.ts";
import { useGarageAccess } from "../lib/garage-access.tsx";
import { useOfflineQueue } from "../lib/offline-queue-context.tsx";
import { buildBotDeepLink, buildWebDeepLink, type GarageDeepLinkAction } from "../lib/garage-link.ts";
import { parseOdometerKm } from "../lib/money.ts";
import {
  INTERFACE_TOUR_HIGHLIGHTS,
  INTERFACE_TOUR_VERSION,
  trackOnboardingEvent,
  type AhaActionKey,
  type ChecklistAction,
} from "../lib/onboarding.ts";
import { ActivationGoalPanel, type GoalActivationProps } from "./ProgressiveOnboarding.tsx";
import { useMarkInterfaceTourMutation, useOnboardingMutation } from "../lib/queries.ts";
import { isTelegramMiniApp, syncTelegramBackButton } from "../lib/telegram.ts";
import { normalizeVin } from "../lib/vin.ts";
import { Sheet } from "../ui/Sheet.tsx";
import { useDiscardChanges } from "../ui/useDiscardChanges.tsx";
import { Icon, TelegramIcon } from "../ui/Icon.tsx";
import { StsScan } from "./StsScan.tsx";
import { TelegramLink } from "./TelegramLink.tsx";
import "./VinLookup.css";
import "./OnboardingSheet.css";

type Step = "setup" | "aha" | "tour";
type SetupField = "name" | "current" | "vin";
type OnboardingAction = ChecklistAction | AhaActionKey | "tires";

interface Props {
  car: CarResponse;
  initialStep: Step;
  botUsername?: string;
  tgReadyTick: number;
  goalActivation?: Omit<GoalActivationProps, "onAction" | "compact">;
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

export function OnboardingSheet({ car, initialStep, botUsername, tgReadyTick, goalActivation, onClose, onAction }: Props) {
  const { manageCar, readOnly } = useGarageAccess();
  const { isOnline } = useOfflineQueue();
  const [step, setStep] = useState<Step>(initialStep);
  const [initial] = useState(() => ({
    name: car.name === defaultCarName ? "" : car.name,
    current: car.odometerKm ? String(car.odometerKm) : "",
    currency: car.currency,
  }));
  const [draft, setDraft] = useState<CreateCarRequest>({ name: initial.name });
  const [current, setCurrent] = useState(initial.current);
  const [error, setError] = useState<{ field: SetupField; message: string }>();
  const heading = useRef<HTMLHeadingElement>(null);
  const form = useRef<HTMLFormElement>(null);
  const optional = useRef<HTMLDetailsElement>(null);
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
    if (error?.field === "vin" && optional.current) optional.current.open = true;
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

  const { requestClose, discardDialog } = useDiscardChanges({
    dirty: step === "setup" && (draft.name !== initial.name || current !== initial.current ||
      (draft.currency ?? initial.currency) !== initial.currency || Boolean(draft.plate || draft.vin)),
    onClose: handleDismiss,
    busy,
  });

  useEffect(() => syncTelegramBackButton(true, requestClose), [requestClose, tgReadyTick]);

  function handleSetupSubmit() {
    if (busy || !canManageActive || !isOnline) return;
    const trimmedName = draft.name.trim();
    if (!trimmedName) {
      setError({ field: "name", message: t("OnboardingSheet.enterAMakeAndModelOrACar") });
      return;
    }
    if (current.trim() && !km) {
      setError({ field: "current", message: t("OnboardingSheet.enterAWholeNumberFrom1To9") });
      return;
    }
    if (km && km < car.odometerKm) {
      setError({ field: "current", message: t("OnboardingSheet.mileageIsBelowTheLastReadingCheckThe") });
      return;
    }
    const trimmedVin = draft.vin?.trim() ?? "";
    const normalizedVin = trimmedVin ? normalizeVin(trimmedVin) : null;
    if (trimmedVin && !normalizedVin) {
      setError({ field: "vin", message: t("OnboardingSheet.checkThe17CharacterVINOrLeaveIt") });
      return;
    }

    const body: OnboardingRequest = {
      name: trimmedName,
      ...(draft.currency && { currency: draft.currency }),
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
    if (busy || !canManageActive || !isOnline) return;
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

  const rubleImports = (draft.currency ?? car.currency ?? "RUB") === "RUB";
  const ahaBotUrl = buildBotDeepLink(botUsername, "receipt", car.id);
  const tourBotUrl = buildBotDeepLink(botUsername, "start");
  const tourWebUrl = inMiniApp && typeof window !== "undefined"
    ? buildWebDeepLink(window.location.origin, car.id, "tour")
    : null;

  const title = step === "setup" ? t("OnboardingSheet.carSetup") : step === "aha" ? t("OnboardingSheet.firstStep") : t("OnboardingSheet.checkInUpdates");

  const bottomAction =
    step === "setup" ? (
      <button type="submit" form="onboarding" className="sheet-primary-btn" disabled={busy || !canManageActive || !isOnline}>
        {busy ? t("OnboardingSheet.saving") : t("OnboardingSheet.saveAndContinue")}
      </button>
    ) : step === "aha" ? (
      <button type="button" className="sheet-nav-btn setup-return-btn" onClick={handleSkipAha}>
        {t("OnboardingSheet.goToGarage")}
      </button>
    ) : (
      <button type="button" className="sheet-primary-btn" onClick={handleCompleteTour}>
        {t("OnboardingSheet.gotIt")}
      </button>
    );

  return (
    <Sheet
      open
      formLayout
      focusOnOpen
      dismissDisabled={busy}
      onClose={requestClose}
      title={title}
      rightAction={
        <button type="button" className="sheet-nav-btn" disabled={busy} onClick={requestClose}>
          {t("OnboardingSheet.close")}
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
          <h3 ref={heading} tabIndex={-1}>{t("OnboardingSheet.whatCarDoYouDrive")}</h3>
          <p>{t("OnboardingSheet.onlyTheCarNameIsRequiredYouCan")}</p>

          {!canManageActive || !isOnline ? <p role="status">{t(isOnline ? "UserProfile.readOnly" : "OnboardingSheet.connectToSaveSetup")}</p> : null}
          <fieldset disabled={busy || !canManageActive || !isOnline}>
            <div className="setup-field">
              <label htmlFor="setup-name">{t("OnboardingSheet.makeAndModel")}</label>
              <input
                id="setup-name"
                type="text"
                required
                maxLength={80}
                placeholder={t("OnboardingSheet.eGKiaRio")}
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

            <CurrencyField value={draft.currency ?? car.currency} disabled={busy}
              onChange={currency => setDraft(prev => ({ ...prev, currency }))} />
            <div className="setup-field">
              <label htmlFor="setup-current">{regional.distance === "mi" ? t("OnboardingSheet.currentMileageMi") : t("OnboardingSheet.currentMileageKm")}</label>
              <ReadingInput unit={regional.distance}
                id="setup-current"
                type="text"
                inputMode="numeric"
                placeholder={t("OnboardingSheet.canBeAddedLater")}
                value={current}
                aria-invalid={error?.field === "current" ? true : undefined}
                aria-describedby={error?.field === "current" ? "setup-error" : undefined}
                onReading={setCurrent}
              />
              {error?.field === "current" && (
                <span id="setup-error" className="setup-error" role="alert">
                  {error.message}
                </span>
              )}
            </div>

            <details className="setup-optional" ref={optional}>
              <summary className="disclosure-btn">{t("OnboardingSheet.optionalVehicleDetails")} <Icon name="next" size={16} /></summary>
              <div className="setup-optional-fields grid grid-cols-1 gap-3">
                <div className="setup-sts-card grid gap-2">
                  <div className="setup-sts-head flex items-center gap-2">
                    <Icon name="camera" size={18} />
                    <strong>{t("OnboardingSheet.fillFromRegistrationCertificate")}</strong>
                  </div>
                  <StsScan
                    value={draft}
                    disabled={busy || !canManageActive || !isOnline}
                    onApply={({ name, vin, plate }) => {
                      trackOnboardingEvent({ step: "car_profile", outcome: "sts_scanned", detail: "sts" });
                      setError(undefined);
                      setDraft((prev) => ({
                        ...prev,
                        name: name || prev.name,
                        vin: vin || prev.vin,
                        plate: plate || prev.plate,
                      }));
                    }}
                  />
                </div>

                <div className="setup-field">
                  <label htmlFor="setup-plate">{t("OnboardingSheet.licensePlate")}</label>
                  <input
                    id="setup-plate"
                    type="text"
                    maxLength={24}
                    autoCapitalize="characters"
                    autoComplete="off"
                    spellCheck={false}
                    value={draft.plate ?? ""}
                    onChange={(event) => setDraft((prev) => ({ ...prev, plate: event.target.value }))}
                  />
                </div>

                <div className="setup-field">
                  <label htmlFor="setup-vin">VIN</label>
                  <input
                    id="setup-vin"
                    type="text"
                    maxLength={17}
                    autoCapitalize="characters"
                    autoComplete="off"
                    spellCheck={false}
                    value={draft.vin ?? ""}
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
              </div>
            </details>

            <button type="button" className="sheet-nav-btn" onClick={handleSkipSetup}>
              {t("OnboardingSheet.skipSetup")}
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
          <h3 ref={heading} tabIndex={-1}>{t("OnboardingSheet.carReady")}</h3>
          {canWriteActive ? (
            <>
              <p>{t("OnboardingSheet.firstExpenseHint")}</p>
              <button type="button" className="sheet-primary-btn" onClick={() => selectAhaAction("manual")}>
                {t("OnboardingSheet.enterExpenseManually")}
              </button>
              {goalActivation && (
                <ActivationGoalPanel {...goalActivation} compact onAction={onAction} />
              )}
            </>
          ) : <p>{t("UserProfile.readOnly")}</p>}

          {canWriteActive && isOnline && (rubleImports || canManageActive) && (
            <section aria-labelledby="setup-imports-heading">
              <h4 className="form-group-label" id="setup-imports-heading">{t("OnboardingSheet.optionalImport")}</h4>
              <div className="form-group">
                {rubleImports && (
                  <button type="button" className="setup-link flex items-center gap-3 min-h-tap" onClick={() => selectAhaAction("receipt")}>
                    <Icon name="receipt" />
                    <span><strong>{t("OnboardingSheet.receiptPhoto")}</strong></span>
                    <Icon name="next" size={16} />
                  </button>
                )}
                {canManageActive && (
                  <button type="button" className="setup-link flex items-center gap-3 min-h-tap" onClick={() => selectAhaAction("last_order")}>
                    <Icon name="checklist" />
                    <span><strong>{t("OnboardingSheet.workOrderPhotoOrPDF")}</strong></span>
                    <Icon name="next" size={16} />
                  </button>
                )}
                {rubleImports && canManageActive && (
                  <button type="button" className="setup-link flex items-center gap-3 min-h-tap" onClick={() => selectAhaAction("bank")}>
                    <Icon name="layers" />
                    <span><strong>{t("OnboardingSheet.bankStatement")}</strong></span>
                    <Icon name="next" size={16} />
                  </button>
                )}
              </div>
            </section>
          )}

          {canWriteActive && isOnline && rubleImports && ahaBotUrl && (
            <TelegramLink href={ahaBotUrl} className="setup-external-link flex items-center gap-3 min-h-tap">
              <TelegramIcon />
              <span>{t("OnboardingSheet.orSendAReceiptPhotoToTheTelegram")}</span>
              <Icon name="next" size={15} />
            </TelegramLink>
          )}
        </div>
      ) : (
        <div className="setup-body">
          <h3 ref={heading} tabIndex={-1}>{t("OnboardingSheet.whatSNew")}</h3>
          <p>{t("OnboardingSheet.getStartedFasterSetUpServiceVINAnd")}</p>

          <div className="setup-tour-list">
            {INTERFACE_TOUR_HIGHLIGHTS.map((item) => {
              const mapped = mapTourAction(item.action);
              if (!rubleImports && (mapped === "receipt" || mapped === "last_order" || mapped === "bank")) return null;
              const allowed =
                mapped === "bank" || mapped === "last_order"
                  ? canManageActive && isOnline
                  : mapped === "receipt" || mapped === "maintenance_plan"
                    ? canWriteActive && isOnline
                    : mapped !== null;

              return (
                <article key={item.id} className="setup-tour-card grid gap-3">
                  <div className="setup-tour-card-head flex items-start gap-3">
                    <span className="setup-tour-icon flex-none inline-flex items-center justify-center" aria-hidden="true">
                      <Icon name={tourHighlightIcon(item.id)} size={20} />
                    </span>
                    <div className="setup-tour-text grid gap-1 min-w-0">
                      <strong>{mapped === "bank" && tourBotUrl ? t("onboarding.botMiniAppAndWebLinks") : item.title}</strong>
                      <p>{mapped === "bank" && tourBotUrl ? t("onboarding.sendReceiptsAndStatementsToTheTelegramBot") : item.description}</p>
                    </div>
                  </div>
                  {mapped && allowed && (
                    <button
                      type="button"
                      className="setup-tour-try inline-flex items-center gap-1 min-h-tap"
                      onClick={() => handleTourAction(mapped)}
                    >
                      {item.actionLabel}
                      <Icon name="next" size={14} />
                    </button>
                  )}
                </article>
              );
            })}
          </div>

          {(tourBotUrl || tourWebUrl) && (
            <div className="setup-tour-links grid gap-2">
              {tourBotUrl && (
                <TelegramLink href={tourBotUrl} className="setup-external-link flex items-center gap-3 min-h-tap">
                  <TelegramIcon />
                  <span>{t("OnboardingSheet.openTelegramBot")}</span>
                  <Icon name="next" size={15} />
                </TelegramLink>
              )}
              {tourWebUrl && (
                <a
                  href={tourWebUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="setup-external-link flex items-center gap-3 min-h-tap"
                >
                  <Icon name="forward" size={18} />
                  <span>{t("OnboardingSheet.openInBrowser")}</span>
                  <Icon name="next" size={15} />
                </a>
              )}
            </div>
          )}
        </div>
      )}
      {discardDialog}
    </Sheet>
  );
}
