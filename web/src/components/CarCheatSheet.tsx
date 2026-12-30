import "../styles/records.css";
import "../styles/secondary.css";
import { displayCarName } from "../lib/car-name.ts";
import { t } from "../lib/i18n.ts";
import { writeClipboard } from "../lib/clipboard.ts";
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type FormEvent } from "react";
import type { CarCheatSheet, CarCheatSheetBatteryType, CarResponse } from "@shared/types";
import { getErrorMessage } from "../lib/api.ts";
import { useCarScope } from "../lib/car-scope.ts";
import {
  buildCheatSheetCardModel,
  exportCheatSheetCard,
  renderCheatSheetCardPng,
} from "../lib/cheat-sheet-card.ts";
import {
  CHEAT_SHEET_MAX_FIELD_LENGTH,
  activeTireContext,
  batteryTypeOptions,
  buildCheatSheetSections,
  cheatSheetFieldLabels,
  cheatSheetTireSeasonLabels,
  cloneCarCheatSheet,
  emptyCarCheatSheet,
  hasCarCheatSheetValues,
} from "../lib/cheat-sheet.ts";
import {
  loadOfflineCheatSheet,
  saveOfflineCheatSheet,
  type CheatSheetContext,
  type CheatSheetTireSeason,
} from "../lib/cheat-sheet-cache.ts";
import { useGarageAccess } from "../lib/garage-access.tsx";
import {
  useCarCheatSheetQuery,
  useCarPassportQuery,
  useSaveCarCheatSheetMutation,
  useTiresQuery,
} from "../lib/queries.ts";
import { Sheet } from "../ui/Sheet.tsx";
import { useDiscardChanges } from "../ui/useDiscardChanges.tsx";
import { Icon } from "../ui/Icon.tsx";
import "./CarCheatSheet.css";

type CopyStatus = { key: string; message: string } | null;

interface CarCheatSheetProps {
  open: boolean;
  car: CarResponse;
  isOnline: boolean;
  onClose: () => void;
  onNotify?: (message: string) => void;
}

