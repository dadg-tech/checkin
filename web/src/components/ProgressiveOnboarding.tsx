import { t } from "../lib/i18n.ts";
import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import type { CarResponse } from "@shared/types";
import { getErrorMessage } from "../lib/api.ts";
import { formatDateRu, isValidIsoDate, todayIso } from "../lib/date.ts";
import { generateIdempotencyKey } from "../lib/draft.ts";
import { useGarageAccess } from "../lib/garage-access.tsx";
import { buildBotDeepLink } from "../lib/garage-link.ts";
import { nextMaintenanceDate } from "../lib/maintenance-format.ts";
import { formatOdometerKm, parseOdometerKm } from "../lib/money.ts";
import type { ActivationChecklistModel, ChecklistAction } from "../lib/onboarding.ts";
import { useCreateMaintenanceItemMutation, useCreateRepairMutation } from "../lib/queries.ts";
import { isTelegramMiniApp } from "../lib/telegram.ts";
import { Icon, TelegramIcon } from "./Icons.tsx";
import { TelegramLink } from "./TelegramLink.tsx";
import "./ProgressiveOnboarding.css";

interface ActivationChecklistProps {
  carId: number;
  checklist: ActivationChecklistModel;
  showTourPrompt: boolean;
  botUsername?: string;
  onAction: (action: ChecklistAction) => void;
  onDismissChecklist: () => void;
  onOpenTour: () => void;
  onDismissTour: () => void;
}

export function ActivationChecklist({
  carId,
  checklist,
  showTourPrompt,
  botUsername,
  onAction,
  onDismissChecklist,
  onOpenTour,
  onDismissTour,
}: ActivationChecklistProps) {
  const checklistHeadingId = useId();
  const tourHeadingId = useId();
  const botReceiptUrl = !isTelegramMiniApp() ? buildBotDeepLink(botUsername, "receipt", carId) : null;

  const showChecklist = !showTourPrompt && checklist.visible;
  if (!showTourPrompt && !showChecklist) return null;

  return (
    <div className="onboarding-stack">
      {showTourPrompt && (
        <section className="onboarding-card onboarding-tour-banner" aria-labelledby={tourHeadingId}>
          <div className="onboarding-card-head">
            <h2 id={tourHeadingId} className="onboarding-card-title">{t("Обновлённый интерфейс", "Updated interface")}</h2>
          </div>
          <p className="onboarding-card-sub">
            {t("Быстрый ввод по чеку, настройка ТО прямо в разделе и единые ссылки с ботом.", "Enter receipts faster, set up maintenance in place and share links with the bot.")}
          </p>
          <div className="onboarding-card-actions">
            <button type="button" className="onboarding-primary-btn" onClick={onOpenTour}>
              {t("Посмотреть", "View")}
            </button>
            <button type="button" className="onboarding-secondary-btn" onClick={onDismissTour}>
              {t("Скрыть", "Hide")}
            </button>
          </div>
        </section>
      )}

      {showChecklist && checklist.role === "guest" && (
        <section className="onboarding-card onboarding-guest-card" aria-labelledby={checklistHeadingId}>
          <div className="onboarding-card-head">
            <h2 id={checklistHeadingId} className="onboarding-card-title">{checklist.title}</h2>
            <button type="button" className="onboarding-dismiss-btn" onClick={onDismissChecklist}>
              {t("Скрыть", "Hide")}
            </button>
          </div>
          <p className="onboarding-card-sub">{checklist.subtitle}</p>
          <div className="onboarding-card-actions">
            <button
              type="button"
              className="onboarding-secondary-btn"
              onClick={() => onAction("refresh_access")}
            >
              {t("Проверить доступ", "Check access")}
            </button>
          </div>
        </section>
      )}

      {showChecklist && checklist.role !== "guest" && (
        <section className="onboarding-card onboarding-checklist" aria-labelledby={checklistHeadingId}>
          <div className="onboarding-card-head">
            <div className="onboarding-card-title-row">
              <h2 id={checklistHeadingId} className="onboarding-card-title">{checklist.title}</h2>
              <span className="onboarding-progress-badge tnum">
                {checklist.completedCount} {t("из", "of")} {checklist.totalCount}
              </span>
            </div>
            <button type="button" className="onboarding-dismiss-btn" onClick={onDismissChecklist}>
              {t("Скрыть", "Hide")}
            </button>
          </div>
          <p className="onboarding-card-sub">{checklist.subtitle}</p>
          <ul className="onboarding-steps">
            {checklist.items.map((item) => (
              <li key={item.id} className="onboarding-step-item" data-done={item.done || undefined}>
                {item.done ? (
                  <div className="onboarding-step-row">
                    <span className="onboarding-step-mark done" aria-hidden="true">
                      <Icon name="check" size={14} />
                    </span>
                    <span className="onboarding-step-text">
                      <strong>{item.title}</strong>
                      <small>{item.description}</small>
                    </span>
                  </div>
                ) : (
                  <button
                    type="button"
                    className="onboarding-step-row onboarding-step-btn"
                    onClick={() => onAction(item.action)}
                  >
                    <span className="onboarding-step-mark" aria-hidden="true" />
                    <span className="onboarding-step-text">
                      <strong>{item.title}</strong>
                      <small>{item.description}</small>
                    </span>
                    <span className="onboarding-step-cta">
                      {item.actionLabel}
                      <Icon name="next" size={14} />
                    </span>
                  </button>
                )}
              </li>
            ))}
          </ul>
          {botReceiptUrl && (
            <TelegramLink href={botReceiptUrl} className="onboarding-bot-link">
              <TelegramIcon />
              <span>{t("Быстрая запись в Telegram-боте", "Quick entry via Telegram bot")}</span>
              <Icon name="next" size={14} />
            </TelegramLink>
          )}
        </section>
      )}
    </div>
  );
}

