import "../styles/records.css";
import "../styles/secondary.css";
import { t } from "../lib/i18n.ts";
import { useState, type FormEvent } from "react";
import type { CarOption, CreateCarRequest, User } from "@shared/types";
import { ApiError, getErrorMessage } from "../lib/api.ts";
import { useCreateCarMutation, useSetCarArchivedMutation } from "../lib/queries.ts";
import { carChoiceLabel } from "../lib/garage-access.tsx";
import { NewCarFields } from "./VinLookup.tsx";
import { Icon } from "../ui/Icon.tsx";
import { useOfflineQueue } from "../lib/offline-queue-context.tsx";

const carLimitMessage = t("GaragePanel.activeCarLimitReachedArchiveACarFirst");

interface GaragePanelProps {
  user: User;
  cars: CarOption[];
  selectedCarId: number | null;
  readOnly?: boolean;
  onSelectCar: (carId: number) => void;
  onOpenPortfolio?: () => void;
}

export function GaragePanel({ user, cars, selectedCarId, readOnly = false, onSelectCar, onOpenPortfolio }: GaragePanelProps) {
  const { isOnline } = useOfflineQueue();
  const [draft, setDraft] = useState<CreateCarRequest>({ name: "" });
  const [error, setError] = useState("");
  const [confirmId, setConfirmId] = useState<number | null>(null);
  const createCar = useCreateCarMutation(user.id);
  const setArchived = useSetCarArchivedMutation(user.id);
  const activeCars = cars.filter((car) => car.archivedAt === null);
  const ownActive = activeCars.filter((car) => car.accessRole === "owner");
  const archivedCars = cars.filter((car) => car.archivedAt !== null);
  const unlimited = user.carLimit < 0;
  const atLimit = !unlimited && ownActive.length >= user.carLimit;
  const confirmingCar = ownActive.find(car => car.id === confirmId && car.writesAllowed);
  const busy = createCar.isPending || setArchived.isPending;

  function showError(err: unknown) {
    setError(err instanceof ApiError && err.code === "car_limit_reached"
      ? carLimitMessage
      : getErrorMessage(err));
  }

  async function handleCreate(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (readOnly || busy || !isOnline || atLimit || !draft.name.trim()) return;
    setError("");
    try {
      const { car } = await createCar.mutateAsync({ ...draft, name: draft.name.trim() });
      setDraft({ name: "" });
      onSelectCar(car.id);
    } catch (err) {
      showError(err);
    }
  }

  async function handleArchive(car: CarOption) {
    if (readOnly || busy || !isOnline || !car.writesAllowed || car.accessRole !== "owner") return;
    setError("");
    if (car.archivedAt === null && confirmId !== car.id) {
      setConfirmId(car.id);
      return;
    }
    setConfirmId(null);
    createCar.reset();
    try {
      await setArchived.mutateAsync({ carId: car.id, archive: car.archivedAt === null });
    } catch (err) {
      showError(err);
    }
  }

  function renderCar(car: CarOption) {
    const archived = car.archivedAt !== null;
    const family = car.accessRole !== "owner";
    const label = carChoiceLabel(car);
    const action = archived ? t("GaragePanel.restore") : t("GaragePanel.archive");
    return (
      <li key={car.id} className="garage-car-row flex items-center justify-between gap-2" data-access={car.accessRole ?? "owner"}>
        {car.id === selectedCarId ? (
          <span className="garage-car-name min-w-0 wrap-anywhere" aria-current="true">
            <Icon name="check" size={18} />
            <bdi>{label}</bdi>
          </span>
        ) : (
          <button
            type="button"
            className="garage-car-name min-w-0 wrap-anywhere"
            aria-label={t("GaragePanel.openLabel", { label: label })}
            disabled={busy}
            onClick={() => onSelectCar(car.id)}
          >
            <bdi>{label}</bdi>
          </button>
        )}
        {family ? (
          <span className="garage-car-role flex-none min-h-tap inline-flex items-center">{!car.writesAllowed || archived || car.accessRole === "viewer"
            ? t("UserProfile.readOnly") : car.accessRole === "fuel_only" ? t("FamilyAccessSection.roleFuelOnly") : t("CarSheet.familyEditor")}</span>
        ) : readOnly || !car.writesAllowed ? (
          <span className="garage-car-role flex-none min-h-tap inline-flex items-center">{t("UserProfile.readOnly")}</span>
        ) : confirmingCar?.id === car.id ? (
          <div className="garage-archive-confirm grid grid-cols-2 gap-2" role="group" aria-label={action + " «" + label + "»"}>
            <p>{t("GaragePanel.archiveLabel", { label: label })}</p>
            <p className="sheet-section-note">{t("GaragePanel.historyWillBeKeptYouCanRestoreThe")}</p>
            <button type="button" onClick={() => setConfirmId(null)}>{t("FamilyAccessSection.cancel")}</button>
            <button type="button" disabled={busy || !isOnline} onClick={() => void handleArchive(car)}>{action}</button>
          </div>
        ) : (
          <button
            type="button"
            className="garage-car-action"
            aria-label={`${action} «${label}»`}
            disabled={busy || !isOnline || (archived && atLimit)}
            onClick={() => void handleArchive(car)}
          >
            {setArchived.isPending && setArchived.variables.carId === car.id
              ? archived ? t("GaragePanel.restoring") : t("GaragePanel.archiving")
              : action}
          </button>
        )}
      </li>
    );
  }

  return (
    <section className="garage-panel" aria-label={t("GaragePanel.carsInGarage")}>
      <div className="form-group-label garage-panel-heading">
        <h2>{t("GaragePanel.carsInGarage")}</h2>
        <span className="tnum">{readOnly ? t("GaragePanel.readOnly") : unlimited ? t("GaragePanel.unlimited") : t("GaragePanel.lengthOfCarLimitActive", { length: ownActive.length, carLimit: user.carLimit })}</span>
      </div>
      {cars.length >= 2 && onOpenPortfolio ? (
        <button type="button" className="garage-portfolio-btn inline-flex items-center justify-center gap-1.5" onClick={onOpenPortfolio}>
          {t("GaragePanel.allCarsSummaryCalendarAndTCO")}
        </button>
      ) : null}
      {activeCars.length ? (
        <ul className="form-group garage-car-list" aria-label={t("GaragePanel.activeCars")}>
          {activeCars.map(renderCar)}
        </ul>
      ) : (
        <p className="sheet-section-note">{t("GaragePanel.noActiveCars")}</p>
      )}
      {readOnly ? (
        <p className="sheet-section-note">{t("GaragePanel.allCarsAreVisibleRestoreAccessToAdd")}</p>
      ) : atLimit ? (
        !confirmingCar && <p className="sheet-section-note">{carLimitMessage} {t("GaragePanel.youCanStillViewItsHistory")}</p>
      ) : (
        <form className="garage-create-form flex flex-wrap gap-2" onSubmit={(event) => void handleCreate(event)}>
          {!activeCars.length && isOnline && <p className="sheet-section-note">{t("GaragePanel.addFirstCarHint")}</p>}
          {!isOnline && <p className="sheet-section-note" role="status">{t("GaragePanel.connectToManageCars")}</p>}
          <NewCarFields value={draft} onChange={setDraft} disabled={busy || !isOnline} />
          <button type="submit" className="sheet-primary-btn" disabled={busy || !isOnline || !draft.name.trim()}>
            {createCar.isPending ? t("GaragePanel.adding") : t("GaragePanel.addCar")}
          </button>
          {error && createCar.isError && <p className="sheet-error-box" role="alert">{error}</p>}
        </form>
      )}
      {archivedCars.length ? (
        <div>
          <h3 className="form-group-label">{t("GaragePanel.archive2")}</h3>
          <ul className="form-group garage-car-list" aria-label={t("GaragePanel.archivedCars")}>
            {archivedCars.map(renderCar)}
          </ul>
        </div>
      ) : null}
      {error && !createCar.isError ? <div className="sheet-error-box" role="alert">{error}</div> : null}
    </section>
  );
}