export function CarCheatSheet({ open, car, isOnline, onClose, onNotify }: CarCheatSheetProps) {
  const { userId, carId } = useCarScope();
  const { readOnly, manageCar } = useGarageAccess();
  const baseId = useId();
  const cheatSheetQuery = useCarCheatSheetQuery(open);
  const passportQuery = useCarPassportQuery(open);
  const tiresQuery = useTiresQuery(open);
  const saveCheatSheet = useSaveCarCheatSheetMutation();

  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState<CarCheatSheet | null>(null);
  const openingDraft = useRef<CarCheatSheet | null>(null);
  const form = useRef<HTMLFormElement>(null);
  const editButton = useRef<HTMLButtonElement>(null);
  const lastField = useRef<HTMLElement | null>(null);
  const wasEditing = useRef(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [copyStatus, setCopyStatus] = useState<CopyStatus>(null);
  const [cacheVersion, setCacheVersion] = useState(0);
  const [exporting, setExporting] = useState(false);
  const [exportError, setExportError] = useState(false);
  const exportAbort = useRef<AbortController | null>(null);
  const preparedCard = useRef<{ model: ReturnType<typeof buildCheatSheetCardModel>; file: File | null; promise: Promise<File> } | null>(null);

  const canEdit = manageCar && !readOnly && !car.archivedAt && isOnline && cheatSheetQuery.isSuccess;
  const saving = saveCheatSheet.isPending;
  const { requestClose, discardDialog } = useDiscardChanges({
    open, dirty: editing && JSON.stringify(draft) !== JSON.stringify(openingDraft.current),
    busy: saving, onClose: editing ? cancelEditing : closeSheet, telegram: true,
    onKeepEditing: () => lastField.current?.focus({ preventScroll: true }),
  });
  useLayoutEffect(() => {
    if (open && editing) form.current?.querySelector<HTMLElement>("input, select")?.focus();
    else if (open && wasEditing.current) editButton.current?.focus({ preventScroll: true });
    wasEditing.current = open && editing;
  }, [open, editing]);
  const cached = useMemo(
    () => loadOfflineCheatSheet(userId, carId),
    [userId, carId, open, cacheVersion],
  );
  const serverSheet = cheatSheetQuery.data;
  const sheet = serverSheet ?? cached?.sheet ?? emptyCarCheatSheet();
  const hasValues = hasCarCheatSheetValues(sheet);

  const liveTires = activeTireContext(tiresQuery.data, car);
  const cachedContext = cached?.context;
  const contextVin = passportQuery.data ? passportQuery.data.vin : cachedContext?.vin ?? "";
  const contextEngine = passportQuery.data ? passportQuery.data.engine : cachedContext?.engine ?? "";
  const contextPlate = car.plate || cachedContext?.plate || "";
  const contextTireSize = tiresQuery.data ? liveTires.activeTireSize : cachedContext?.activeTireSize ?? "";
  const contextTireSeason: CheatSheetTireSeason = tiresQuery.data
    ? liveTires.activeTireSeason
    : cachedContext?.activeTireSeason ?? "";
  const context: CheatSheetContext = {
    vin: contextVin,
    engine: contextEngine,
    plate: contextPlate,
    activeTireSize: contextTireSize,
    activeTireSeason: contextTireSeason,
  };

  useEffect(() => {
    if (!open) {
      setEditing(false);
      setDraft(null);
      setSaveError(null);
      setCopyStatus(null);
    }
  }, [open]);

  useEffect(() => {
    setExporting(false);
    setExportError(false);
    return () => {
      exportAbort.current?.abort();
      exportAbort.current = null;
    };
  }, [open, carId, userId]);

  useEffect(() => {
    if (!open || !serverSheet) return;
    saveOfflineCheatSheet({
      userId,
      carId,
      sheet: serverSheet,
      context: {
        vin: contextVin,
        engine: contextEngine,
        plate: contextPlate,
        activeTireSize: contextTireSize,
        activeTireSeason: contextTireSeason,
      },
    });
  }, [
    open, serverSheet, userId, carId, contextVin, contextEngine, contextPlate, contextTireSize, contextTireSeason,
  ]);

  async function copy(key: string, value: string) {
    const ok = await writeClipboard(value);
    setCopyStatus({ key, message: ok ? t("CarCheatSheet.copied") : t("CarCheatSheet.couldNotCopy") });
  }

  function closeSheet() {
    resetExport();
    setEditing(false);
    setDraft(null);
    setSaveError(null);
    onClose();
  }

  function startEditing() {
    if (!canEdit || !serverSheet) return;
    resetExport();
    const nextDraft = cloneCarCheatSheet(serverSheet);
    nextDraft.updatedAt = serverSheet.updatedAt ?? "";
    openingDraft.current = nextDraft;
    setDraft(nextDraft);
    setSaveError(null);
    setCopyStatus(null);
    setEditing(true);
  }

  function cancelEditing() {
    setEditing(false);
    setDraft(null);
    setSaveError(null);
  }

  function updateDraft(updater: (current: CarCheatSheet) => CarCheatSheet) {
    setSaveError(null);
    setDraft((current) => (current ? updater(current) : current));
  }

  async function submitEdit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!draft || saving || !canEdit) return;
    setSaveError(null);
    try {
      await saveCheatSheet.mutateAsync({ sheet: draft, context });
      setCacheVersion((value) => value + 1);
      setEditing(false);
      setDraft(null);
      setCopyStatus(null);
      onNotify?.(t("CarCheatSheet.cheatSheetSaved"));
    } catch (err) {
      setSaveError(getErrorMessage(err));
    }
  }

  function fieldId(path: string) {
    return `${baseId}-${path}`;
  }

  function textField(
    path: string,
    label: string,
    value: string,
    onChange: (value: string) => void,
  ) {
    const id = fieldId(path);
    return (
      <div className="form-cell" key={path}>
        <label htmlFor={id}>{label}</label>
        <input
          id={id}
          type="text"
          maxLength={CHEAT_SHEET_MAX_FIELD_LENGTH}
          autoComplete="off"
          spellCheck={false}
          value={value}
          disabled={saving || !canEdit}
          onChange={(event) => onChange(event.target.value)}
        />
      </div>
    );
  }

  const sections = useMemo(
    () => buildCheatSheetSections(sheet, {
      activeTireSize: contextTireSize,
      activeTireSeason: contextTireSeason,
    }),
    [sheet, contextTireSize, contextTireSeason],
  );

  const showLoading = cheatSheetQuery.isPending && !serverSheet && !cached && isOnline;
  const showQueryError = cheatSheetQuery.isError && isOnline;
  const cardModel = useMemo(
    () => buildCheatSheetCardModel({
      carName: car.name,
      sheet,
      context: {
        vin: contextVin,
        engine: contextEngine,
        plate: contextPlate,
        activeTireSize: contextTireSize,
        activeTireSeason: contextTireSeason,
      },
    }),
    [car.name, sheet, contextVin, contextEngine, contextPlate, contextTireSize, contextTireSeason],
  );
  const canExportCard = !editing && !showLoading && !(showQueryError && !cached) && cardModel.groups.length > 0;

  useEffect(() => {
    if (!open || !canExportCard) {
      preparedCard.current = null;
      return;
    }
    let active = true;
    const promise = renderCheatSheetCardPng(cardModel);
    const entry = { model: cardModel, file: null as File | null, promise };
    preparedCard.current = entry;
    void promise.then((file) => {
      if (active && preparedCard.current === entry) entry.file = file;
    }).catch(() => {
      if (active && preparedCard.current === entry) preparedCard.current = null;
    });
    return () => {
      active = false;
    };
  }, [open, canExportCard, cardModel]);

  function resetExport() {
    exportAbort.current?.abort();
    exportAbort.current = null;
    setExporting(false);
    setExportError(false);
  }

  async function exportCard() {
    if (!canExportCard || exportAbort.current) return;
    const controller = new AbortController();
    exportAbort.current = controller;
    setExporting(true);
    setExportError(false);
    try {
      const prepared = preparedCard.current?.model === cardModel ? preparedCard.current : null;
      const file = prepared?.file ?? await (prepared?.promise ?? renderCheatSheetCardPng(cardModel));
      if (controller.signal.aborted) return;
      const result = await exportCheatSheetCard(file, t("CarCheatSheet.cheatSheetTitle", { title: cardModel.title }), controller.signal);
      if (controller.signal.aborted) return;
      if (result.status === "shared") onNotify?.(t("CarCheatSheet.cardReadyToShare"));
      if (result.status === "downloaded") onNotify?.(t("CarCheatSheet.cardSavedAsPNG"));
    } catch {
      if (!controller.signal.aborted) setExportError(true);
    } finally {
      if (exportAbort.current === controller) {
        exportAbort.current = null;
        setExporting(false);
      }
    }
  }

  const editBlockedReason = !isOnline
    ? (cached ? t("CarCheatSheet.theCheatSheetIsReadOnlyOffline") : t("CarCheatSheet.anOfflineCopyIsUnavailableOpenTheGarage"))
    : cheatSheetQuery.isError
      ? t("CarCheatSheet.refreshTheCheatSheetBeforeEditingToKeep")
      : cheatSheetQuery.isPending
        ? t("CarCheatSheet.loadingTheLatestCheatSheet")
        : car.archivedAt
          ? t("CarCheatSheet.thisCarIsArchivedAndCannotBeEdited")
          : readOnly
            ? t("CarCheatSheet.theGarageIsCurrentlyReadOnly")
            : t("CarCheatSheet.theGarageOwnerCanFillInTheCheat");

  return (
    <Sheet
      open={open}
      formLayout={editing}
      title={t("CarCheatSheet.carCheatSheet")}
      onClose={requestClose}
      dismissDisabled={saving}
      leftAction={(
        <button type="button" onClick={requestClose} disabled={saving}>
          {editing ? t("CarCheatSheet.cancel") : t("CarCheatSheet.close")}
        </button>
      )}
      rightAction={!editing && canEdit ? (
        <button type="button" className="sheet-nav-btn" ref={editButton} onClick={startEditing}>{t("CarCheatSheet.edit")}</button>
      ) : undefined}
      bottomAction={editing ? (
        <button
          type="submit"
          form={`${baseId}-form`}
          className="sheet-primary-btn"
          disabled={saving || !canEdit}
        >
          {saving ? t("CarCheatSheet.saving") : t("CarCheatSheet.saveCheatSheet")}
        </button>
      ) : canExportCard ? (
        <>
          {exportError ? (
            <div className="sheet-error-box cheat-export-error" role="alert">{t("CarCheatSheet.couldNotCreateThePNGCard")}</div>
          ) : null}
          <button
            type="button"
            className="sheet-primary-btn cheat-export-btn"
            disabled={exporting}
            onClick={() => void exportCard()}
          >
            <Icon name="download" size={18} />
            <span>{exporting ? t("CarCheatSheet.preparingCard") : t("CarCheatSheet.cardForYourScreenAndSavedMessages")}</span>
          </button>
        </>
      ) : undefined}
    >
      <div className="car-cheat grid gap-4 min-w-0">
        <header className="cheat-header grid gap-2 min-w-0">
          <div className="cheat-header-top flex flex-wrap items-center justify-between gap-2 min-w-0">
            <strong className="cheat-car-name">{displayCarName(car.name)}</strong>
            {!isOnline && cached ? <span className="cheat-offline-badge inline-flex items-center whitespace-nowrap">{t("CarCheatSheet.offlineCopy")}</span> : null}
          </div>
          {(contextVin || contextEngine || contextTireSize || contextPlate) ? (
            <div className="cheat-context grid grid-cols-2 gap-2 min-w-0" aria-label={t("CarCheatSheet.vehicleDetails")}>
              {contextVin ? (
                <button
                  type="button"
                  className="cheat-chip cheat-chip--copy"
                  aria-label={t("CarCheatSheet.copyVINContextVin", { contextVin: contextVin })}
                  onClick={() => void copy("context.vin", contextVin)}
                >
                  <span className="cheat-chip-key">VIN</span>
                  <span>{contextVin}</span>
                  {copyStatus?.key === "context.vin" ? (
                    <span className="cheat-chip-feedback" role="status">{copyStatus.message}</span>
                  ) : (
                    <Icon name="edit" size={13} />
                  )}
                </button>
              ) : null}
              {contextEngine ? (
                <span className="cheat-chip">
                  <span className="cheat-chip-key">{t("CarCheatSheet.engine")}</span>
                  <span>{contextEngine}</span>
                </span>
              ) : null}
              {contextTireSize ? (
                <span className="cheat-chip">
                  <span className="cheat-chip-key">{t("CarCheatSheet.tires")}</span>
                  <span>
                    {contextTireSize}
                    {contextTireSeason ? ` · ${cheatSheetTireSeasonLabels[contextTireSeason]}` : ""}
                  </span>
                </span>
              ) : null}
              {contextPlate ? (
                <span className="cheat-chip">
                  <span className="cheat-chip-key">{t("CarCheatSheet.licensePlate")}</span>
                  <span>{contextPlate}</span>
                </span>
              ) : null}
            </div>
          ) : null}
        </header>

        {editing && draft ? (
          <form
            ref={form}
            id={`${baseId}-form`}
            className="cheat-form grid gap-4 min-w-0"
            onSubmit={(event) => void submitEdit(event)}
            onChange={() => setSaveError(null)}
            onFocusCapture={event => {
              if (event.target.matches("input, select, textarea")) lastField.current = event.target;
            }}
          >
            {!isOnline ? (
              <p className="cheat-form-note" role="status">{t("CarCheatSheet.savingRequiresAnInternetConnection")}</p>
            ) : null}
            <section className="cheat-form-section grid gap-1 min-w-0">
              <h3 className="form-group-label">{t("CarCheatSheet.fluids")}</h3>
              <div className="form-group">
                {textField("fluids.engineOil", cheatSheetFieldLabels.fluids.engineOil, draft.fluids.engineOil,
                  (value) => updateDraft((current) => ({ ...current, fluids: { ...current.fluids, engineOil: value } })))}
                {textField("fluids.transmission", cheatSheetFieldLabels.fluids.transmission, draft.fluids.transmission,
                  (value) => updateDraft((current) => ({ ...current, fluids: { ...current.fluids, transmission: value } })))}
                {textField("fluids.coolant", cheatSheetFieldLabels.fluids.coolant, draft.fluids.coolant,
                  (value) => updateDraft((current) => ({ ...current, fluids: { ...current.fluids, coolant: value } })))}
                {textField("fluids.brakeFluid", cheatSheetFieldLabels.fluids.brakeFluid, draft.fluids.brakeFluid,
                  (value) => updateDraft((current) => ({ ...current, fluids: { ...current.fluids, brakeFluid: value } })))}
                {textField("fluids.fuelTankLiters", cheatSheetFieldLabels.fluids.fuelTankLiters, draft.fluids.fuelTankLiters ?? "",
                  (value) => updateDraft((current) => ({ ...current, fluids: { ...current.fluids, fuelTankLiters: value } })))}
              </div>
            </section>
            <section className="cheat-form-section grid gap-1 min-w-0">
              <h3 className="form-group-label">{t("CarCheatSheet.wheelsAndTires")}</h3>
              <div className="form-group">
                {textField("wheels.pressureFront", cheatSheetFieldLabels.wheels.pressureFront, draft.wheels.pressureFront,
                  (value) => updateDraft((current) => ({ ...current, wheels: { ...current.wheels, pressureFront: value } })))}
                {textField("wheels.pressureRear", cheatSheetFieldLabels.wheels.pressureRear, draft.wheels.pressureRear,
                  (value) => updateDraft((current) => ({ ...current, wheels: { ...current.wheels, pressureRear: value } })))}
                {textField("wheels.pressureLoaded", cheatSheetFieldLabels.wheels.pressureLoaded, draft.wheels.pressureLoaded,
                  (value) => updateDraft((current) => ({ ...current, wheels: { ...current.wheels, pressureLoaded: value } })))}
                {textField("wheels.lugTorqueNm", cheatSheetFieldLabels.wheels.lugTorqueNm, draft.wheels.lugTorqueNm,
                  (value) => updateDraft((current) => ({ ...current, wheels: { ...current.wheels, lugTorqueNm: value } })))}
                {textField("wheels.fasteners", cheatSheetFieldLabels.wheels.fasteners, draft.wheels.fasteners,
                  (value) => updateDraft((current) => ({ ...current, wheels: { ...current.wheels, fasteners: value } })))}
              </div>
            </section>
            <section className="cheat-form-section grid gap-1 min-w-0">
              <h3 className="form-group-label">{t("CarCheatSheet.wipers")}</h3>
              <div className="form-group">
                {textField("wipers.driver", cheatSheetFieldLabels.wipers.driver, draft.wipers.driver,
                  (value) => updateDraft((current) => ({ ...current, wipers: { ...current.wipers, driver: value } })))}
                {textField("wipers.passenger", cheatSheetFieldLabels.wipers.passenger, draft.wipers.passenger,
                  (value) => updateDraft((current) => ({ ...current, wipers: { ...current.wipers, passenger: value } })))}
                {textField("wipers.rear", cheatSheetFieldLabels.wipers.rear, draft.wipers.rear,
                  (value) => updateDraft((current) => ({ ...current, wipers: { ...current.wipers, rear: value } })))}
                {textField("wipers.mount", cheatSheetFieldLabels.wipers.mount, draft.wipers.mount,
                  (value) => updateDraft((current) => ({ ...current, wipers: { ...current.wipers, mount: value } })))}
              </div>
            </section>
            <section className="cheat-form-section grid gap-1 min-w-0">
              <h3 className="form-group-label">{t("CarCheatSheet.battery")}</h3>
              <div className="form-group">
                {textField("battery.capacityAh", cheatSheetFieldLabels.battery.capacityAh, draft.battery.capacityAh,
                  (value) => updateDraft((current) => ({ ...current, battery: { ...current.battery, capacityAh: value } })))}
                {textField("battery.cca", cheatSheetFieldLabels.battery.cca, draft.battery.cca,
                  (value) => updateDraft((current) => ({ ...current, battery: { ...current.battery, cca: value } })))}
                <div className="form-cell">
                  <label htmlFor={fieldId("battery.type")}>{cheatSheetFieldLabels.battery.type}</label>
                  <select
                    id={fieldId("battery.type")}
                    value={draft.battery.type}
                    disabled={saving || !canEdit}
                    onChange={(event) => updateDraft((current) => ({
                      ...current,
                      battery: { ...current.battery, type: event.target.value as CarCheatSheetBatteryType },
                    }))}
                  >
                    {batteryTypeOptions.map((option) => (
                      <option key={option.value} value={option.value}>{option.label}</option>
                    ))}
                  </select>
                </div>
                {textField("battery.polarity", cheatSheetFieldLabels.battery.polarity, draft.battery.polarity,
                  (value) => updateDraft((current) => ({ ...current, battery: { ...current.battery, polarity: value } })))}
                {textField("battery.dimensions", cheatSheetFieldLabels.battery.dimensions, draft.battery.dimensions,
                  (value) => updateDraft((current) => ({ ...current, battery: { ...current.battery, dimensions: value } })))}
              </div>
            </section>
            <section className="cheat-form-section grid gap-1 min-w-0">
              <h3 className="form-group-label">{t("CarCheatSheet.bulbs")}</h3>
              <div className="form-group">
                {textField("bulbs.lowBeam", cheatSheetFieldLabels.bulbs.lowBeam, draft.bulbs.lowBeam,
                  (value) => updateDraft((current) => ({ ...current, bulbs: { ...current.bulbs, lowBeam: value } })))}
                {textField("bulbs.highBeam", cheatSheetFieldLabels.bulbs.highBeam, draft.bulbs.highBeam,
                  (value) => updateDraft((current) => ({ ...current, bulbs: { ...current.bulbs, highBeam: value } })))}
                {textField("bulbs.fog", cheatSheetFieldLabels.bulbs.fog, draft.bulbs.fog,
                  (value) => updateDraft((current) => ({ ...current, bulbs: { ...current.bulbs, fog: value } })))}
                {textField("bulbs.turnSignal", cheatSheetFieldLabels.bulbs.turnSignal, draft.bulbs.turnSignal,
                  (value) => updateDraft((current) => ({ ...current, bulbs: { ...current.bulbs, turnSignal: value } })))}
              </div>
            </section>
            {saveError ? <div className="sheet-error-box" role="alert">{saveError}</div> : null}
          </form>
        ) : showLoading ? (
          <div className="cheat-empty grid gap-2" role="status">
            <p className="cheat-empty-text">{t("CarCheatSheet.loadingCheatSheet")}</p>
          </div>
        ) : (
          <>
            {showQueryError ? (
              <div className="sheet-error-box" role="alert">
                {t("CarCheatSheet.couldNotLoadTheCheatSheet")}
                <button
                  type="button"
                  className="sheet-retry-btn min-h-tap shrink-0"
                  disabled={cheatSheetQuery.isFetching}
                  onClick={() => void cheatSheetQuery.refetch()}
                >
                  {t("CarCheatSheet.retry")}
                </button>
              </div>
            ) : null}
            {showQueryError && !cached ? null : !hasValues ? (
              <div className="cheat-empty grid gap-2">
                <strong className="cheat-empty-title">{t("CarCheatSheet.nothingHereYet")}</strong>
                <p className="cheat-empty-text">
                  {t("CarCheatSheet.keepTrackOfOilsTirePressureWipersBulbs")}
                </p>
                {canEdit ? (
                  <button type="button" className="sheet-primary-btn cheat-empty-btn" onClick={startEditing}>
                    {t("CarCheatSheet.fillInCheatSheet")}
                  </button>
                ) : (
                  <p className="cheat-empty-note">{editBlockedReason}</p>
                )}
              </div>
            ) : (
              <div className="cheat-sections grid gap-5 min-w-0">
                {sections.map((section) => {
                  const headingId = `${baseId}-section-${section.key}`;
                  return (
                    <section key={section.key} className="cheat-section grid gap-2 min-w-0" aria-labelledby={headingId}>
                      <h3 id={headingId} className="cheat-section-title">{section.title}</h3>
                      <div className="cheat-section-blocks grid gap-3 min-w-0">
                        {section.blocks.map((block) => (
                          <div key={block.key} className="cheat-block grid gap-1 min-w-0">
                            {block.title ? <h4 className="cheat-block-title">{block.title}</h4> : null}
                            <div className="cheat-group">
                              {block.rows.map((item) => {
                                const status = copyStatus?.key === item.key ? copyStatus.message : null;
                                const copied = status === t("CarCheatSheet.copied");
                                return (
                                  <button
                                    key={item.key}
                                    type="button"
                                    className="cheat-row relative flex items-center justify-between gap-3"
                                    aria-label={`${item.label}: ${item.value}. ${status ?? t("CarCheatSheet.copy")}`}
                                    onClick={() => void copy(item.key, item.value)}
                                  >
                                    <span className="cheat-row-main grid min-w-0">
                                      <span className="cheat-row-label">{item.label}</span>
                                      <span className="cheat-row-value">{item.value}</span>
                                    </span>
                                    <span
                                      className="cheat-row-action inline-flex items-center flex-none gap-1 whitespace-nowrap"
                                      data-copied={copied ? "" : undefined}
                                      data-failed={status && !copied ? "" : undefined}
                                    >
                                      {status ? (
                                        <>
                                          {copied ? <Icon name="check" size={14} /> : null}
                                          <span role="status">{status}</span>
                                        </>
                                      ) : (
                                        <span>{t("CarCheatSheet.copy")}</span>
                                      )}
                                    </span>
                                  </button>
                                );
                              })}
                            </div>
                          </div>
                        ))}
                      </div>
                    </section>
                  );
                })}
              </div>
            )}
          </>
        )}
      </div>
      {discardDialog}
    </Sheet>
  );
}
