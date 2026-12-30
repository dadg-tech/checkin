import { t } from "../lib/i18n.ts";
import { useId, useRef, useState, type ReactNode } from "react";
import { useBmwCatalogQuery } from "../lib/queries.ts";
import type { CreateCarRequest, SaveCarPassportRequest } from "@shared/types";
import { useModuleFeatures } from "../lib/module-features.ts";
import { bmwTypeCode, normalizeVin } from "../lib/vin.ts";
import { Icon } from "../ui/Icon.tsx";
import { CurrencyField } from "./CurrencyField.tsx";
import "./OnboardingSheet.css";
import { StsScan } from "./StsScan.tsx";
import "./VinLookup.css";

type Profile = NonNullable<SaveCarPassportRequest["profile"]>;

export function VinSuggestion({ vin, children, fallback }: {
  vin: string;
  children?: (profile: Profile) => ReactNode;
  fallback?: ReactNode;
}) {
  const { bmw } = useModuleFeatures();
  const code = bmw ? bmwTypeCode(vin) : null;
  // Cache only the shared, static module. The VIN never enters the query key or URL.
  const catalog = useBmwCatalogQuery(Boolean(code));
  if (!bmw) return fallback ?? null;
  const match = catalog.data?.lookupBMW(vin);
  if (!match) {
    if (!children || !normalizeVin(vin)) return null;
    const hint = !code ? t("VinLookup.vinLookupIsAvailableForBMWOnly") :
      catalog.isError ? t("VinLookup.couldNotLoadTheBMWCatalog") :
      catalog.isPending ? t("VinLookup.lookingUpTheModel") : t("VinLookup.codeCodeIsNotInTheBMWCatalog", { code: code });
    return (
      <>
        <span className="vin-note" role="status">{hint}</span>
        {(!code || !catalog.isPending) && fallback}
      </>
    );
  }

  const { name, chassis, engine } = match;
  const spec = engine ? `${chassis} · ${engine}` : chassis;
  return (
    <div className="vin-match">
      <div role="status">
        <strong>{name}</strong>
        <span>{t("VinLookup.chassis")} {chassis}{engine && t("VinLookup.engineEngine", { engine: engine })}</span>
      </div>
      {children?.({ name, spec })}
    </div>
  );
}

export function NewCarFields({ value, onChange, disabled }: {
  value: CreateCarRequest;
  onChange: (car: CreateCarRequest) => void;
  disabled: boolean;
}) {
  const { bmw } = useModuleFeatures();
  const [search, setSearch] = useState<string | null>(null);
  const inputId = useId();
  const nameRef = useRef<HTMLInputElement>(null);
  const vin = search && normalizeVin(search);

  function closeSearch() {
    setSearch(null);
    nameRef.current?.focus();
  }

  return (
    <>
      <div className="setup-field vin-model">
        <label htmlFor={`${inputId}-name`}>{t("VinLookup.newCarName")}</label>
        <input className="garage-name-input min-w-0 min-h-tap" ref={nameRef}
          id={`${inputId}-name`} placeholder={t("VinLookup.forExampleKiaRio")} value={value.name} maxLength={80}
          disabled={disabled} required onChange={(event) => onChange({ ...value, name: event.target.value })} />
      </div>
      <CurrencyField value={value.currency} disabled={disabled}
        onChange={currency => onChange({ ...value, currency })} />
      <details className="setup-optional">
        <summary className="disclosure-btn">{t("OnboardingSheet.optionalVehicleDetails")} <Icon name="next" size={16} /></summary>
        <div className="setup-optional-fields grid grid-cols-1 gap-3">
          <div className="vin-lookup">
            {value.vin ? (
              <div className="vin-selected">
                <span>{t("VinLookup.vinForVehicleDetails")}<strong>{value.vin}</strong></span>
                <button type="button" className="sheet-nav-btn" disabled={disabled}
                  onClick={() => onChange({ ...value, vin: undefined })}>{t("VinLookup.removeVIN")}</button>
              </div>
            ) : search === null ? (
              <button type="button" className="sheet-nav-btn vin-open" disabled={disabled}
                onClick={() => setSearch("")}>
                <Icon name="search" size={17} /> {bmw ? t("VinLookup.lookUpABMWByVIN") : t("VinLookup.addVIN")}
              </button>
            ) : (
              <>
                <div className="vin-heading">
                  <label htmlFor={inputId}>VIN</label>
                  <button type="button" className="sheet-nav-btn" disabled={disabled} onClick={closeSearch}>{t("VinLookup.cancel")}</button>
                </div>
                <input id={inputId} className="garage-name-input min-w-0 min-h-tap" value={search} placeholder={t("VinLookup.17Characters")}
                  autoFocus autoComplete="off" autoCapitalize="characters" autoCorrect="off" spellCheck={false}
                  disabled={disabled} aria-describedby={`${inputId}-hint`}
                  onKeyDown={(event) => { if (event.key === "Enter") event.preventDefault(); }}
                  onChange={(event) => setSearch(event.target.value)} />
                <span className="vin-note" id={`${inputId}-hint`}>
                  {vin ? (bmw ? t("VinLookup.lookupRunsOnYourDeviceCheckTheResult") : t("VinLookup.checkTheVIN")) :
                    t("VinLookup.enter17CharactersUsingDigitsAndLatinLetters")}
                </span>
                {vin && (
                  <VinSuggestion vin={vin} fallback={
                    <button type="button" className="sheet-nav-btn" disabled={disabled} onClick={() => {
                      onChange({ ...value, vin });
                      closeSearch();
                    }}>{t("VinLookup.addVINOnly")}</button>
                  }>{(profile) => (
                    <button type="button" className="sheet-nav-btn" disabled={disabled} onClick={() => {
                      onChange({ ...profile, vin, plate: value.plate, currency: value.currency });
                      closeSearch();
                    }}>{t("VinLookup.useTheseDetails")}</button>
                  )}</VinSuggestion>
                )}
              </>
            )}
          </div>
          {value.spec !== undefined && (
            <label className="vin-spec">{t("VinLookup.trim")}
              <input className="garage-name-input min-w-0 min-h-tap" value={value.spec} maxLength={80} disabled={disabled}
                onChange={(event) => onChange({ ...value, spec: event.target.value })} />
            </label>
          )}
          {value.plate !== undefined && (
            <label className="vin-spec">{t("VinLookup.licensePlate")}
              <input className="garage-name-input min-w-0 min-h-tap" value={value.plate} maxLength={24} disabled={disabled}
                onChange={(event) => onChange({ ...value, plate: event.target.value })} />
            </label>
          )}
          <StsScan value={value} disabled={disabled} onApply={({ name, vin, plate }) => {
            const sameCar = name === value.name && vin === (value.vin ?? "");
            onChange({
              ...value,
              name,
              vin: vin || undefined,
              plate: plate || undefined,
              spec: sameCar ? value.spec : undefined,
              coverCatalogId: sameCar ? value.coverCatalogId : undefined,
            });
            setSearch(null);
          }} />
        </div>
      </details>
    </>
  );
}
