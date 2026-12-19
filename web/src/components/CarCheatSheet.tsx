import { writeClipboard } from "../lib/clipboard.ts";
import { useEffect, useId, useMemo, useRef, useState, type FormEvent } from "react";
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
import { DraggableSheet } from "./DraggableSheet.tsx";
import { DownloadIcon, Icon } from "./Icons.tsx";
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
  const [saveError, setSaveError] = useState<string | null>(null);
  const [copyStatus, setCopyStatus] = useState<CopyStatus>(null);
  const [cacheVersion, setCacheVersion] = useState(0);
  const [exporting, setExporting] = useState(false);
  const [exportError, setExportError] = useState(false);
  const exportAbort = useRef<AbortController | null>(null);
  const preparedCard = useRef<{ model: ReturnType<typeof buildCheatSheetCardModel>; file: File | null; promise: Promise<File> } | null>(null);

  const canEdit = manageCar && !readOnly && !car.archivedAt && isOnline && cheatSheetQuery.isSuccess;
  const saving = saveCheatSheet.isPending;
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
    setCopyStatus({ key, message: ok ? "Скопировано" : "Не удалось скопировать" });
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
      onNotify?.("Шпаргалка сохранена");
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
      const result = await exportCheatSheetCard(file, `Шпаргалка · ${cardModel.title}`, controller.signal);
      if (controller.signal.aborted) return;
      if (result.status === "shared") onNotify?.("Карточка готова к отправке");
      if (result.status === "downloaded") onNotify?.("Карточка сохранена в PNG");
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
    ? (cached ? "Без сети шпаргалку можно только смотреть." : "Офлайн-копия ещё не сохранена — откройте гараж с интернетом.")
    : cheatSheetQuery.isError
      ? "Обновите шпаргалку перед редактированием, чтобы не потерять сохранённые поля."
      : cheatSheetQuery.isPending
        ? "Загружаем актуальную шпаргалку…"
        : car.archivedAt
          ? "Машина в архиве — изменения недоступны."
          : readOnly
            ? "Гараж сейчас только для просмотра."
            : "Заполнить шпаргалку может владелец гаража.";

  return (
    <DraggableSheet
      open={open}
      formLayout={editing}
      title="Шпаргалка по машине"
      onClose={closeSheet}
      leftAction={(
        <button type="button" onClick={editing ? cancelEditing : closeSheet}>
          {editing ? "Отмена" : "Закрыть"}
        </button>
      )}
      rightAction={!editing && canEdit ? (
        <button type="button" onClick={startEditing}>Изменить</button>
      ) : undefined}
      bottomAction={editing ? (
        <button
          type="submit"
          form={`${baseId}-form`}
          className="sheet-primary-btn"
          disabled={saving || !canEdit}
        >
          {saving ? "Сохраняем…" : "Сохранить шпаргалку"}
        </button>
      ) : canExportCard ? (
        <>
          {exportError ? (
            <div className="sheet-error-box cheat-export-error" role="alert">Не удалось создать карточку PNG.</div>
          ) : null}
          <button
            type="button"
            className="sheet-primary-btn cheat-export-btn"
            disabled={exporting}
            onClick={() => void exportCard()}
          >
            <DownloadIcon size={18} />
            <span>{exporting ? "Готовим карточку…" : "Карточка для экрана и Избранного"}</span>
          </button>
        </>
      ) : undefined}
    >
      <div className="car-cheat">
        <header className="cheat-header">
          <div className="cheat-header-top">
            <strong className="cheat-car-name">{car.name}</strong>
            {!isOnline && cached ? <span className="cheat-offline-badge">Офлайн-копия</span> : null}
          </div>
          {(contextVin || contextEngine || contextTireSize || contextPlate) ? (
            <div className="cheat-context" aria-label="Данные автомобиля">
              {contextVin ? (
                <button
                  type="button"
                  className="cheat-chip cheat-chip--copy"
                  aria-label={`Копировать VIN ${contextVin}`}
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
                  <span className="cheat-chip-key">Двигатель</span>
                  <span>{contextEngine}</span>
                </span>
              ) : null}
              {contextTireSize ? (
                <span className="cheat-chip">
                  <span className="cheat-chip-key">Шины</span>
                  <span>
                    {contextTireSize}
                    {contextTireSeason ? ` · ${cheatSheetTireSeasonLabels[contextTireSeason]}` : ""}
                  </span>
                </span>
              ) : null}
              {contextPlate ? (
                <span className="cheat-chip">
                  <span className="cheat-chip-key">Госномер</span>
                  <span>{contextPlate}</span>
                </span>
              ) : null}
            </div>
          ) : null}
        </header>

        {editing && draft ? (
          <form
            id={`${baseId}-form`}
            className="cheat-form"
            onSubmit={(event) => void submitEdit(event)}
            onChange={() => setSaveError(null)}
          >
            {!isOnline ? (
              <p className="cheat-form-note" role="status">Нет сети — сохранение недоступно.</p>
            ) : null}
            <section className="cheat-form-section">
              <h3 className="form-group-label">Жидкости</h3>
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
            <section className="cheat-form-section">
              <h3 className="form-group-label">Колёса и шины</h3>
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
            <section className="cheat-form-section">
              <h3 className="form-group-label">Дворники</h3>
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
            <section className="cheat-form-section">
              <h3 className="form-group-label">Аккумулятор</h3>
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
            <section className="cheat-form-section">
              <h3 className="form-group-label">Лампы</h3>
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
          <div className="cheat-empty" role="status">
            <p className="cheat-empty-text">Загружаем шпаргалку…</p>
          </div>
        ) : (
          <>
            {showQueryError ? (
              <div className="sheet-error-box" role="alert">
                Не удалось загрузить шпаргалку.
                <button
                  type="button"
                  className="sheet-retry-btn"
                  disabled={cheatSheetQuery.isFetching}
                  onClick={() => void cheatSheetQuery.refetch()}
                >
                  Повторить
                </button>
              </div>
            ) : null}
            {showQueryError && !cached ? null : !hasValues ? (
              <div className="cheat-empty">
                <strong className="cheat-empty-title">Пока пусто</strong>
                <p className="cheat-empty-text">
                  Соберите здесь масла, давление шин, дворники, лампы и АКБ. Шпаргалка сохранится на устройстве
                  и откроется без интернета.
                </p>
                {canEdit ? (
                  <button type="button" className="sheet-primary-btn cheat-empty-btn" onClick={startEditing}>
                    Заполнить шпаргалку
                  </button>
                ) : (
                  <p className="cheat-empty-note">{editBlockedReason}</p>
                )}
              </div>
            ) : (
              <div className="cheat-sections">
                {sections.map((section) => {
                  const headingId = `${baseId}-section-${section.key}`;
                  return (
                    <section key={section.key} className="cheat-section" aria-labelledby={headingId}>
                      <h3 id={headingId} className="cheat-section-title">{section.title}</h3>
                      <div className="cheat-section-blocks">
                        {section.blocks.map((block) => (
                          <div key={block.key} className="cheat-block">
                            {block.title ? <h4 className="cheat-block-title">{block.title}</h4> : null}
                            <div className="cheat-group">
                              {block.rows.map((item) => {
                                const status = copyStatus?.key === item.key ? copyStatus.message : null;
                                const copied = status === "Скопировано";
                                return (
                                  <button
                                    key={item.key}
                                    type="button"
                                    className="cheat-row"
                                    aria-label={`${item.label}: ${item.value}. ${status ?? "Копировать"}`}
                                    onClick={() => void copy(item.key, item.value)}
                                  >
                                    <span className="cheat-row-main">
                                      <span className="cheat-row-label">{item.label}</span>
                                      <span className="cheat-row-value">{item.value}</span>
                                    </span>
                                    <span
                                      className="cheat-row-action"
                                      data-copied={copied ? "" : undefined}
                                      data-failed={status && !copied ? "" : undefined}
                                    >
                                      {status ? (
                                        <>
                                          {copied ? <Icon name="check" size={14} /> : null}
                                          <span role="status">{status}</span>
                                        </>
                                      ) : (
                                        <span>Копировать</span>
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
    </DraggableSheet>
  );
}
