import { Icon } from "../ui/Icon.tsx";
import { ledgerLabel } from "../lib/money.ts";
import { ReadingInput } from "./ReadingInput.tsx";
import { regional } from "../lib/regional.ts";
import { distanceLabel } from "../lib/money.ts";
import { t } from "../lib/i18n.ts";
import { useEffect, useId, useLayoutEffect, useRef, useState, type FormEvent } from "react";
import type {
  CarPassport,
  CarPassportItem,
  InsurancePolicy,
  InsurancePolicyInput,
  InsurancePolicyKind,
  SaveCarPassportRequest,
} from "@shared/types";
import { ApiError, getErrorMessage } from "../lib/api.ts";
import { formatKopecks, formatOdometerKm, kopecksToInputString, parseRublesToKopecks } from "../lib/money.ts";
import {
  useCarPassportQuery,
  useCreateInsurancePolicyMutation,
  useSaveCarPassportMutation,
  useUpdateInsurancePolicyMutation,
} from "../lib/queries.ts";
import { useModuleFeatures } from "../lib/module-features.ts";
import { VinSuggestion } from "./VinLookup.tsx";

const MAX_ITEMS = 12;
const MAX_INITIAL_ODOMETER_KM = 9_999_999;
const EXAMPLES = t("CarPassportSection.storeYourTireSizeOilGradeAndPolicy");
const POLICY_KINDS: { value: InsurancePolicyKind; label: string }[] = [
  { value: "osago", label: t("CarPassportSection.compulsoryLiabilityOSAGO") },
  { value: "kasko", label: t("CarPassportSection.comprehensiveKASKO") },
  { value: "other", label: t("CarPassportSection.other") },
];

function policyKindLabel(kind: InsurancePolicyKind) {
  return POLICY_KINDS.find((item) => item.value === kind)?.label ?? t("CarPassportSection.other");
}

type DraftRow = CarPassportItem & { id: number };
type PassportDraft = {
  vin: string;
  plate: string;
  engine: string;
  engineNumber: string;
  trim: string;
  color: string;
  productionDate: string;
  country: string;
  purchaseDate: string;
  purchasePrice: string;
  initialOdometer: string;
  receivedDate: string;
  items: DraftRow[];
  profile?: SaveCarPassportRequest["profile"];
};
type PolicyDraft = {
  id?: number;
  company: string;
  policyNumber: string;
  kind: InsurancePolicyKind;
  startDate: string;
  endDate: string;
  premium: string;
  notes: string;
};
type SaveError = { message: string; inputId?: string };
type CopyStatus = { label: string; message: string };

function parseInitialOdometer(input: string): number | null {
  const cleaned = input.trim().replace(/[\s\u00A0\u202F]+/g, "");
  if (!/^\d+$/.test(cleaned)) return null;
  const value = Number.parseInt(cleaned, 10);
  return Number.isSafeInteger(value) && value >= 0 && value <= MAX_INITIAL_ODOMETER_KM ? value : null;
}

function PassportRow({
  label,
  value,
  copyLabel,
  copyStatus,
  onCopy,
}: {
  label: string;
  value: string;
  copyLabel: string;
  copyStatus: CopyStatus | null;
  onCopy: (label: string, value: string) => void;
}) {
  return (
    <div className="passport-row grid relative wrap-anywhere">
      <dt>{label}</dt>
      <dd>
        <span>{value}</span>
        <div className="passport-note" role="status">
          {copyStatus?.label === copyLabel ? copyStatus.message : null}
        </div>
        <button
          type="button"
          className="passport-copy absolute grid place-items-center"
          aria-label={copyLabel}
          title={copyLabel}
          onClick={() => onCopy(copyLabel, value)}
        >
          <Icon name="copy" size={18} />
        </button>
      </dd>
    </div>
  );
}

