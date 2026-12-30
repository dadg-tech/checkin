import type { FormEvent } from "react";
import { t } from "../../../lib/i18n.ts";
import { Icon } from "../../../ui/Icon.tsx";

export interface CarProfileFormState {
  name: string;
  spec: string;
  plate: string;
  setName: (value: string) => void;
  setSpec: (value: string) => void;
  setPlate: (value: string) => void;
  error: string | null;
  clearError: () => void;
  dirty: boolean;
  locked: boolean;
  saving: boolean;
  pending: boolean;
  currency: string;
  onSubmit: (event: FormEvent<HTMLFormElement>) => void;
}

interface CarProfileSectionProps {
  form: CarProfileFormState;
  editingPassport: boolean;
}

export function CarProfileSection({ form, editingPassport }: CarProfileSectionProps) {
  const { name, spec, plate, setName, setSpec, setPlate, error, clearError, dirty, locked, saving, pending, currency, onSubmit } = form;

  return (
    <form className="car-profile grid grid-cols-1 gap-2" onSubmit={onSubmit} onChange={clearError}>
      <div>
        <h3 className="form-group-label"><Icon name="car" size={18} /> {t("CarSheet.carProfile")}</h3>
        <div className="form-group">
          <div className="form-cell">
            <label htmlFor="car-name">{t("CarSheet.model")}</label>
            <input
              id="car-name"
              aria-invalid={!name.trim() || undefined}
              aria-describedby={!name.trim() ? "car-name-error" : undefined}
              disabled={locked || saving}
              type="text"
              maxLength={80}
              placeholder="VW Tiguan"
              value={name}
              onChange={(e) => setName(e.target.value)}
            />
          </div>
          {!name.trim() && <p id="car-name-error" className="car-field-error" role="alert">{t("CarSheet.enterACarName")}</p>}
          <div className="form-cell">
            <label htmlFor="car-spec">{t("CarSheet.version")}</label>
            <input
              id="car-spec"
              disabled={locked || saving}
              type="text"
              maxLength={80}
              placeholder="2.0 TSI"
              value={spec}
              onChange={(e) => setSpec(e.target.value)}
            />
          </div>
          {!editingPassport && <div className="form-cell">
            <label htmlFor="car-plate">{t("CarSheet.licensePlate")}</label>
            <input
              id="car-plate"
              disabled={locked || saving}
              type="text"
              maxLength={24}
              placeholder={t("CarSheet.a418MP777")}
              value={plate}
              onChange={(e) => setPlate(e.target.value)}
            />
          </div>}
        </div>
        <p className="sheet-section-note">{t("CarSheet.accountingCurrency")} · {currency}</p>
      </div>

      {error && <div className="sheet-error-box" role="alert">{error}</div>}
      {dirty && !locked && !editingPassport ? (
        <button
          type="submit"
          className="sheet-primary-btn"
          disabled={locked || saving || !name.trim() || pending}
        >
          {pending ? t("CarSheet.saving") : t("CarSheet.saveCarDetails")}
        </button>
      ) : null}
    </form>
  );
}
