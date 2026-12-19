import { t } from "../lib/i18n.ts";
import { useModuleFeatures } from "../lib/module-features.ts";
import { useEffect, useId, useRef, useState, type ChangeEvent, type FormEvent } from "react";
import type { UseQueryResult } from "@tanstack/react-query";
import type { CarPhotoStyle, CarResponse, OdometerListResponse, StudioCoverPreviewResponse, StudioLight } from "@shared/types";
import type { CarSheetFocus } from "../features/garage/useCarDetails.ts";
import { getErrorMessage, isRetryableWriteError } from "../lib/api.ts";
import { useCarScope } from "../lib/car-scope.ts";
import { useGarageAccess } from "../lib/garage-access.tsx";
import { formatDateRu, todayIso } from "../lib/date.ts";
import { generateIdempotencyKey } from "../lib/draft.ts";
import { useOfflineQueue } from "../lib/offline-queue-context.tsx";
import { formatOdometerKm, parseOdometerKm } from "../lib/money.ts";
import {
  useApplyStudioCoverMutation,
  useCreateOdometerMutation,
  useBmwCoversQuery,
  useDeleteCarPhotoMutation,
  useGenerateStudioCoverPreviewMutation,
  useSaveCarPassportMutation,
  useStudioCoverStatusQuery,
  useUpdateCarMutation,
  useUploadCarPhotoMutation,
} from "../lib/queries.ts";
import type { PwaInstallState } from "../lib/pwa.ts";
import type { ThemePreference } from "../lib/theme.ts";
import { CarPassportSection } from "./CarPassportSection.tsx";
import { photoFrame } from "./CarCover.tsx";
import "./CarSheet.css";
import { DraggableSheet } from "./DraggableSheet.tsx";
import { CameraIcon, CarIcon, ChevronRightIcon, DownloadIcon, Icon, UploadIcon } from "./Icons.tsx";
import { StudioLightsEditor } from "./StudioLightsEditor.tsx";

const MAX_PHOTO_BYTES = 8 * 1024 * 1024;
const ALLOWED_MIME = new Set(["image/jpeg", "image/png", "image/webp"]);

const FOCAL_PRESETS = [
  { label: t("Выше", "Higher"), value: 28 },
  { label: t("Центр", "Center"), value: 55 },
  { label: t("Ниже", "Lower"), value: 78 },
] as const;

interface CarSheetProps {
  open: boolean;
  focusSection: CarSheetFocus;
  car: CarResponse;
  odometerQuery: UseQueryResult<OdometerListResponse>;
  onOpenGuide: () => void;
  onOpenCheatSheet?: () => void;
  onImportCsv: () => void;
  themePref: ThemePreference;
  installState: PwaInstallState;
  onChangeTheme: (pref: ThemePreference) => void;
  onClose: () => void;
  onNotify: (message: string) => void;
}