interface MaintenanceQuickSetupCardProps {
  car: CarResponse;
  autoOpen?: boolean;
  onOpenLastOrder?: () => void;
  onSaved: (message: string) => void;
}

type PlanErrorField = "lastDate" | "mileage" | "nextDue" | "months" | "distance";

export function MaintenanceQuickSetupCard({
  car,
  autoOpen = false,
  onOpenLastOrder,
  onSaved,
}: MaintenanceQuickSetupCardProps) {
  const { manageCar } = useGarageAccess();
  const [expanded, setExpanded] = useState(autoOpen);
  const [unknownLast, setUnknownLast] = useState(false);
  const [lastDate, setLastDate] = useState("");
  const [mileage, setMileage] = useState("");
  const [nextDue, setNextDue] = useState("");
  const [months, setMonths] = useState("12");
  const [distance, setDistance] = useState("10000");
  const [error, setError] = useState<{ field: PlanErrorField; message: string }>();
  const [submitError, setSubmitError] = useState<string | null>(null);
  const cardRef = useRef<HTMLDivElement>(null);
  const baseId = useId();

  const createMaintenance = useCreateMaintenanceItemMutation();
  const createRepair = useCreateRepairMutation();
  const busy = createMaintenance.isPending || createRepair.isPending;

  useEffect(() => {
    if (!autoOpen) return;
    setExpanded(true);
    cardRef.current?.scrollIntoView({ block: "nearest" });
  }, [autoOpen]);

  const today = todayIso();
  const lastKm = parseOdometerKm(mileage);
  const intervalMonths = /^\d+$/.test(months.trim()) ? Number(months.trim()) : 0;
  const validMonths = intervalMonths >= 1 && intervalMonths <= 120;
  const rawDistance = distance.trim();
  const parsedDistance = parseOdometerKm(rawDistance);
  const invalidDistance = Boolean(rawDistance && (!parsedDistance || parsedDistance < 100 || parsedDistance > 500_000));
  const intervalKm = !unknownLast && lastKm ? parsedDistance : null;
  const dueDate = !unknownLast
    ? (validMonths && isValidIsoDate(lastDate) ? nextMaintenanceDate(lastDate, intervalMonths) : "")
    : nextDue;
  const dueKm = !unknownLast && lastKm && intervalKm ? lastKm + intervalKm : null;
  const excessiveMileage = dueKm !== null && dueKm > 9_999_999;
  const overdue = Boolean((dueDate && dueDate < today) || (dueKm !== null && car.odometerKm > 0 && dueKm < car.odometerKm));
  const canImportOrder = manageCar && !car.archivedAt && Boolean(onOpenLastOrder);

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    setError(undefined);
    setSubmitError(null);

    if (!unknownLast) {
      if (!isValidIsoDate(lastDate) || lastDate > today) {
        setError({ field: "lastDate", message: t("Выберите дату последнего ТО не позднее сегодняшней.", "Last service cannot be in the future.") });
        return;
      }
      if (mileage.trim() && !lastKm) {
        setError({ field: "mileage", message: t("Проверьте пробег на ТО или оставьте поле пустым.", "Check service mileage or leave blank.") });
        return;
      }
      if (lastKm && car.odometerKm > 0 && lastKm > car.odometerKm) {
        setError({
          field: "mileage",
          message: `Пробег на ТО больше текущего (${formatOdometerKm(car.odometerKm)}).`,
        });
        return;
      }
    } else if (!isValidIsoDate(nextDue)) {
      setError({ field: "nextDue", message: t("Выберите дату следующего ТО.", "Choose the next service date.") });
      return;
    }

    if (!validMonths) {
      setError({ field: "months", message: t("Укажите от 1 до 120 месяцев.", "Enter 1 to 120 months.") });
      return;
    }
    if (!unknownLast && lastKm && invalidDistance) {
      setError({ field: "distance", message: t("Укажите от 100 до 500 000 км или оставьте поле пустым.", "Enter 100 to 500,000 km or leave blank.") });
      return;
    }
    if (excessiveMileage) {
      setError({ field: "distance", message: t("Пробег следующего ТО превышает 9 999 999 км.", "Next service mileage exceeds 9,999,999 km.") });
      return;
    }
    if (!dueDate || !isValidIsoDate(dueDate)) {
      setError({ field: unknownLast ? "nextDue" : "lastDate", message: t("Не удалось рассчитать дату следующего ТО.", "Could not calculate the next service date.") });
      return;
    }

    try {
      const created = await createMaintenance.mutateAsync({
        kind: "service",
        title: t("Плановое ТО", "Scheduled service"),
        intervalMonths,
        intervalKm: intervalKm ?? null,
        lastDoneDate: !unknownLast ? lastDate : null,
        lastDoneOdometerKm: !unknownLast ? (lastKm ?? null) : null,
        dueDate,
        dueOdometerKm: dueKm,
      });

      if (!unknownLast && lastDate) {
        try {
          await createRepair.mutateAsync({
            body: {
              kind: "service",
              title: t("Плановое ТО", "Scheduled service"),
              maintenanceItemId: created.id,
              doneDate: lastDate,
              odometerKm: lastKm ?? null,
            },
            idempotencyKey: generateIdempotencyKey(),
          });
        } catch {
          // Maintenance item is already created; keep going without blocking the user.
        }
      }

      onSaved(t("Календарь ТО настроен", "Service calendar ready"));
    } catch (err) {
      setSubmitError(getErrorMessage(err));
    }
  }

  return (
    <div ref={cardRef} className="maintenance-quick-setup">
      {!expanded ? (
        <div className="maintenance-quick-intro">
          <div className="maintenance-quick-head">
            <span className="row-glyph"><Icon name="calendar" /></span>
            <div className="maintenance-quick-copy">
              <strong>{t("Настройте календарь ТО", "Set up service calendar")}</strong>
              <span>{t("Укажите дату последнего или следующего ТО — напомним заранее по сроку и пробегу.", "Enter the last or next service date for advance reminders by date and mileage.")}</span>
            </div>
          </div>
          <div className="onboarding-card-actions">
            <button
              type="button"
              className="onboarding-primary-btn"
              onClick={() => setExpanded(true)}
            >
              {t("Настроить план ТО", "Set up service plan")}
            </button>
            {canImportOrder && onOpenLastOrder && (
              <button
                type="button"
                className="onboarding-secondary-btn"
                onClick={onOpenLastOrder}
              >
                {t("Загрузить заказ-наряд", "Upload work order")}
              </button>
            )}
          </div>
        </div>
      ) : (
        <form
          className="maintenance-quick-form"
          noValidate
          onSubmit={(event) => void handleSubmit(event)}
          onInput={() => {
            setError(undefined);
            setSubmitError(null);
          }}
        >
          <div className="maintenance-quick-form-head">
            <strong>{t("Календарь ТО", "Service calendar")}</strong>
            <button
              type="button"
              className="onboarding-dismiss-btn"
              disabled={busy}
              onClick={() => setExpanded(false)}
            >
              {t("Свернуть", "Collapse")}
            </button>
          </div>

          <div className="mini-seg maintenance-quick-mode" role="group" aria-label={t("От чего рассчитать ТО", "Calculate service from")}>
            <button
              type="button"
              disabled={busy}
              aria-pressed={!unknownLast}
              onClick={() => {
                setUnknownLast(false);
                setError(undefined);
              }}
            >
              {t("От последнего ТО", "Last service")}
            </button>
            <button
              type="button"
              disabled={busy}
              aria-pressed={unknownLast}
              onClick={() => {
                setUnknownLast(true);
                setError(undefined);
              }}
            >
              {t("Не помню / ТО ещё не было", "Unknown / no previous service")}
            </button>
          </div>

          <fieldset className="maintenance-quick-fields" disabled={busy}>
            {!unknownLast ? (
              <div className="maintenance-quick-grid">
                <div className="onboarding-field">
                  <label htmlFor={`${baseId}-last-date`}>{t("Дата последнего ТО", "Last service date")}</label>
                  <input
                    id={`${baseId}-last-date`}
                    type="date"
                    max={today}
                    required
                    value={lastDate}
                    aria-invalid={error?.field === "lastDate" ? true : undefined}
                    onChange={(event) => setLastDate(event.target.value)}
                  />
                  {error?.field === "lastDate" && (
                    <span className="onboarding-field-error" role="alert">{error.message}</span>
                  )}
                </div>

                <div className="onboarding-field">
                  <label htmlFor={`${baseId}-mileage`}>{t("Пробег на ТО, км", "Service mileage, km")}</label>
                  <input
                    id={`${baseId}-mileage`}
                    type="text"
                    inputMode="numeric"
                    placeholder={t("Необязательно", "Optional")}
                    value={mileage}
                    aria-invalid={error?.field === "mileage" ? true : undefined}
                    onChange={(event) => setMileage(event.target.value)}
                  />
                  {error?.field === "mileage" && (
                    <span className="onboarding-field-error" role="alert">{error.message}</span>
                  )}
                </div>
              </div>
            ) : (
              <div className="onboarding-field">
                <label htmlFor={`${baseId}-next-due`}>{t("Дата следующего ТО", "Next service date")}</label>
                <input
                  id={`${baseId}-next-due`}
                  type="date"
                  required
                  value={nextDue}
                  aria-invalid={error?.field === "nextDue" ? true : undefined}
                  onChange={(event) => setNextDue(event.target.value)}
                />
                {error?.field === "nextDue" && (
                  <span className="onboarding-field-error" role="alert">{error.message}</span>
                )}
              </div>
            )}

            <div className="maintenance-quick-grid">
              <div className="onboarding-field">
                <label htmlFor={`${baseId}-months`}>{t("Интервал, мес.", "Interval, months")}</label>
                <input
                  id={`${baseId}-months`}
                  type="text"
                  inputMode="numeric"
                  required
                  value={months}
                  aria-invalid={error?.field === "months" ? true : undefined}
                  onChange={(event) => setMonths(event.target.value)}
                />
                {error?.field === "months" && (
                  <span className="onboarding-field-error" role="alert">{error.message}</span>
                )}
              </div>

              {!unknownLast && lastKm && (
                <div className="onboarding-field">
                  <label htmlFor={`${baseId}-distance`}>{t("Интервал, км", "Interval, km")}</label>
                  <input
                    id={`${baseId}-distance`}
                    type="text"
                    inputMode="numeric"
                    placeholder={t("Без пробега", "Without mileage")}
                    value={distance}
                    aria-invalid={error?.field === "distance" ? true : undefined}
                    onChange={(event) => setDistance(event.target.value)}
                  />
                  {error?.field === "distance" && (
                    <span className="onboarding-field-error" role="alert">{error.message}</span>
                  )}
                </div>
              )}
            </div>
          </fieldset>

          {dueDate && isValidIsoDate(dueDate) && validMonths && !invalidDistance && !excessiveMileage && (
            <div className="maintenance-quick-preview" aria-live="polite" data-overdue={overdue || undefined}>
              <Icon name="calendar" size={18} />
              <div>
                <strong>{overdue ? t("ТО просрочено", "Service overdue") : t("Следующее ТО", "Next service")}</strong>
                <span>
                  {formatDateRu(dueDate, 0)}
                  {dueKm !== null ? ` или ${formatOdometerKm(dueKm)}` : ""}
                </span>
              </div>
            </div>
          )}

          {submitError && (
            <div role="alert" className="sheet-error-box">
              {submitError}
            </div>
          )}

          <div className="onboarding-card-actions">
            <button type="submit" className="onboarding-primary-btn" disabled={busy}>
              {busy ? t("Сохраняем…", "Saving…") : t("Сохранить календарь", "Save calendar")}
            </button>
            {canImportOrder && onOpenLastOrder && (
              <button
                type="button"
                className="onboarding-secondary-btn"
                disabled={busy}
                onClick={onOpenLastOrder}
              >
                {t("Загрузить заказ-наряд", "Upload work order")}
              </button>
            )}
          </div>
        </form>
      )}
    </div>
  );
}

