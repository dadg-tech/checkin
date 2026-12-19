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
  { label: "Выше", value: 28 },
  { label: "Центр", value: 55 },
  { label: "Ниже", value: 78 },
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
      onNotify("Данные машины сохранены");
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
      setPhotoError("Поддерживаются только изображения JPEG, PNG или WebP");
      return;
    }
    if (file.size > MAX_PHOTO_BYTES) {
      setPhotoError("Размер фото не должен превышать 8 МБ");
      return;
    }

    setPhotoError(null);
    try {
      await uploadPhoto.mutateAsync(file);
      onNotify("Фото машины обновлено");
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
      onNotify("Фото удалено");
    } catch (err) {
      setPhotoError(getErrorMessage(err));
    }
  }

  async function handleStudioGenerate(file?: File) {
    if (file) {
      if (file.type && !ALLOWED_MIME.has(file.type)) {
        setPhotoError("Поддерживаются только изображения JPEG, PNG или WebP");
        return;
      }
      if (file.size > MAX_PHOTO_BYTES) {
        setPhotoError("Размер фото не должен превышать 8 МБ");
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
      onNotify("Студийная обложка установлена");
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
      onNotify("Подсветка фар сохранена");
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
      onNotify(coverCatalogId ? "Выбран кузов BMW" : "Включён автоматический подбор кузова");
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
      title="Автомобиль"
      onClose={onClose}
      bottomAction={
        <button type="button" className="sheet-primary-btn" onClick={onClose}>
          Готово
        </button>
      }
    >
      <button type="button" className="setup-invite" onClick={onOpenGuide}>
        <Icon name="layers" />
        <span>Обновлённый интерфейс</span>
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
              <span>Шпаргалка по машине</span>
            </span>
            <span className="chevron"><ChevronRightIcon /></span>
          </button>
        </div>
      ) : null}

      {/* Odometer section */}
      <div>
        <h3 className="form-group-label car-odometer-heading">
          <span><Icon name="gauge" size={17} /> Пробег, км</span>
          {car.odometerUpdatedAt ? (
            <span>Последний замер {formatDateRu(car.odometerUpdatedAt, currentYear)}</span>
          ) : null}
        </h3>
        <div className="form-group">
          <form className="odo-inline-row" onSubmit={handleOdometerSubmit}>
            <label htmlFor="car-odo-input" className="sr-only">
              Текущий пробег в километрах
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
              {odometerSaving ? "…" : "Обновить"}
            </button>
          </form>

          {(invalidOdometer || odometerError) && (
            <p className="car-field-error" role="alert" id="car-odo-error">
              {odometerError ?? "Укажите целое число от 1 до 9 999 999 км."}
            </p>
          )}
          {odometerQuery.isError && (
            <div className="sheet-error-box" role="alert">
              Не удалось загрузить историю пробега.
              <button type="button" className="sheet-retry-btn" disabled={odometerQuery.isFetching}
                onClick={() => void odometerQuery.refetch()}>Повторить</button>
            </div>
          )}
          {queue.operations.filter((operation) => operation.carId === carId &&
            operation.payload.kind === "odometer" && operation.state.status !== "synced").map((operation) => (
            <p key={operation.seq} className="maintenance-note" role="status">
              {operation.payload.kind === "odometer"
                ? `${formatOdometerKm(operation.payload.body.odometerKm)} · ${
                  operation.state.status === "failed" ? "Не отправлено" : "Ждёт отправки"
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
                {{ expense: "Из расхода", service: "Из работы", manual: "Вручную" }[reading.source]}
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
        <h3 id="car-cover-label" className="form-group-label"><CarIcon size={18} /> Кузов</h3>
        <div className="form-group">
          {carLocked ? (
            <div className="form-cell"><span>Обложка</span><span>{car.bodyCode || "Автоподбор"}</span></div>
          ) : covers.data ? (
            <div className="car-cover-select">
              <select
                aria-label="Кузова BMW"
                value={currentBody?.id ?? ""}
                onChange={(event) => void changeCover(event.target.value)}
                disabled={updateCar.isPending}
              >
                <option value="">Автоподбор</option>
                {bodies.map((body) => (
                  <option key={body.id} value={body.id}>{body.name} · {body.code}</option>
                ))}
              </select>
              <Icon name="next" size={20} />
            </div>
          ) : covers.isError ? (
            <div className="sheet-error-box" role="alert">
              Не удалось загрузить кузова BMW.
              <button type="button" className="sheet-retry-btn" disabled={covers.isFetching}
                onClick={() => void covers.refetch()}>Повторить</button>
            </div>
          ) : <p className="pwa-hint-cell" role="status">Загружаем кузова…</p>}
          {car.coverSource === "custom" && (
            <p className="passport-note">Обложка появится, когда вы уберёте своё фото.</p>
          )}
          {coverError && <div className="sheet-error-box" role="alert">{coverError}</div>}
        </div>
      </div>}

      {/* Car photo section */}
      <div ref={photoSectionRef} className="car-photo-settings" tabIndex={-1} role="group" aria-labelledby="car-photo-label">
        <h3 className="form-group-label" id="car-photo-label"><CameraIcon size={18} /> Фото на главном экране</h3>
        <div className="form-group">
          {photoSrc && (unavailablePhoto === photoSrc ? (
            <p className="pwa-hint-cell" role="status">
              Предпросмотр недоступен. Можно скачать оригинал.{" "}
              <button type="button" className="sheet-retry-btn" onClick={() => setUnavailablePhoto(null)}>Повторить</button>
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
                  ? "Загружаем…"
                  : car.photoUrl
                    ? "Заменить фото"
                    : "Выбрать фото"}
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
                    {generateStudioPreview.isPending ? "Обрабатываем в ChatGPT…" : "В студийный стиль (ИИ)"}
                  </span>
                </button>
              ) : (
                <label className="upload-label-btn btn-control">
                  <span>
                    {generateStudioPreview.isPending ? "Обрабатываем в ChatGPT…" : "Студийное фото (ИИ)"}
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
                Скачать оригинал
              </a>
            )}
            {car.photoUrl ? (
              <button
                type="button"
                className="inline-danger-btn"
                disabled={carLocked || photoBusy}
                onClick={() => void handleDeletePhoto()}
              >
                {bmw && car.coverSource === "custom" ? "Вернуть обложку каталога" : "Удалить"}
              </button>
            ) : null}
          </div>

          {studioPreview && (
            <div className="studio-ai-preview">
              <StudioLightsEditor
                key={studioPreview.previewId}
                src={studioPreview.previewDataUrl}
                alt="Предпросмотр студийной обложки"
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
                  {applyStudioCover.isPending ? "Сохраняем…" : "Установить обложку"}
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
                  Отмена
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
                Настроить фары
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
                      {updateCar.isPending ? "Сохраняем…" : "Сохранить"}
                    </button>
                    <button
                      type="button"
                      className="upload-label-btn btn-control"
                      disabled={updateCar.isPending}
                      onClick={() => setLightsEditorOpen(false)}
                    >
                      Отмена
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
                <label>Стиль</label>
                <div className="mini-seg" role="group" aria-label="Стиль карточки">
                  <button
                    type="button"
                    disabled={carLocked || photoBusy}
                    aria-pressed={car.photoStyle === "cover"}
                    onClick={() => void changePhotoLayout({ photoStyle: "cover" })}
                  >
                    Обложка
                  </button>
                  <button
                    type="button"
                    disabled={carLocked || photoBusy}
                    aria-pressed={car.photoStyle === "studio"}
                    onClick={() => void changePhotoLayout({ photoStyle: "studio" })}
                  >
                    Студия
                  </button>
                </div>
              </div>

              <div className="form-cell">
                <label>Кадрирование</label>
                <div className="mini-seg" role="group" aria-label="Фокус фото">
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
          <h3 className="form-group-label"><CarIcon size={18} /> Профиль машины</h3>
          <div className="form-group">
            <div className="form-cell">
              <label htmlFor="car-name">Модель</label>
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
            {!name.trim() && <p id="car-name-error" className="car-field-error" role="alert">Укажите название машины.</p>}
            <div className="form-cell">
              <label htmlFor="car-spec">Версия</label>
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
              <label htmlFor="car-plate">Госномер</label>
              <input
                id="car-plate"
                disabled={carLocked || savingProfile}
                type="text"
                maxLength={24}
                placeholder="А 418 МР 777"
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
            {updateCar.isPending ? "Сохраняем…" : "Сохранить данные машины"}
          </button>
        ) : null}
      </form>

      {/* Subtle theme toggle */}
      <div>
        <h3 className="form-group-label"><Icon name="sun" size={17} /> Оформление</h3>
        <div className="form-group">
          <div className="form-cell">
            <label>Тема</label>
            <div className="mini-seg" role="group" aria-label="Тема оформления">
              {(
                [
                  ["system", "Авто"],
                  ["light", "Светлая"],
                  ["dark", "Тёмная"],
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
          <h3 className="form-group-label">Приложение</h3>
          <div className="form-group">
            {installState.kind === "prompt" ? (
              <button
                type="button"
                className="pwa-install-row"
                onClick={() => {
                  void installState.promptInstall?.().then((accepted) => {
                    if (accepted) {
                      onNotify("Чек-ин установлен на экран «Домой»");
                    }
                  });
                }}
              >
                <span>Установить на экран «Домой»</span>
                <span className="chevron">
                  <ChevronRightIcon />
                </span>
              </button>
            ) : (
              <div className="pwa-hint-cell">
                В Safari нажмите «Поделиться» → «На экран „Домой“»
              </div>
            )}
          </div>
        </div>
      ) : null}

      <div className="car-data">
        <h3 className="form-group-label">Данные машины</h3>
        <div className="form-group">
          <a
            href={api.exportExpensesCsvUrl()}
            download="checkin-expenses.csv"
            className="pwa-install-row"
          >
            <span>
              <DownloadIcon size={15} />
              <span>Скачать расходы таблицей</span>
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
            <span>Для продвинутых</span>
            <span className="chevron" aria-hidden="true">
              <ChevronRightIcon />
            </span>
          </button>
          {advancedDataOpen && (
            <div id={advancedDataId}>
              <button type="button" className="pwa-install-row btn-control" onClick={onImportCsv}
                disabled={carLocked || !!car.archivedAt}>
                <span>
                  <UploadIcon size={15} />
                  <span>Загрузить расходы из таблицы</span>
                </span>
                <span className="chevron"><ChevronRightIcon /></span>
              </button>
            </div>
          )}
        </div>
        <p className="sheet-section-note">В блоке «Для продвинутых» можно перенести архив из другого приложения или своей таблицы.</p>
      </div>
    </DraggableSheet>
  );
}