export function CarSheet({
  open,
  focusSection,
  car,
  odometerQuery,
  onOpenGuide,
  onOpenCheatSheet,
  onImportCsv,
  themePref,
  installState,
  onChangeTheme,
  onClose,
  onNotify,
}: CarSheetProps) {
  const { readOnly, manageCar } = useGarageAccess();
  const carLocked = readOnly || !manageCar;
  const { api, carId } = useCarScope();
  const queue = useOfflineQueue();
  const [odometerInput, setOdometerInput] = useState("");
  const [name, setName] = useState(car.name);
  const [spec, setSpec] = useState(car.spec);
  const [plate, setPlate] = useState(car.plate);
  const [odometerError, setOdometerError] = useState<string | null>(null);
  const [odometerBusy, setOdometerBusy] = useState(false);
  const [profileError, setProfileError] = useState<string | null>(null);
  const [photoError, setPhotoError] = useState<string | null>(null);
  const [unavailablePhoto, setUnavailablePhoto] = useState<string | null>(null);
  const [studioPreview, setStudioPreview] = useState<StudioCoverPreviewResponse | null>(null);
  const [previewLights, setPreviewLights] = useState<StudioLight[]>([]);
  const [lightsEditorOpen, setLightsEditorOpen] = useState(false);
  const [editingLights, setEditingLights] = useState<StudioLight[]>([]);
  const photoSrc = car.photoPreviewUrl ?? car.photoUrl;
  const [coverError, setCoverError] = useState<string | null>(null);
  const [excelBusy, setExcelBusy] = useState(false);
  const [excelError, setExcelError] = useState("");
  async function exportExcel() {
    setExcelBusy(true);
    setExcelError("");
    try {
      const { downloadExpenses } = await import("../lib/expense-xlsx.ts");
      await downloadExpenses(api.exportExpensesCsvUrl());
    } catch (err) {
      setExcelError(err instanceof Error && !(err instanceof TypeError) ? err.message : t(getErrorMessage(err), "Could not download the spreadsheet. Try again."));
    } finally {
      setExcelBusy(false);
    }
  }

  const [advancedDataOpen, setAdvancedDataOpen] = useState(false);
  const advancedDataId = useId();

  const odoInputRef = useRef<HTMLInputElement | null>(null);
  const passportSectionRef = useRef<HTMLDivElement | null>(null);
  const photoSectionRef = useRef<HTMLDivElement | null>(null);
  const coverSectionRef = useRef<HTMLDivElement | null>(null);
  const { bmw } = useModuleFeatures();
  const covers = useBmwCoversQuery(bmw && open && !carLocked);
  const studioStatus = useStudioCoverStatusQuery(open && !carLocked);

  const createOdometer = useCreateOdometerMutation();
  const odometerSaving = createOdometer.isPending || odometerBusy;
  const updateCar = useUpdateCarMutation();
  const savePassport = useSaveCarPassportMutation();
  const savingProfile = savePassport.isPending && Boolean(savePassport.variables.profile);
  const uploadPhoto = useUploadCarPhotoMutation();
  const deletePhoto = useDeleteCarPhotoMutation();
  const generateStudioPreview = useGenerateStudioCoverPreviewMutation();
  const applyStudioCover = useApplyStudioCoverMutation();

  useEffect(() => {
    if (!open) return;
    setOdometerInput(car.odometerKm > 0 ? String(car.odometerKm) : "");
  }, [open, car.odometerKm]);

  useEffect(() => {
    if (!open) return;
    setName(car.name);
    setSpec(car.spec);
    setPlate(car.plate);
  }, [open, car.name, car.spec, car.plate]);

  useEffect(() => {
    if (!open) return;
    setOdometerError(null);
    setProfileError(null);
    setPhotoError(null);
    setStudioPreview(null);
    setPreviewLights([]);
    setLightsEditorOpen(false);
    setEditingLights([]);
    setCoverError(null);
    setAdvancedDataOpen(false);

    const timer = window.setTimeout(() => {
      if (focusSection === "photo" || focusSection === "cover" || focusSection === "passport") {
        const section =
          focusSection === "cover"
            ? coverSectionRef.current
            : focusSection === "passport"
              ? passportSectionRef.current
              : photoSectionRef.current;
        section?.focus({ preventScroll: true });
        section?.scrollIntoView({
          behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth",
          block: "start",
        });
      } else if (focusSection === "odometer") {
        odoInputRef.current?.focus();
      }
    }, 90);
    return () => window.clearTimeout(timer);
  }, [open, focusSection]);

  const photoRevision = car.photoPreviewUrl ?? car.photoUrl ?? "";

  useEffect(() => {
    setLightsEditorOpen(false);
    setEditingLights([]);
  }, [car.id, photoRevision]);

  const parsedOdo = parseOdometerKm(odometerInput);
  const invalidOdometer = odometerInput.trim() !== "" && parsedOdo === null;
  const photoBusy = uploadPhoto.isPending || deletePhoto.isPending || updateCar.isPending;
  const profileDirty =
    name.trim() !== car.name.trim() ||
    spec.trim() !== car.spec.trim() ||
    plate.trim() !== car.plate.trim();

  async function handleOdometerSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (readOnly || odometerSaving || parsedOdo === null) return;
    setOdometerBusy(true);
    setOdometerError(null);
    const id = generateIdempotencyKey();
    const body = { odometerKm: parsedOdo, recordedDate: todayIso() };
    const offlineNow = !queue.isOnline || (typeof navigator !== "undefined" && navigator.onLine === false);
    try {
      if (offlineNow) {
        try {
          await queue.enqueueOdometer({ id, carId, carName: car.name, body });
          onNotify(`Пробег сохранён на устройстве: ${formatOdometerKm(parsedOdo)}`);
        } catch (err) {
          setOdometerError(getErrorMessage(err));
        }
        return;
      }
      try {
        await createOdometer.mutateAsync({ body, idempotencyKey: id });
        onNotify(`Пробег обновлён: ${formatOdometerKm(parsedOdo)}`);
      } catch (err) {
        if (isRetryableWriteError(err)) {
          try {
            await queue.enqueueOdometer({ id, carId, carName: car.name, body, afterFailure: err });
            onNotify(`Пробег сохранён на устройстве: ${formatOdometerKm(parsedOdo)}`);
            return;
          } catch (queueError) {
            setOdometerError(getErrorMessage(queueError));
            return;
          }
        }
        setOdometerError(getErrorMessage(err));
      }
    } finally {
      setOdometerBusy(false);
    }
  }

  async function handleProfileSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const trimmedName = name.trim();
    if (carLocked || updateCar.isPending || !trimmedName || savingProfile) return;
    setProfileError(null);
    try {
      await updateCar.mutateAsync({
        name: trimmedName,
        spec: spec.trim(),
        plate: plate.trim(),
      });
      onNotify(t("Данные машины сохранены", "Car details saved"));
    } catch (err) {
      setProfileError(getErrorMessage(err));
    }
  }

  async function handlePhotoChange(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) {
      return;
    }

    if (file.type && !ALLOWED_MIME.has(file.type)) {
      setPhotoError(t("Поддерживаются только изображения JPEG, PNG или WebP", "Only JPEG, PNG or WebP images are supported"));
      return;
    }
    if (file.size > MAX_PHOTO_BYTES) {
      setPhotoError(t("Размер фото не должен превышать 8 МБ", "Photos must be 8 MB or smaller"));
      return;
    }

    setPhotoError(null);
    try {
      await uploadPhoto.mutateAsync(file);
      onNotify(t("Фото машины обновлено", "Car photo updated"));
    } catch (err) {
      setPhotoError(getErrorMessage(err));
    }
  }

  async function handleDeletePhoto() {
    setPhotoError(null);
    setStudioPreview(null);
    setPreviewLights([]);
    try {
      await deletePhoto.mutateAsync();
      onNotify(t("Фото удалено", "Photo deleted"));
    } catch (err) {
      setPhotoError(getErrorMessage(err));
    }
  }

  async function handleStudioGenerate(file?: File) {
    if (file) {
      if (file.type && !ALLOWED_MIME.has(file.type)) {
        setPhotoError(t("Поддерживаются только изображения JPEG, PNG или WebP", "Only JPEG, PNG or WebP images are supported"));
        return;
      }
      if (file.size > MAX_PHOTO_BYTES) {
        setPhotoError(t("Размер фото не должен превышать 8 МБ", "Photos must be 8 MB or smaller"));
        return;
      }
    }
    setPhotoError(null);
    try {
      const preview = await generateStudioPreview.mutateAsync(file);
      setStudioPreview(preview);
      setPreviewLights(preview.studioLights ?? []);
    } catch (err) {
      setPhotoError(getErrorMessage(err));
    }
  }

  async function handleStudioFileChange(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    await handleStudioGenerate(file);
  }

  async function handleApplyStudioPreview() {
    if (!studioPreview) return;
    setPhotoError(null);
    try {
      await applyStudioCover.mutateAsync({ previewId: studioPreview.previewId, studioLights: previewLights });
      setStudioPreview(null);
      setPreviewLights([]);
      onNotify(t("Студийная обложка установлена", "Studio cover applied"));
    } catch (err) {
      setPhotoError(getErrorMessage(err));
    }
  }

  function openLightsEditor() {
    setEditingLights((car.studioLights ?? []).map((light) => ({ ...light })));
    setLightsEditorOpen(true);
  }

  async function handleSaveLights() {
    if (carLocked || photoBusy) return;
    setPhotoError(null);
    try {
      await updateCar.mutateAsync({ studioLights: editingLights });
      setLightsEditorOpen(false);
      onNotify(t("Подсветка фар сохранена", "Headlights saved"));
    } catch (err) {
      setPhotoError(getErrorMessage(err));
    }
  }

  async function changePhotoLayout(layout: { photoStyle: CarPhotoStyle } | { photoFocalY: number }) {
    if (carLocked || photoBusy) return;
    if ("photoStyle" in layout ? layout.photoStyle === car.photoStyle : layout.photoFocalY === car.photoFocalY) return;
    setPhotoError(null);
    try {
      await updateCar.mutateAsync(layout);
    } catch (err) {
      setPhotoError(getErrorMessage(err));
    }
  }

  async function changeCover(coverCatalogId: string) {
    if (carLocked || updateCar.isPending) return;
    setCoverError(null);
    try {
      await updateCar.mutateAsync({ coverCatalogId });
      onNotify(coverCatalogId ? t("Выбран кузов BMW", "BMW body selected") : t("Включён автоматический подбор кузова", "Automatic body selection enabled"));
    } catch (err) {
      setCoverError(getErrorMessage(err));
    }
  }

  const bodies = covers.data?.bodies.filter((body) => body.id !== "_default__neutral-studio") ?? [];
  const currentBody = bodies.find((body) => body.id === car.coverCatalogId);
  const readings = odometerQuery.data?.items ?? [];
  const currentYear = Number(todayIso().slice(0, 4));

  return (
    <DraggableSheet
      open={open}
      formLayout
      focusOnOpen
      title={t("Автомобиль", "Car")}
      onClose={onClose}
      bottomAction={
        <button type="button" className="sheet-primary-btn" onClick={onClose}>
          {t("Готово", "Done")}
        </button>
      }
    >
      <button type="button" className="setup-invite" onClick={onOpenGuide}>
        <Icon name="layers" />
        <span>{t("Обновлённый интерфейс", "Updated interface")}</span>
        <Icon name="next" size={16} />
      </button>

      {onOpenCheatSheet ? (
        <div className="form-group">
          <button
            type="button"
            className="pwa-install-row car-cheat-entry"
            aria-haspopup="dialog"
            onClick={onOpenCheatSheet}
          >
            <span className="car-cheat-entry-label">
              <Icon name="bookmark" size={17} />
              <span>{t("Шпаргалка по машине", "Car quick facts")}</span>
            </span>
            <span className="chevron"><ChevronRightIcon /></span>
          </button>
        </div>
      ) : null}

      {/* Odometer section */}
      <div>
        <h3 className="form-group-label car-odometer-heading">
          <span><Icon name="gauge" size={17} /> {t("Пробег, км", "Mileage, km")}</span>
          {car.odometerUpdatedAt ? (
            <span>{t("Последний замер", "Last reading")} {formatDateRu(car.odometerUpdatedAt, currentYear)}</span>
          ) : null}
        </h3>
        <div className="form-group">
          <form className="odo-inline-row" onSubmit={handleOdometerSubmit}>
            <label htmlFor="car-odo-input" className="sr-only">
              {t("Текущий пробег в километрах", "Current mileage in kilometers")}
            </label>
            <input
              ref={odoInputRef}
              id="car-odo-input"
              type="text"
              inputMode="numeric"
              enterKeyHint="done"
              placeholder="84 200"
              disabled={readOnly}
              readOnly={odometerSaving}
              aria-invalid={invalidOdometer || undefined}
              aria-describedby={invalidOdometer || odometerError ? "car-odo-error" : undefined}
              value={odometerInput}
              onChange={(e) => {
                setOdometerInput(e.target.value);
                setOdometerError(null);
              }}
            />
            <button
              type="submit"
              className="odo-save-btn"
              disabled={readOnly || parsedOdo === null || odometerSaving}
            >
              {odometerSaving ? "…" : t("Обновить", "Update")}
            </button>
          </form>

          {(invalidOdometer || odometerError) && (
            <p className="car-field-error" role="alert" id="car-odo-error">
              {odometerError ?? t("Укажите целое число от 1 до 9 999 999 км.", "Enter a whole number from 1 to 9,999,999 km.")}
            </p>
          )}
          {odometerQuery.isError && (
            <div className="sheet-error-box" role="alert">
              {t("Не удалось загрузить историю пробега.", "Could not load mileage history.")}
              <button type="button" className="sheet-retry-btn" disabled={odometerQuery.isFetching}
                onClick={() => void odometerQuery.refetch()}>{t("Повторить", "Retry")}</button>
            </div>
          )}
          {queue.operations.filter((operation) => operation.carId === carId &&
            operation.payload.kind === "odometer" && operation.state.status !== "synced").map((operation) => (
            <p key={operation.seq} className="maintenance-note" role="status">
              {operation.payload.kind === "odometer"
                ? `${formatOdometerKm(operation.payload.body.odometerKm)} · ${
                  operation.state.status === "failed" ? t("Не отправлено", "Unsent") : t("Ждёт отправки", "Pending")
                }`
                : null}
            </p>
          ))}

          {readings.slice(0, 5).map((reading) => (
            <div key={reading.id} className="odo-history-row">
              <span className="tnum" style={{ fontWeight: 600 }}>
                {formatOdometerKm(reading.odometerKm)}
              </span>
              <span className="odo-history-meta">
                {formatDateRu(reading.recordedDate, currentYear)} ·{" "}
                {{ expense: t("Из расхода", "From expense"), service: t("Из работы", "From service"), manual: t("Вручную", "Manual") }[reading.source]}
              </span>
            </div>
          ))}
        </div>
      </div>

      <div ref={passportSectionRef} className="car-passport-anchor" tabIndex={-1}>
        <CarPassportSection
          open={open}
          save={savePassport}
          profileBusy={profileDirty || updateCar.isPending}
          readOnly={carLocked}
        />
      </div>

      {bmw && <div ref={coverSectionRef} className="car-cover-settings" tabIndex={-1} role="group" aria-labelledby="car-cover-label">
        <h3 id="car-cover-label" className="form-group-label"><CarIcon size={18} /> {t("Кузов", "Body")}</h3>
        <div className="form-group">
          {carLocked ? (
            <div className="form-cell"><span>{t("Обложка", "Cover")}</span><span>{car.bodyCode || t("Автоподбор", "Auto-select")}</span></div>
          ) : covers.data ? (
            <div className="car-cover-select">
              <select
                aria-label={t("Кузова BMW", "BMW body styles")}
                value={currentBody?.id ?? ""}
                onChange={(event) => void changeCover(event.target.value)}
                disabled={updateCar.isPending}
              >
                <option value="">{t("Автоподбор", "Auto-select")}</option>
                {bodies.map((body) => (
                  <option key={body.id} value={body.id}>{body.name} · {body.code}</option>
                ))}
              </select>
              <Icon name="next" size={20} />
            </div>
          ) : covers.isError ? (
            <div className="sheet-error-box" role="alert">
              {t("Не удалось загрузить кузова BMW.", "Could not load BMW body styles.")}
              <button type="button" className="sheet-retry-btn" disabled={covers.isFetching}
                onClick={() => void covers.refetch()}>{t("Повторить", "Retry")}</button>
            </div>
          ) : <p className="pwa-hint-cell" role="status">{t("Загружаем кузова…", "Loading body styles…")}</p>}
          {car.coverSource === "custom" && (
            <p className="passport-note">{t("Обложка появится, когда вы уберёте своё фото.", "Remove your photo to see the cover.")}</p>
          )}
          {coverError && <div className="sheet-error-box" role="alert">{coverError}</div>}
        </div>
      </div>}

      {/* Car photo section */}
      <div ref={photoSectionRef} className="car-photo-settings" tabIndex={-1} role="group" aria-labelledby="car-photo-label">
        <h3 className="form-group-label" id="car-photo-label"><CameraIcon size={18} /> {t("Фото на главном экране", "Home screen photo")}</h3>
        <div className="form-group">
          {photoSrc && (unavailablePhoto === photoSrc ? (
            <p className="pwa-hint-cell" role="status">
              {t("Предпросмотр недоступен. Можно скачать оригинал.", "Preview unavailable. Download the original instead.")}{" "}
              <button type="button" className="sheet-retry-btn" onClick={() => setUnavailablePhoto(null)}>{t("Повторить", "Retry")}</button>
            </p>
          ) : (
            <div className="car-photo-preview">
              <img
                src={photoSrc}
                alt={car.name}
                style={photoFrame(car)}
                onError={() => setUnavailablePhoto(photoSrc)}
              />
            </div>
          ))}

          <div className="car-photo-actions">
            <label className="upload-label-btn btn-control">
              <CameraIcon size={15} />
              <span>
                {uploadPhoto.isPending
                  ? t("Загружаем…", "Loading…")
                  : car.photoUrl
                    ? t("Заменить фото", "Replace photo")
                    : t("Выбрать фото", "Choose photo")}
              </span>
              <input
                type="file"
                accept="image/jpeg,image/png,image/webp"
                className="sr-only"
                disabled={carLocked || photoBusy}
                onChange={(e) => void handlePhotoChange(e)}
              />
            </label>

            {studioStatus.data?.available && (
              car.photoUrl ? (
                <button
                  type="button"
                  className="upload-label-btn btn-control"
                  disabled={carLocked || photoBusy || generateStudioPreview.isPending || applyStudioCover.isPending}
                  onClick={() => void handleStudioGenerate()}
                >
                  <span>
                    {generateStudioPreview.isPending ? t("Обрабатываем в ChatGPT…", "Processing in ChatGPT…") : t("В студийный стиль (ИИ)", "Apply studio style (AI)")}
                  </span>
                </button>
              ) : (
                <label className="upload-label-btn btn-control">
                  <span>
                    {generateStudioPreview.isPending ? t("Обрабатываем в ChatGPT…", "Processing in ChatGPT…") : t("Студийное фото (ИИ)", "Studio photo (AI)")}
                  </span>
                  <input
                    type="file"
                    accept="image/jpeg,image/png,image/webp"
                    className="sr-only"
                    disabled={carLocked || photoBusy || generateStudioPreview.isPending || applyStudioCover.isPending}
                    onChange={(e) => void handleStudioFileChange(e)}
                  />
                </label>
              )
            )}

            {car.photoUrl && (
              <a href={api.carPhotoDownloadUrl} className="upload-label-btn btn-control" download>
                <DownloadIcon size={15} />
                {t("Скачать оригинал", "Download original")}
              </a>
            )}
            {car.photoUrl ? (
              <button
                type="button"
                className="inline-danger-btn"
                disabled={carLocked || photoBusy}
                onClick={() => void handleDeletePhoto()}
              >
                {bmw && car.coverSource === "custom" ? t("Вернуть обложку каталога", "Restore catalog cover") : t("Удалить", "Delete")}
              </button>
            ) : null}
          </div>

          {studioPreview && (
            <div className="studio-ai-preview">
              <StudioLightsEditor
                key={studioPreview.previewId}
                src={studioPreview.previewDataUrl}
                alt={t("Предпросмотр студийной обложки", "Studio cover preview")}
                lights={previewLights}
                onChange={setPreviewLights}
              />
              <div className="studio-ai-preview-actions">
                <button
                  type="button"
                  className="sheet-primary-btn"
                  disabled={applyStudioCover.isPending}
                  onClick={() => void handleApplyStudioPreview()}
                >
                  {applyStudioCover.isPending ? t("Сохраняем…", "Saving…") : t("Установить обложку", "Apply cover")}
                </button>
                <button
                  type="button"
                  className="upload-label-btn btn-control"
                  disabled={applyStudioCover.isPending}
                  onClick={() => {
                    setStudioPreview(null);
                    setPreviewLights([]);
                  }}
                >
                  {t("Отмена", "Cancel")}
                </button>
              </div>
            </div>
          )}

          {car.studioCover && car.photoStyle === "studio" && !studioPreview && (
            <div className="studio-saved-lights">
              <button
                type="button"
                className="upload-label-btn btn-control"
                disabled={carLocked || photoBusy}
                onClick={openLightsEditor}
              >
                {t("Настроить фары", "Adjust headlights")}
              </button>
              {lightsEditorOpen && (
                <div className="studio-lights-panel">
                  <StudioLightsEditor
                    key={`${car.id}:${photoRevision}`}
                    src={photoRevision}
                    alt={car.name}
                    lights={editingLights}
                    onChange={setEditingLights}
                  />
                  <div className="studio-lights-panel-actions">
                    <button
                      type="button"
                      className="sheet-primary-btn"
                      disabled={carLocked || photoBusy}
                      onClick={() => void handleSaveLights()}
                    >
                      {updateCar.isPending ? t("Сохраняем…", "Saving…") : t("Сохранить", "Save")}
                    </button>
                    <button
                      type="button"
                      className="upload-label-btn btn-control"
                      disabled={updateCar.isPending}
                      onClick={() => setLightsEditorOpen(false)}
                    >
                      {t("Отмена", "Cancel")}
                    </button>
                  </div>
                </div>
              )}
            </div>
          )}

          {photoError && <div className="sheet-error-box" role="alert">{photoError}</div>}
          {car.photoUrl ? (
            <>
              <div className="form-cell">
                <label>{t("Стиль", "Style")}</label>
                <div className="mini-seg" role="group" aria-label={t("Стиль карточки", "Card style")}>
                  <button
                    type="button"
                    disabled={carLocked || photoBusy}
                    aria-pressed={car.photoStyle === "cover"}
                    onClick={() => void changePhotoLayout({ photoStyle: "cover" })}
                  >
                    {t("Обложка", "Cover")}
                  </button>
                  <button
                    type="button"
                    disabled={carLocked || photoBusy}
                    aria-pressed={car.photoStyle === "studio"}
                    onClick={() => void changePhotoLayout({ photoStyle: "studio" })}
                  >
                    {t("Студия", "Studio")}
                  </button>
                </div>
              </div>

              <div className="form-cell">
                <label>{t("Кадрирование", "Crop")}</label>
                <div className="mini-seg" role="group" aria-label={t("Фокус фото", "Photo focus")}>
                  {FOCAL_PRESETS.map((preset) => {
                    const isClosest =
                      Math.abs(car.photoFocalY - preset.value) <=
                      Math.min(
                        ...FOCAL_PRESETS.map((p) => Math.abs(car.photoFocalY - p.value)),
                      );
                    return (
                      <button
                        key={preset.value}
                        type="button"
                        disabled={carLocked || photoBusy}
                        aria-pressed={isClosest}
                        onClick={() => void changePhotoLayout({ photoFocalY: preset.value })}
                      >
                        {preset.label}
                      </button>
                    );
                  })}
                </div>
              </div>
            </>
          ) : null}
        </div>
      </div>

      {/* Car profile section */}
      <form className="car-profile" onSubmit={handleProfileSubmit} onChange={() => setProfileError(null)}>
        <div>
          <h3 className="form-group-label"><CarIcon size={18} /> {t("Профиль машины", "Car profile")}</h3>
          <div className="form-group">
            <div className="form-cell">
              <label htmlFor="car-name">{t("Модель", "Model")}</label>
              <input
                id="car-name"
                aria-invalid={!name.trim() || undefined}
                aria-describedby={!name.trim() ? "car-name-error" : undefined}
                disabled={carLocked || savingProfile}
                type="text"
                maxLength={80}
                placeholder="VW Tiguan"
                value={name}
                onChange={(e) => setName(e.target.value)}
              />
            </div>
            {!name.trim() && <p id="car-name-error" className="car-field-error" role="alert">{t("Укажите название машины.", "Enter a car name.")}</p>}
            <div className="form-cell">
              <label htmlFor="car-spec">{t("Версия", "Version")}</label>
              <input
                id="car-spec"
                disabled={carLocked || savingProfile}
                type="text"
                maxLength={80}
                placeholder="2.0 TSI"
                value={spec}
                onChange={(e) => setSpec(e.target.value)}
              />
            </div>
            <div className="form-cell">
              <label htmlFor="car-plate">{t("Госномер", "License plate")}</label>
              <input
                id="car-plate"
                disabled={carLocked || savingProfile}
                type="text"
                maxLength={24}
                placeholder={t("А 418 МР 777", "A 418 MP 777")}
                value={plate}
                onChange={(e) => setPlate(e.target.value)}
              />
            </div>
          </div>
        </div>

        {profileError && <div className="sheet-error-box" role="alert">{profileError}</div>}
        {profileDirty ? (
          <button
            type="submit"
            className="sheet-primary-btn"
            disabled={carLocked || savingProfile || !name.trim() || updateCar.isPending}
          >
            {updateCar.isPending ? t("Сохраняем…", "Saving…") : t("Сохранить данные машины", "Save car details")}
          </button>
        ) : null}
      </form>

      {/* Subtle theme toggle */}
      <div>
        <h3 className="form-group-label"><Icon name="sun" size={17} /> {t("Оформление", "Appearance")}</h3>
        <div className="form-group">
          <div className="form-cell">
            <label>{t("Тема", "Theme")}</label>
            <div className="mini-seg" role="group" aria-label={t("Тема оформления", "Theme")}>
              {(
                [
                  ["system", t("Авто", "Auto")],
                  ["light", t("Светлая", "Light")],
                  ["dark", t("Тёмная", "Dark")],
                ] as const
              ).map(([value, label]) => (
                <button
                  key={value}
                  type="button"
                  aria-pressed={themePref === value}
                  onClick={() => onChangeTheme(value)}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>
        </div>
      </div>

      {/* PWA Install helper (shown only in installable browser / iOS Safari) */}
      {installState.kind === "prompt" || installState.kind === "ios-manual" ? (
        <div>
          <h3 className="form-group-label">{t("Приложение", "App")}</h3>
          <div className="form-group">
            {installState.kind === "prompt" ? (
              <button
                type="button"
                className="pwa-install-row"
                onClick={() => {
                  void installState.promptInstall?.().then((accepted) => {
                    if (accepted) {
                      onNotify(t("Чек-ин установлен на экран «Домой»", "Check-in is on your home screen"));
                    }
                  });
                }}
              >
                <span>{t("Установить на экран «Домой»", "Add to home screen")}</span>
                <span className="chevron">
                  <ChevronRightIcon />
                </span>
              </button>
            ) : (
              <div className="pwa-hint-cell">
                {t("В Safari нажмите «Поделиться» → «На экран „Домой“»", "In Safari tap Share → Add to Home Screen")}
              </div>
            )}
          </div>
        </div>
      ) : null}

      <div className="car-data">
        <h3 className="form-group-label">{t("Данные машины", "Car details")}</h3>
        <div className="form-group">
          <a
            href={api.exportExpensesCsvUrl()}
            download="checkin-expenses.csv"
            className="pwa-install-row"
          >
            <span>
              <DownloadIcon size={15} />
              <span>{t("Скачать расходы таблицей", "Download expense spreadsheet")}</span>
            </span>
            <span className="chevron">
              <ChevronRightIcon />
            </span>
          </a>
          <button
            type="button"
            className="pwa-install-row btn-control mcp-toggle"
            aria-expanded={advancedDataOpen}
            aria-controls={advancedDataId}
            onClick={() => setAdvancedDataOpen(!advancedDataOpen)}
          >
            <span>{t("Для продвинутых", "Advanced")}</span>
            <span className="chevron" aria-hidden="true">
              <ChevronRightIcon />
            </span>
          </button>
          {advancedDataOpen && (
            <div id={advancedDataId}>
              <button type="button" className="pwa-install-row btn-control" onClick={exportExcel} disabled={excelBusy}>
                <span><DownloadIcon size={15} /><span>{excelBusy ? t("Готовим Excel…", "Preparing Excel…") : t("Скачать расходы в Excel", "Download expenses as Excel")}</span></span>
              </button>
              {excelError && <p className="car-field-error" role="alert">{excelError}</p>}
              <button type="button" className="pwa-install-row btn-control" onClick={onImportCsv}
                disabled={carLocked || !!car.archivedAt}>
                <span>
                  <UploadIcon size={15} />
                  <span>{t("Загрузить расходы из таблицы", "Upload expense spreadsheet")}</span>
                </span>
                <span className="chevron"><ChevronRightIcon /></span>
              </button>
            </div>
          )}
        </div>
        <p className="sheet-section-note">{t("В блоке «Для продвинутых» можно перенести архив из другого приложения или своей таблицы.", "Use Advanced to import an archive from another app or spreadsheet.")}</p>
      </div>
    </DraggableSheet>
  );
}