function vinDismissedKey(carId: number): string {
  return `checkin:onboarding:vin:${carId}`;
}

function loadVinDismissed(carId: number): boolean {
  try {
    return window.localStorage.getItem(vinDismissedKey(carId)) === "1";
  } catch {
    return false;
  }
}

function saveVinDismissed(carId: number): void {
  try {
    window.localStorage.setItem(vinDismissedKey(carId), "1");
  } catch {
    // Ignore storage unavailability.
  }
}

interface ProgressiveVinCardProps {
  carId: number;
  onOpenPassport: () => void;
}

export function ProgressiveVinCard({ carId, onOpenPassport }: ProgressiveVinCardProps) {
  const [dismissed, setDismissed] = useState(() => loadVinDismissed(carId));
  const headingId = useId();

  useEffect(() => {
    setDismissed(loadVinDismissed(carId));
  }, [carId]);

  if (dismissed) return null;

  return (
    <section className="onboarding-card onboarding-vin-card" aria-labelledby={headingId}>
      <div className="onboarding-card-head">
        <h2 id={headingId} className="onboarding-card-title">{t("Добавьте VIN автомобиля", "Add vehicle VIN")}</h2>
      </div>
      <p className="onboarding-card-sub">
        {t("Откроет паспорт запчастей, подбор расходников и карту узлов для BMW.", "Unlock parts details, supplies and the BMW parts map.")}
      </p>
      <div className="onboarding-card-actions">
        <button type="button" className="onboarding-primary-btn" onClick={onOpenPassport}>
          {t("Указать VIN", "Enter VIN")}
        </button>
        <button
          type="button"
          className="onboarding-secondary-btn"
          onClick={() => {
            saveVinDismissed(carId);
            setDismissed(true);
          }}
        >
          {t("Позже", "Later")}
        </button>
      </div>
    </section>
  );
}
