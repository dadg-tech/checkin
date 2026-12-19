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
const EXAMPLES = "Здесь можно хранить размер шин, марку масла и номер полиса.";
const POLICY_KINDS: { value: InsurancePolicyKind; label: string }[] = [
  { value: "osago", label: "ОСАГО" },
  { value: "kasko", label: "КАСКО" },
  { value: "other", label: "Другое" },
];

function policyKindLabel(kind: InsurancePolicyKind) {
  return POLICY_KINDS.find((item) => item.value === kind)?.label ?? "Другое";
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
    <div className="passport-row">
      <dt>{label}</dt>
      <dd>
        <span>{value}</span>
        <div className="passport-note" role="status">
          {copyStatus?.label === copyLabel ? copyStatus.message : null}
        </div>
        <button
          type="button"
          className="passport-copy"
          aria-label={copyLabel}
          title={copyLabel}
          onClick={() => onCopy(copyLabel, value)}
        >
          <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="1.75" aria-hidden="true">
            <rect x="8" y="8" width="12" height="12" rx="2" />
            <path d="M16 8V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h2" />
          </svg>
        </button>
      </dd>
    </div>
  );
}

export function CarPassportSection({ open, save, profileBusy, readOnly }: {
  open: boolean;
  save: ReturnType<typeof useSaveCarPassportMutation>;
  profileBusy: boolean;
  readOnly: boolean;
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
      document.getElementById(pendingFocus.current)?.focus();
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
    pendingFocus.current = vinId;
    setCopyStatus(null);
    setSaveNotice("");
    setPolicyDraft(null);
    setPolicyError(null);
    updateDraft({
      vin: snapshot.vin,
      plate: snapshot.plate,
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
      setCopyStatus({ label, message: "Скопировано" });
    } catch {
      setCopyStatus({ label, message: "Не удалось скопировать. Выделите значение и скопируйте вручную." });
    }
  }

  async function submit(event: FormEvent<HTMLFormElement>, current: PassportDraft) {
    event.preventDefault();
    if (save.isPending || readOnly) return;
    if (current.profile && profileBusy) {
      pendingFocus.current = errorId;
      setSaveError({ message: "Сначала сохраните свои изменения в профиле или отмените подстановку." });
      return;
    }
    let purchasePriceKopecks: number | null = null;
    if (current.purchasePrice.trim() !== "") {
      purchasePriceKopecks = parseRublesToKopecks(current.purchasePrice);
      if (purchasePriceKopecks === null) {
        pendingFocus.current = fieldIds.purchasePrice;
        setSaveError({ message: "Укажите стоимость покупки в рублях, например 2500000.", inputId: fieldIds.purchasePrice });
        return;
      }
    }
    let initialOdometerKm: number | null = null;
    if (current.initialOdometer.trim() !== "") {
      initialOdometerKm = parseInitialOdometer(current.initialOdometer);
      if (initialOdometerKm === null) {
        pendingFocus.current = fieldIds.initialOdometer;
        setSaveError({ message: "Укажите начальный пробег от 0 до 9 999 999 км.", inputId: fieldIds.initialOdometer });
        return;
      }
    }
    setSaveError(null);
    try {
      await save.mutateAsync({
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
      stopEditing();
      setSaveNotice(current.profile ? "Паспорт и профиль сохранены" : "Паспорт сохранён");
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
        setPolicyError("Укажите стоимость полиса в рублях, например 12000.");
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
        setSaveNotice("Полис обновлён");
      } else {
        await createPolicy.mutateAsync(body);
        setSaveNotice("Полис добавлен");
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
        <input
          {...fieldAttributes(inputId, options?.hintId)}
          name={key}
          value={draft?.[key] as string ?? ""}
          placeholder={options?.placeholder}
          inputMode={options?.inputMode}
          autoComplete={options?.autoComplete ?? "off"}
          onChange={(event) => draft && updateDraft({ ...draft, [key]: event.target.value })}
        />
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
      <h3 id={titleId} className="form-group-label">Паспорт машины</h3>
      {draft && !readOnly ? (
        <form className="form-group passport-form" onSubmit={(event) => void submit(event, draft)}>
          <div className="passport-field">
            <label htmlFor={vinId}>VIN</label>
            <input
              {...fieldAttributes(vinId, vinHintId)}
              name="vin"
              value={draft.vin}
              autoComplete="off"
              autoCapitalize="characters"
              autoCorrect="off"
              spellCheck={false}
              onChange={(event) => updateDraft({ ...draft, vin: event.target.value, profile: undefined })}
            />
            {renderError(vinId)}
            <p id={vinHintId} className="passport-note">17 символов без I, O и Q. {bmw && "Для BMW подскажем модель. "}Пустое поле удалит VIN.</p>
            <VinSuggestion vin={draft.vin}>{(profile) => (
              draft.profile ? (
                <>
                  <span>Модель и версия в профиле изменятся при сохранении паспорта.</span>
                  <button type="button" className="sheet-nav-btn" disabled={save.isPending}
                    onClick={() => updateDraft({ ...draft, profile: undefined })}>Отменить подстановку</button>
                </>
              ) : profileBusy ? (
                <span>Сначала сохраните изменения в профиле машины.</span>
              ) : (
                <button type="button" className="sheet-nav-btn" disabled={save.isPending}
                  onClick={() => updateDraft({ ...draft, profile })}>Обновить модель и версию</button>
              )
            )}</VinSuggestion>
          </div>
          {draftField("Госномер", "plate", fieldIds.plate)}
          {draftField("Двигатель", "engine", fieldIds.engine)}
          {draftField("Номер двигателя", "engineNumber", fieldIds.engineNumber)}
          {draftField("Комплектация", "trim", fieldIds.trim)}
          {draftField("Цвет", "color", fieldIds.color)}
          {draftField("Дата производства", "productionDate", fieldIds.productionDate, { placeholder: "ГГГГ-ММ-ДД" })}
          {draftField("Страна происхождения", "country", fieldIds.country)}
          {draftField("Дата покупки", "purchaseDate", fieldIds.purchaseDate, { placeholder: "ГГГГ-ММ-ДД" })}
          {draftField("Стоимость покупки, ₽", "purchasePrice", fieldIds.purchasePrice, { inputMode: "decimal", placeholder: "Например, 2500000" })}
          {draftField("Начальный пробег, км", "initialOdometer", fieldIds.initialOdometer, { inputMode: "numeric" })}
          {draftField("Дата получения", "receivedDate", fieldIds.receivedDate, { placeholder: "ГГГГ-ММ-ДД" })}
          <p id={rowsHintId} className="passport-note">До {MAX_ITEMS} строк. Название до 40 символов, значение до 120. {EXAMPLES}</p>
          {draft.items.map((row, index) => {
            const number = index + 1;
            const keyId = rowInputId(row.id, "key");
            const valueId = rowInputId(row.id, "value");
            return (
              <div className="passport-edit-row" key={row.id}>
                <div className="passport-field">
                  <label htmlFor={keyId}>Название {number}</label>
                  <input
                    {...fieldAttributes(keyId)}
                    name={`items[${index}].key`}
                    value={row.key}
                    onChange={(event) => changeRow(draft, row.id, "key", event.target.value)}
                  />
                  {renderError(keyId)}
                </div>
                <div className="passport-field">
                  <label htmlFor={valueId}>Значение {number}</label>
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
                  aria-label={`Удалить строку ${number}`}
                  disabled={save.isPending}
                  onClick={() => removeRow(draft, index)}
                >
                  Удалить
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
            Добавить строку
          </button>
          {renderError()}
          <div className="passport-form-actions">
            <button type="button" className="pwa-install-row passport-action" disabled={save.isPending} onClick={stopEditing}>
              Отмена
            </button>
            <button type="submit" className="sheet-primary-btn" aria-disabled={save.isPending}>
              {save.isPending ? "Сохраняем…" : "Сохранить паспорт"}
            </button>
          </div>
        </form>
      ) : (
        <div className="form-group">
          {snapshot ? (
            <>
              {hasPassportData ? (
                <dl className="passport-values">
                  {snapshot.vin ? (
                    <PassportRow label="VIN" value={snapshot.vin} copyLabel="Копировать VIN" copyStatus={copyStatus} onCopy={copyValue} />
                  ) : null}
                  {snapshot.plate ? <PassportRow label="Госномер" value={snapshot.plate} copyLabel="Копировать: Госномер" copyStatus={copyStatus} onCopy={copyValue} /> : null}
                  {snapshot.engine ? <PassportRow label="Двигатель" value={snapshot.engine} copyLabel="Копировать: Двигатель" copyStatus={copyStatus} onCopy={copyValue} /> : null}
                  {snapshot.engineNumber ? <PassportRow label="Номер двигателя" value={snapshot.engineNumber} copyLabel="Копировать: Номер двигателя" copyStatus={copyStatus} onCopy={copyValue} /> : null}
                  {snapshot.trim ? <PassportRow label="Комплектация" value={snapshot.trim} copyLabel="Копировать: Комплектация" copyStatus={copyStatus} onCopy={copyValue} /> : null}
                  {snapshot.color ? <PassportRow label="Цвет" value={snapshot.color} copyLabel="Копировать: Цвет" copyStatus={copyStatus} onCopy={copyValue} /> : null}
                  {snapshot.productionDate ? <PassportRow label="Дата производства" value={snapshot.productionDate} copyLabel="Копировать: Дата производства" copyStatus={copyStatus} onCopy={copyValue} /> : null}
                  {snapshot.country ? <PassportRow label="Страна происхождения" value={snapshot.country} copyLabel="Копировать: Страна происхождения" copyStatus={copyStatus} onCopy={copyValue} /> : null}
                  {snapshot.ownership.purchaseDate ? <PassportRow label="Дата покупки" value={snapshot.ownership.purchaseDate} copyLabel="Копировать: Дата покупки" copyStatus={copyStatus} onCopy={copyValue} /> : null}
                  {snapshot.ownership.purchasePriceKopecks !== null ? (
                    <PassportRow label="Стоимость покупки" value={formatKopecks(snapshot.ownership.purchasePriceKopecks)} copyLabel="Копировать: Стоимость покупки" copyStatus={copyStatus} onCopy={copyValue} />
                  ) : null}
                  {snapshot.ownership.initialOdometerKm !== null ? (
                    <PassportRow label="Начальный пробег" value={formatOdometerKm(snapshot.ownership.initialOdometerKm)} copyLabel="Копировать: Начальный пробег" copyStatus={copyStatus} onCopy={copyValue} />
                  ) : null}
                  {snapshot.ownership.receivedDate ? <PassportRow label="Дата получения" value={snapshot.ownership.receivedDate} copyLabel="Копировать: Дата получения" copyStatus={copyStatus} onCopy={copyValue} /> : null}
                  {snapshot.insurancePolicies.map((policy) => {
                    const value = [policy.company, policy.policyNumber, `${policy.startDate}–${policy.endDate}`,
                      policy.premiumKopecks !== null ? formatKopecks(policy.premiumKopecks) : "", policy.notes].filter(Boolean).join(" · ");
                    return (
                      <PassportRow key={policy.id} label={`Полис ${policyKindLabel(policy.kind)}`}
                        value={value} copyLabel={`Копировать: Полис ${policyKindLabel(policy.kind)}`} copyStatus={copyStatus} onCopy={copyValue} />
                    );
                  })}
                  {snapshot.items.map(({ key, value }) => (
                    <PassportRow key={key} label={key} value={value} copyLabel={`Копировать: ${key}`} copyStatus={copyStatus} onCopy={copyValue} />
                  ))}
                </dl>
              ) : (
                <div className="passport-empty">
                  <p>Паспорт пока пуст.</p>
                  <p className="passport-note">Здесь можно хранить VIN, размер шин, марку масла и номер полиса.</p>
                </div>
              )}
              {snapshot.vin && <VinSuggestion vin={snapshot.vin} />}
              {!readOnly && snapshot.insurancePolicies.map((policy) => (
                <button key={`edit-policy-${policy.id}`} type="button" className="pwa-install-row passport-action"
                  disabled={policyBusy} onClick={() => startPolicy(policy)}>
                  Изменить полис {policyKindLabel(policy.kind)}
                </button>
              ))}
              {!readOnly && !policyDraft && (
                <button type="button" className="pwa-install-row passport-action" disabled={policyBusy}
                  onClick={() => startPolicy()}>Добавить полис</button>
              )}
              {policyDraft && !readOnly && (
                <form className="passport-form" onSubmit={(event) => void submitPolicy(event, policyDraft)}>
                  <h4 className="form-group-label">{policyDraft.id ? "Изменить полис" : "Новый полис"}</h4>
                  <div className="passport-field">
                    <label htmlFor={`${baseId}-policy-company`}>Страховая компания</label>
                    <input id={`${baseId}-policy-company`} value={policyDraft.company} maxLength={120}
                      onChange={(event) => setPolicyDraft({ ...policyDraft, company: event.target.value })} />
                  </div>
                  <div className="passport-field">
                    <label htmlFor={`${baseId}-policy-number`}>Номер полиса</label>
                    <input id={`${baseId}-policy-number`} value={policyDraft.policyNumber} maxLength={80}
                      onChange={(event) => setPolicyDraft({ ...policyDraft, policyNumber: event.target.value })} />
                  </div>
                  <div className="passport-field">
                    <label htmlFor={`${baseId}-policy-kind`}>Тип полиса</label>
                    <select id={`${baseId}-policy-kind`} value={policyDraft.kind}
                      onChange={(event) => setPolicyDraft({ ...policyDraft, kind: event.target.value as InsurancePolicyKind })}>
                      {POLICY_KINDS.map((item) => <option key={item.value} value={item.value}>{item.label}</option>)}
                    </select>
                  </div>
                  <div className="passport-field">
                    <label htmlFor={`${baseId}-policy-start`}>Дата начала</label>
                    <input id={`${baseId}-policy-start`} value={policyDraft.startDate} placeholder="ГГГГ-ММ-ДД"
                      onChange={(event) => setPolicyDraft({ ...policyDraft, startDate: event.target.value })} />
                  </div>
                  <div className="passport-field">
                    <label htmlFor={`${baseId}-policy-end`}>Дата окончания</label>
                    <input id={`${baseId}-policy-end`} value={policyDraft.endDate} placeholder="ГГГГ-ММ-ДД"
                      onChange={(event) => setPolicyDraft({ ...policyDraft, endDate: event.target.value })} />
                  </div>
                  <div className="passport-field">
                    <label htmlFor={`${baseId}-policy-premium`}>Стоимость полиса, ₽</label>
                    <input id={`${baseId}-policy-premium`} inputMode="decimal" value={policyDraft.premium}
                      onChange={(event) => setPolicyDraft({ ...policyDraft, premium: event.target.value })} />
                  </div>
                  <div className="passport-field">
                    <label htmlFor={`${baseId}-policy-notes`}>Примечание</label>
                    <input id={`${baseId}-policy-notes`} value={policyDraft.notes} maxLength={500}
                      onChange={(event) => setPolicyDraft({ ...policyDraft, notes: event.target.value })} />
                  </div>
                  {policyError && <p className="passport-error" id={policyErrorId} role="alert">{policyError}</p>}
                  <div className="passport-form-actions">
                    <button type="button" className="pwa-install-row passport-action" disabled={policyBusy}
                      onClick={() => { setPolicyDraft(null); setPolicyError(null); }}>Отмена</button>
                    <button type="submit" className="sheet-primary-btn" aria-disabled={policyBusy}>
                      {policyBusy ? "Сохраняем…" : "Сохранить полис"}
                    </button>
                  </div>
                </form>
              )}
              <button
                id={editId}
                type="button"
                className="pwa-install-row passport-action"
                disabled={readOnly}
                onClick={() => startEditing(snapshot)}
              >
                Редактировать паспорт
              </button>
            </>
          ) : null}
          {passport.isError ? (
            <>
              <p className="pwa-hint-cell" role="status">
                {snapshot ? "Не удалось обновить паспорт. Показаны последние загруженные данные." : "Не удалось загрузить паспорт."}
              </p>
              <button
                type="button"
                className="pwa-install-row passport-action"
                disabled={passport.isFetching}
                onClick={() => void passport.refetch()}
              >
                Повторить загрузку
              </button>
            </>
          ) : snapshot ? null : (
            <p className="pwa-hint-cell" role="status">Загружаем паспорт…</p>
          )}
        </div>
      )}
      <p className="sheet-section-note" role="status">{saveNotice}</p>
    </section>
  );
}
