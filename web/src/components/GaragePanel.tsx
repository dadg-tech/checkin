import { CurrencyField } from "./CurrencyField.tsx";
import { t } from "../lib/i18n.ts";
import { useState, type FormEvent } from "react";
import type { CarOption, CreateCarRequest, User } from "@shared/types";
import { ApiError, getErrorMessage } from "../lib/api.ts";
import { useCreateCarMutation, useSetCarArchivedMutation } from "../lib/queries.ts";
import { carChoiceLabel } from "../lib/garage-access.tsx";
import { NewCarFields } from "./VinLookup.tsx";
import { Icon } from "./Icons.tsx";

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
  const [draft, setDraft] = useState<CreateCarRequest>({ name: "" });
  const [error, setError] = useState("");
  const createCar = useCreateCarMutation(user.id);
  const setArchived = useSetCarArchivedMutation(user.id);
  const ownActive = cars.filter((car) => car.archivedAt === null && car.accessRole !== "editor");
  const activeCars = cars.filter((car) => car.archivedAt === null);
  const archivedCars = cars.filter((car) => car.archivedAt !== null);
  const unlimited = user.carLimit < 0;
  const atLimit = !unlimited && ownActive.length >= user.carLimit;
  const busy = createCar.isPending || setArchived.isPending;

  function showError(err: unknown) {
    setError(err instanceof ApiError && err.code === "car_limit_reached"
      ? carLimitMessage
      : getErrorMessage(err));
  }

  async function handleCreate(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (readOnly || busy || atLimit || !draft.name.trim()) return;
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
    if (readOnly || busy) return;
    setError("");
    try {
      await setArchived.mutateAsync({ carId: car.id, archive: car.archivedAt === null });
    } catch (err) {
      showError(err);
    }
  }

  function renderCar(car: CarOption) {
    const archived = car.archivedAt !== null;
    const family = car.accessRole === "editor";
    const label = carChoiceLabel(car);
    const action = archived ? t("GaragePanel.restore") : t("GaragePanel.archive");
    return (
      <li key={car.id} className="garage-car-row" data-access={car.accessRole ?? "owner"}>
        {car.id === selectedCarId ? (
          <span className="garage-car-name" aria-current="true">
            <Icon name="check" size={18} />
            <bdi>{label}</bdi>
          </span>
        ) : (
          <button
            type="button"
            className="garage-car-name"
            aria-label={t("GaragePanel.openLabel", { label: label })}
            disabled={busy}
            onClick={() => onSelectCar(car.id)}
          >
            <bdi>{label}</bdi>
          </button>
        )}
        {family ? (
          <span className="garage-car-role">{t("GaragePanel.family")}</span>
        ) : (
          <button
            type="button"
            className="garage-car-action"
            aria-label={`${action} «${car.name}»`}
            disabled={busy || readOnly || (archived && atLimit)}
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
        <button type="button" className="garage-portfolio-btn" onClick={onOpenPortfolio}>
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
        <p className="sheet-section-note">{carLimitMessage}</p>
      ) : (
        <form className="garage-create-form" onSubmit={(event) => void handleCreate(event)}>
          <NewCarFields value={draft} onChange={setDraft} disabled={busy} />
          <CurrencyField value={draft.currency} disabled={busy} onChange={currency => setDraft(prev => ({ ...prev, currency }))} />
          <button type="submit" className="empty-cta" disabled={busy || !draft.name.trim()}>
            {createCar.isPending ? t("GaragePanel.adding") : t("GaragePanel.addCar")}
          </button>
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
      {error ? <div className="sheet-error-box" role="alert">{error}</div> : null}
    </section>
  );
}