export function CarPassportSection({ open, save, profileBusy, readOnly, profilePlate, onEditingChange, onPlateSaved, vinTarget }: {
  open: boolean;
  save: ReturnType<typeof useSaveCarPassportMutation>;
  profileBusy: boolean;
  readOnly: boolean;
  profilePlate?: string;
  onEditingChange?: (editing: boolean) => void;
  onPlateSaved?: (plate: string) => void;
  vinTarget?: (element: HTMLButtonElement | HTMLInputElement | null) => void;
}) {
  const { bmw } = useModuleFeatures();
  const passport = useCarPassportQuery(open);
  const createPolicy = useCreateInsurancePolicyMutation();
  const updatePolicy = useUpdateInsurancePolicyMutation();
  const [draft, setDraft] = useState<PassportDraft | null>(null);
  const [saveError, setSaveError] = useState<SaveError | null>(null);
  const [copyStatus, setCopyStatus] = useState<CopyStatus | null>(null);
  const [saveNotice, setSaveNotice] = useState("");
  const [policyDraft, setPolicyDraft] = useState<PolicyDraft | null>(null);
  const [policyError, setPolicyError] = useState<string | null>(null);
  const nextRowId = useRef(0);
  const pendingFocus = useRef<string | null>(null);
  const baseId = useId();
  const titleId = `${baseId}-title`;
  const vinId = `${baseId}-vin`;
  const editId = `${baseId}-edit`;
  const addId = `${baseId}-add`;
  const errorId = `${baseId}-error`;
  const vinHintId = `${baseId}-vin-hint`;
  const rowsHintId = `${baseId}-rows-hint`;
  const policyErrorId = `${baseId}-policy-error`;

  const fieldIds = {
    plate: `${baseId}-plate`,
    engine: `${baseId}-engine`,
    engineNumber: `${baseId}-engine-number`,
    trim: `${baseId}-trim`,
    color: `${baseId}-color`,
    productionDate: `${baseId}-production-date`,
    country: `${baseId}-country`,
    purchaseDate: `${baseId}-purchase-date`,
    purchasePrice: `${baseId}-purchase-price`,
    initialOdometer: `${baseId}-initial-odometer`,
    receivedDate: `${baseId}-received-date`,
  };

  useEffect(() => {
    if (profileBusy) {
      setDraft((current) => current?.profile ? { ...current, profile: undefined } : current);
    }
  }, [profileBusy]);

  useLayoutEffect(() => {
    if (pendingFocus.current !== null) {
      const target = document.getElementById(pendingFocus.current);
      target?.focus();
      if (vinTarget && pendingFocus.current === vinId) target?.scrollIntoView({ block: "start" });
      pendingFocus.current = null;
    }
  });

  function rowInputId(rowId: number, field: keyof CarPassportItem) {
    return `${baseId}-${rowId}-${field}`;
  }

  function updateDraft(next: PassportDraft | null) {
    setSaveError(null);
    setDraft(next);
  }

  function startEditing(snapshot: CarPassport) {
    onEditingChange?.(true);
    pendingFocus.current = vinId;
    setCopyStatus(null);
    setSaveNotice("");
    setPolicyDraft(null);
    setPolicyError(null);
    updateDraft({
      vin: snapshot.vin,
      plate: profilePlate ?? snapshot.plate,
      engine: snapshot.engine,
      engineNumber: snapshot.engineNumber,
      trim: snapshot.trim,
      color: snapshot.color,
      productionDate: snapshot.productionDate,
      country: snapshot.country,
      purchaseDate: snapshot.ownership.purchaseDate,
      purchasePrice: snapshot.ownership.purchasePriceKopecks !== null ? kopecksToInputString(snapshot.ownership.purchasePriceKopecks) : "",
      initialOdometer: snapshot.ownership.initialOdometerKm !== null ? String(snapshot.ownership.initialOdometerKm) : "",
      receivedDate: snapshot.ownership.receivedDate,
      items: snapshot.items.map((item) => ({ ...item, id: nextRowId.current++ })),
    });
  }

  function stopEditing() {
    onEditingChange?.(false);
    pendingFocus.current = editId;
    updateDraft(null);
  }

  function addRow(current: PassportDraft) {
    const id = nextRowId.current++;
    pendingFocus.current = rowInputId(id, "key");
    updateDraft({ ...current, items: [...current.items, { id, key: "", value: "" }] });
  }

  function removeRow(current: PassportDraft, index: number) {
    const neighbor = current.items[index + 1] ?? current.items[index - 1];
    pendingFocus.current = neighbor ? rowInputId(neighbor.id, "key") : addId;
    updateDraft({ ...current, items: current.items.filter((_, i) => i !== index) });
  }

  function changeRow(current: PassportDraft, rowId: number, field: keyof CarPassportItem, value: string) {
    const items = current.items.map((row) => (row.id === rowId ? { ...row, [field]: value } : row));
    updateDraft({ ...current, items });
  }

  async function copyValue(label: string, value: string) {
    setSaveNotice("");
    setCopyStatus(null);
    try {
      await navigator.clipboard.writeText(value);
      setCopyStatus({ label, message: t("CarPassportSection.copied") });
    } catch {
      setCopyStatus({ label, message: t("CarPassportSection.couldNotCopySelectTheValueAndCopy") });
    }
  }

  async function submit(event: FormEvent<HTMLFormElement>, current: PassportDraft) {
    event.preventDefault();
    if (save.isPending || readOnly) return;
    if (current.profile && profileBusy) {
      pendingFocus.current = errorId;
      setSaveError({ message: t("CarPassportSection.saveYourProfileChangesFirstOrCancelAutofill") });
      return;
    }
    let purchasePriceKopecks: number | null = null;
    if (current.purchasePrice.trim() !== "") {
      purchasePriceKopecks = parseRublesToKopecks(current.purchasePrice);
      if (purchasePriceKopecks === null) {
        pendingFocus.current = fieldIds.purchasePrice;
        setSaveError({ message: ledgerLabel(t("CarPassportSection.enterThePurchasePriceInRublesForExample")), inputId: fieldIds.purchasePrice });
        return;
      }
    }
    let initialOdometerKm: number | null = null;
    if (current.initialOdometer.trim() !== "") {
      initialOdometerKm = parseInitialOdometer(current.initialOdometer);
      if (initialOdometerKm === null) {
        pendingFocus.current = fieldIds.initialOdometer;
        setSaveError({ message: t("CarPassportSection.enterAnInitialOdometerReadingFrom0To"), inputId: fieldIds.initialOdometer });
        return;
      }
    }
    setSaveError(null);
    try {
      const saved = await save.mutateAsync({
        vin: current.vin,
        profile: current.profile,
        plate: current.plate,
        engine: current.engine,
        engineNumber: current.engineNumber,
        trim: current.trim,
        color: current.color,
        productionDate: current.productionDate,
        country: current.country,
        ownership: {
          purchaseDate: current.purchaseDate,
          purchasePriceKopecks,
          initialOdometerKm,
          receivedDate: current.receivedDate,
        },
        items: current.items.map(({ key, value }) => ({ key, value })),
      });
      onPlateSaved?.(saved.plate);
      stopEditing();
      setSaveNotice(current.profile ? t("CarPassportSection.passportAndProfileSaved") : t("CarPassportSection.passportSaved"));
    } catch (error) {
      const field = error instanceof ApiError ? error.field : undefined;
      let inputId: string | undefined;
      if (field === "vin") {
        inputId = vinId;
      } else if (field && field in fieldIds) {
        inputId = fieldIds[field as keyof typeof fieldIds];
      } else if (field?.startsWith("ownership.")) {
        const key = field.slice("ownership.".length);
        if (key in fieldIds) inputId = fieldIds[key as keyof typeof fieldIds];
      } else {
        const match = field?.match(/^items\[(\d+)\]\.(key|value)$/);
        const row = match && current.items[Number(match[1])];
        if (row && match) inputId = rowInputId(row.id, match[2] === "key" ? "key" : "value");
      }
      pendingFocus.current = inputId ?? errorId;
      setSaveError({ message: getErrorMessage(error), inputId });
    }
  }

  function startPolicy(policy?: InsurancePolicy) {
    setSaveNotice("");
    setPolicyError(null);
    setPolicyDraft(policy ? {
      id: policy.id,
      company: policy.company,
      policyNumber: policy.policyNumber,
      kind: policy.kind,
      startDate: policy.startDate,
      endDate: policy.endDate,
      premium: policy.premiumKopecks !== null ? kopecksToInputString(policy.premiumKopecks) : "",
      notes: policy.notes,
    } : {
      company: "",
      policyNumber: "",
      kind: "osago",
      startDate: "",
      endDate: "",
      premium: "",
      notes: "",
    });
  }

  async function submitPolicy(event: FormEvent<HTMLFormElement>, current: PolicyDraft) {
    event.preventDefault();
    if (readOnly || createPolicy.isPending || updatePolicy.isPending) return;
    let premiumKopecks: number | null = null;
    if (current.premium.trim() !== "") {
      premiumKopecks = parseRublesToKopecks(current.premium);
      if (premiumKopecks === null) {
        setPolicyError(ledgerLabel(t("CarPassportSection.enterThePolicyPremiumInRublesForExample")));
        return;
      }
    }
    const body: InsurancePolicyInput = {
      company: current.company,
      policyNumber: current.policyNumber,
      kind: current.kind,
      startDate: current.startDate,
      endDate: current.endDate,
      premiumKopecks,
      notes: current.notes,
    };
    try {
      if (current.id) {
        await updatePolicy.mutateAsync({ id: current.id, body });
        setSaveNotice(t("CarPassportSection.policyUpdated"));
      } else {
        await createPolicy.mutateAsync(body);
        setSaveNotice(t("CarPassportSection.policyAdded"));
      }
      setPolicyDraft(null);
      setPolicyError(null);
    } catch (error) {
      setPolicyError(getErrorMessage(error));
    }
  }

  function renderError(inputId?: string) {
    return saveError && saveError.inputId === inputId ? (
      <p className="passport-error" id={errorId} role="alert" tabIndex={inputId ? undefined : -1}>
        {saveError.message}
      </p>
    ) : null;
  }

  function fieldAttributes(id: string, hintId?: string) {
    const invalid = saveError?.inputId === id;
    return {
      id,
      readOnly: save.isPending,
      "aria-invalid": invalid || undefined,
      "aria-describedby": invalid ? (hintId ? `${errorId} ${hintId}` : errorId) : hintId,
    };
  }

  function draftField(label: string, key: keyof PassportDraft, inputId: string, options?: {
    placeholder?: string;
    hintId?: string;
    inputMode?: "decimal" | "numeric";
    autoComplete?: string;
  }) {
    return (
      <div className="passport-field">
        <label htmlFor={inputId}>{label}</label>
        {key === "initialOdometer" ? <ReadingInput unit={regional.distance}
          {...fieldAttributes(inputId, options?.hintId)}
          name={key}
          value={draft?.initialOdometer ?? ""}
          onReading={reading => draft && updateDraft({ ...draft, initialOdometer: reading })}
        /> : <input
          {...fieldAttributes(inputId, options?.hintId)}
          name={key}
          value={draft?.[key] as string ?? ""}
          placeholder={options?.placeholder}
          inputMode={options?.inputMode}
          autoComplete={options?.autoComplete ?? "off"}
          onChange={(event) => draft && updateDraft({ ...draft, [key]: event.target.value })}
        />}
        {renderError(inputId)}
      </div>
    );
  }

  const snapshot = passport.data;
  const policyBusy = createPolicy.isPending || updatePolicy.isPending;
  const hasPassportData = Boolean(snapshot && (
    snapshot.vin || snapshot.plate || snapshot.engine || snapshot.engineNumber || snapshot.trim ||
    snapshot.color || snapshot.productionDate || snapshot.country ||
    snapshot.ownership.purchaseDate || snapshot.ownership.purchasePriceKopecks !== null ||
    snapshot.ownership.initialOdometerKm !== null || snapshot.ownership.receivedDate ||
    snapshot.insurancePolicies.length > 0 || snapshot.items.length > 0
  ));

  return (
    <section className="car-passport" aria-labelledby={titleId}>
      <h3 id={titleId} className="form-group-label">{t("CarPassportSection.vehiclePassport")}</h3>
      {draft && !readOnly ? (
        <form className="form-group passport-form" onSubmit={(event) => void submit(event, draft)}>
          <div className="passport-field">
            <label htmlFor={vinId}>VIN</label>
            <input
              {...fieldAttributes(vinId, vinHintId)}
              name="vin"
              ref={vinTarget}
              value={draft.vin}
              autoComplete="off"
              autoCapitalize="characters"
              autoCorrect="off"
              spellCheck={false}
              onChange={(event) => updateDraft({ ...draft, vin: event.target.value, profile: undefined })}
            />
            {renderError(vinId)}
            <p id={vinHintId} className="passport-note">{t("CarPassportSection.17CharactersExcludingIOAndQ")}{bmw && t("CarPassportSection.weCanSuggestTheModelForBMWs")}{t("CarPassportSection.clearTheFieldToRemoveTheVIN")}</p>
            <VinSuggestion vin={draft.vin}>{(profile) => (
              draft.profile ? (
                <>
                  <span>{t("CarPassportSection.savingThePassportWillUpdateTheModelAnd")}</span>
                  <button type="button" className="sheet-nav-btn" disabled={save.isPending}
                    onClick={() => updateDraft({ ...draft, profile: undefined })}>{t("CarPassportSection.cancelAutofill")}</button>
                </>
              ) : profileBusy ? (
                <span>{t("CarPassportSection.saveYourVehicleProfileChangesFirst")}</span>
              ) : (
                <button type="button" className="sheet-nav-btn" disabled={save.isPending}
                  onClick={() => updateDraft({ ...draft, profile })}>{t("CarPassportSection.updateModelAndVersion")}</button>
              )
            )}</VinSuggestion>
          </div>
          {draftField(t("CarPassportSection.licensePlate"), "plate", fieldIds.plate)}
          {draftField(t("CarPassportSection.engine"), "engine", fieldIds.engine)}
          {draftField(t("CarPassportSection.engineNumber"), "engineNumber", fieldIds.engineNumber)}
          {draftField(t("CarPassportSection.trim"), "trim", fieldIds.trim)}
          {draftField(t("CarPassportSection.color"), "color", fieldIds.color)}
          {draftField(t("CarPassportSection.productionDate"), "productionDate", fieldIds.productionDate, { placeholder: t("CarPassportSection.yyyyMMDD") })}
          {draftField(t("CarPassportSection.countryOfOrigin"), "country", fieldIds.country)}
          {draftField(t("CarPassportSection.purchaseDate"), "purchaseDate", fieldIds.purchaseDate, { placeholder: t("CarPassportSection.yyyyMMDD") })}
          {draftField(ledgerLabel(t("CarPassportSection.purchasePrice")), "purchasePrice", fieldIds.purchasePrice, { inputMode: "decimal", placeholder: t("CarPassportSection.forExample2500000") })}
          {draftField(distanceLabel(t("CarPassportSection.initialOdometerReadingKm")), "initialOdometer", fieldIds.initialOdometer, { inputMode: "numeric" })}
          {draftField(t("CarPassportSection.dateReceived"), "receivedDate", fieldIds.receivedDate, { placeholder: t("CarPassportSection.yyyyMMDD") })}
          <p id={rowsHintId} className="passport-note">
            {t("CarPassportSection.upToMAXITEMSRowsNamesCanHave", { MAX_ITEMS: MAX_ITEMS })} {EXAMPLES}
          </p>
          {draft.items.map((row, index) => {
            const number = index + 1;
            const keyId = rowInputId(row.id, "key");
            const valueId = rowInputId(row.id, "value");
            return (
              <div className="passport-edit-row grid gap-2" key={row.id}>
                <div className="passport-field">
                  <label htmlFor={keyId}>{t("CarPassportSection.name")}{number}</label>
                  <input
                    {...fieldAttributes(keyId)}
                    name={`items[${index}].key`}
                    value={row.key}
                    onChange={(event) => changeRow(draft, row.id, "key", event.target.value)}
                  />
                  {renderError(keyId)}
                </div>
                <div className="passport-field">
                  <label htmlFor={valueId}>{t("CarPassportSection.value")}{number}</label>
                  <input
                    {...fieldAttributes(valueId)}
                    name={`items[${index}].value`}
                    value={row.value}
                    onChange={(event) => changeRow(draft, row.id, "value", event.target.value)}
                  />
                  {renderError(valueId)}
                </div>
                <button
                  type="button"
                  className="inline-danger-btn"
                  aria-label={t("CarPassportSection.deleteRowNumber", { number: number })}
                  disabled={save.isPending}
                  onClick={() => removeRow(draft, index)}
                >
                  {t("CarPassportSection.delete")}
                </button>
              </div>
            );
          })}
          <button
            id={addId}
            type="button"
            className="pwa-install-row passport-action"
            aria-describedby={rowsHintId}
            disabled={save.isPending || draft.items.length >= MAX_ITEMS}
            onClick={() => addRow(draft)}
          >
            {t("CarPassportSection.addRow")}
          </button>
          {renderError()}
          <div className="passport-form-actions flex flex-wrap gap-2">
            <button type="button" className="pwa-install-row passport-action" disabled={save.isPending} onClick={stopEditing}>
              {t("CarPassportSection.cancel")}
            </button>
            <button type="submit" className="sheet-primary-btn" aria-disabled={save.isPending}>
              {save.isPending ? t("CarPassportSection.saving") : t("CarPassportSection.savePassport")}
            </button>
          </div>
        </form>
      ) : (
        <div className="form-group">
          {snapshot ? (
            <>
              <button
                id={editId}
                ref={policyDraft || readOnly ? undefined : vinTarget}
                type="button"
                className="pwa-install-row passport-action"
                disabled={readOnly || !!policyDraft}
                onClick={() => startEditing(snapshot)}
              >
                {hasPassportData ? t("CarPassportSection.editPassport") : t("CarPassportSection.fillInPassport")}
              </button>
              {hasPassportData ? (
                <dl className="passport-values">
                  {snapshot.vin ? (
                    <PassportRow label="VIN" value={snapshot.vin} copyLabel={t("CarPassportSection.copyVIN")} copyStatus={copyStatus} onCopy={copyValue} />
                  ) : null}
                  {snapshot.plate ? <PassportRow label={t("CarPassportSection.licensePlate")} value={snapshot.plate} copyLabel={t("CarPassportSection.copyLicensePlate")} copyStatus={copyStatus} onCopy={copyValue} /> : null}
                  {snapshot.engine ? <PassportRow label={t("CarPassportSection.engine")} value={snapshot.engine} copyLabel={t("CarPassportSection.copyEngine")} copyStatus={copyStatus} onCopy={copyValue} /> : null}
                  {snapshot.engineNumber ? <PassportRow label={t("CarPassportSection.engineNumber")} value={snapshot.engineNumber} copyLabel={t("CarPassportSection.copyEngineNumber")} copyStatus={copyStatus} onCopy={copyValue} /> : null}
                  {snapshot.trim ? <PassportRow label={t("CarPassportSection.trim")} value={snapshot.trim} copyLabel={t("CarPassportSection.copyTrim")} copyStatus={copyStatus} onCopy={copyValue} /> : null}
                  {snapshot.color ? <PassportRow label={t("CarPassportSection.color")} value={snapshot.color} copyLabel={t("CarPassportSection.copyColor")} copyStatus={copyStatus} onCopy={copyValue} /> : null}
                  {snapshot.productionDate ? <PassportRow label={t("CarPassportSection.productionDate")} value={snapshot.productionDate} copyLabel={t("CarPassportSection.copyProductionDate")} copyStatus={copyStatus} onCopy={copyValue} /> : null}
                  {snapshot.country ? <PassportRow label={t("CarPassportSection.countryOfOrigin")} value={snapshot.country} copyLabel={t("CarPassportSection.copyCountryOfOrigin")} copyStatus={copyStatus} onCopy={copyValue} /> : null}
                  {snapshot.ownership.purchaseDate ? <PassportRow label={t("CarPassportSection.purchaseDate")} value={snapshot.ownership.purchaseDate} copyLabel={t("CarPassportSection.copyPurchaseDate")} copyStatus={copyStatus} onCopy={copyValue} /> : null}
                  {snapshot.ownership.purchasePriceKopecks !== null ? (
                    <PassportRow label={t("CarPassportSection.purchasePrice2")} value={formatKopecks(snapshot.ownership.purchasePriceKopecks)} copyLabel={t("CarPassportSection.copyPurchasePrice")} copyStatus={copyStatus} onCopy={copyValue} />
                  ) : null}
                  {snapshot.ownership.initialOdometerKm !== null ? (
                    <PassportRow label={t("CarPassportSection.initialOdometerReading")} value={formatOdometerKm(snapshot.ownership.initialOdometerKm)} copyLabel={t("CarPassportSection.copyInitialOdometerReading")} copyStatus={copyStatus} onCopy={copyValue} />
                  ) : null}
                  {snapshot.ownership.receivedDate ? <PassportRow label={t("CarPassportSection.dateReceived")} value={snapshot.ownership.receivedDate} copyLabel={t("CarPassportSection.copyDateReceived")} copyStatus={copyStatus} onCopy={copyValue} /> : null}
                  {snapshot.insurancePolicies.map((policy) => {
                    const value = [policy.company, policy.policyNumber, `${policy.startDate}–${policy.endDate}`,
                      policy.premiumKopecks !== null ? formatKopecks(policy.premiumKopecks) : "", policy.notes].filter(Boolean).join(" · ");
                    return (
                      <PassportRow key={policy.id} label={t("CarPassportSection.insurancePolicyPolicyKindLabel", { policyKindLabel: policyKindLabel(policy.kind) })}
                        value={value} copyLabel={t("CarPassportSection.copyInsurancePolicyPolicyKindLabel", { policyKindLabel: policyKindLabel(policy.kind) })} copyStatus={copyStatus} onCopy={copyValue} />
                    );
                  })}
                  {snapshot.items.map(({ key, value }) => (
                    <PassportRow key={key} label={key} value={value} copyLabel={t("CarPassportSection.copyKey", { key: key })} copyStatus={copyStatus} onCopy={copyValue} />
                  ))}
                </dl>
              ) : (
                <div className="passport-empty">
                  <p>{t("CarPassportSection.thePassportIsEmpty")}</p>
                  <p className="passport-note">{t("CarPassportSection.storeYourVINTireSizeOilGradeAnd")}</p>
                </div>
              )}
              {snapshot.vin && <VinSuggestion vin={snapshot.vin} />}
              {!readOnly && snapshot.insurancePolicies.map((policy) => (
                <button key={`edit-policy-${policy.id}`} type="button" className="pwa-install-row passport-action"
                  disabled={policyBusy} onClick={() => startPolicy(policy)}>
                  {t("CarPassportSection.editPolicy")}{policyKindLabel(policy.kind)}
                </button>
              ))}
              {!readOnly && !policyDraft && (
                <button type="button" className="pwa-install-row passport-action" disabled={policyBusy}
                  onClick={() => startPolicy()}>{t("CarPassportSection.addPolicy")}</button>
              )}
              {policyDraft && !readOnly && (
                <form className="passport-form" onSubmit={(event) => void submitPolicy(event, policyDraft)}>
                  <h4 className="form-group-label">{policyDraft.id ? t("CarPassportSection.editPolicy2") : t("CarPassportSection.newPolicy")}</h4>
                  <div className="passport-field">
                    <label htmlFor={`${baseId}-policy-company`}>{t("CarPassportSection.insurer")}</label>
                    <input id={`${baseId}-policy-company`} value={policyDraft.company} maxLength={120}
                      onChange={(event) => setPolicyDraft({ ...policyDraft, company: event.target.value })} />
                  </div>
                  <div className="passport-field">
                    <label htmlFor={`${baseId}-policy-number`}>{t("CarPassportSection.policyNumber")}</label>
                    <input id={`${baseId}-policy-number`} value={policyDraft.policyNumber} maxLength={80}
                      onChange={(event) => setPolicyDraft({ ...policyDraft, policyNumber: event.target.value })} />
                  </div>
                  <div className="passport-field">
                    <label htmlFor={`${baseId}-policy-kind`}>{t("CarPassportSection.policyType")}</label>
                    <select id={`${baseId}-policy-kind`} value={policyDraft.kind}
                      onChange={(event) => setPolicyDraft({ ...policyDraft, kind: event.target.value as InsurancePolicyKind })}>
                      {POLICY_KINDS.map((item) => <option key={item.value} value={item.value}>{item.label}</option>)}
                    </select>
                  </div>
                  <div className="passport-field">
                    <label htmlFor={`${baseId}-policy-start`}>{t("CarPassportSection.startDate")}</label>
                    <input id={`${baseId}-policy-start`} value={policyDraft.startDate} placeholder={t("CarPassportSection.yyyyMMDD")}
                      onChange={(event) => setPolicyDraft({ ...policyDraft, startDate: event.target.value })} />
                  </div>
                  <div className="passport-field">
                    <label htmlFor={`${baseId}-policy-end`}>{t("CarPassportSection.endDate")}</label>
                    <input id={`${baseId}-policy-end`} value={policyDraft.endDate} placeholder={t("CarPassportSection.yyyyMMDD")}
                      onChange={(event) => setPolicyDraft({ ...policyDraft, endDate: event.target.value })} />
                  </div>
                  <div className="passport-field">
                    <label htmlFor={`${baseId}-policy-premium`}>{ledgerLabel(t("CarPassportSection.policyPremium"))}</label>
                    <input id={`${baseId}-policy-premium`} inputMode="decimal" value={policyDraft.premium}
                      onChange={(event) => setPolicyDraft({ ...policyDraft, premium: event.target.value })} />
                  </div>
                  <div className="passport-field">
                    <label htmlFor={`${baseId}-policy-notes`}>{t("CarPassportSection.notes")}</label>
                    <input id={`${baseId}-policy-notes`} value={policyDraft.notes} maxLength={500}
                      onChange={(event) => setPolicyDraft({ ...policyDraft, notes: event.target.value })} />
                  </div>
                  {policyError && <p className="passport-error" id={policyErrorId} role="alert">{policyError}</p>}
                  <div className="passport-form-actions flex flex-wrap gap-2">
                    <button type="button" className="pwa-install-row passport-action" disabled={policyBusy}
                      onClick={() => { setPolicyDraft(null); setPolicyError(null); }}>{t("CarPassportSection.cancel")}</button>
                    <button type="submit" className="sheet-primary-btn" aria-disabled={policyBusy}>
                      {policyBusy ? t("CarPassportSection.saving") : t("CarPassportSection.savePolicy")}
                    </button>
                  </div>
                </form>
              )}
            </>
          ) : null}
          {passport.isError ? (
            <>
              <p className="pwa-hint-cell" role="status">
                {snapshot ? t("CarPassportSection.couldNotRefreshThePassportShowingTheLast") : t("CarPassportSection.couldNotLoadThePassport")}
              </p>
              <button
                type="button"
                className="pwa-install-row passport-action"
                disabled={passport.isFetching}
                onClick={() => void passport.refetch()}
              >
                {t("CarPassportSection.retryLoading")}
              </button>
            </>
          ) : snapshot ? null : (
            <p className="pwa-hint-cell" role="status">{t("CarPassportSection.loadingPassport")}</p>
          )}
        </div>
      )}
      <p className="sheet-section-note" role="status">{saveNotice}</p>
    </section>
  );
}
