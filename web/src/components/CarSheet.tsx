import { displayCarName, storedCarName } from "../lib/car-name.ts";
import { RecoveryGuide } from "./RecoveryGuide.tsx";
import { JournalTransfer } from "./JournalTransfer.tsx";
import { PwaPanel } from "./PwaPanel.tsx";
import { ReadingInput } from "./ReadingInput.tsx";
import { regional } from "../lib/regional.ts";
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
  { label: t("CarSheet.higher"), value: 28 },
  { label: t("CarSheet.center"), value: 55 },
  { label: t("CarSheet.lower"), value: 78 },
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
  const { api, carId, currency } = useCarScope();
  const queue = useOfflineQueue();
  const [odometerInput, setOdometerInput] = useState("");
  const [name, setName] = useState(displayCarName(car.name));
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
    setName(displayCarName(car.name));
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
    storedCarName(name, car.name) !== car.name ||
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
          onNotify(t("CarSheet.mileageSavedOnThisDeviceFormatOdometerKm", { formatOdometerKm: formatOdometerKm(parsedOdo) }));
        } catch (err) {
          setOdometerError(getErrorMessage(err));
        }
        return;
      }
      try {
        await createOdometer.mutateAsync({ body, idempotencyKey: id });
        onNotify(t("CarSheet.mileageUpdatedFormatOdometerKm", { formatOdometerKm: formatOdometerKm(parsedOdo) }));
      } catch (err) {
        if (isRetryableWriteError(err)) {
          try {
            await queue.enqueueOdometer({ id, carId, carName: car.name, body, afterFailure: err });
            onNotify(t("CarSheet.mileageSavedOnThisDeviceFormatOdometerKm", { formatOdometerKm: formatOdometerKm(parsedOdo) }));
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
    const trimmedName = storedCarName(name, car.name);
    if (carLocked || updateCar.isPending || !trimmedName || savingProfile) return;
    setProfileError(null);
    try {
      await updateCar.mutateAsync({
        name: trimmedName,
        spec: spec.trim(),
        plate: plate.trim(),
      });
      onNotify(t("CarSheet.carDetailsSaved"));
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
      setPhotoError(t("CarSheet.onlyJPEGPNGOrWebPImagesAreSupported"));
      return;
    }
    if (file.size > MAX_PHOTO_BYTES) {
      setPhotoError(t("CarSheet.photosMustBe8MBOrSmaller"));
      return;
    }

    setPhotoError(null);
    try {
      await uploadPhoto.mutateAsync(file);
      onNotify(t("CarSheet.carPhotoUpdated"));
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
      onNotify(t("CarSheet.photoDeleted"));
    } catch (err) {
      setPhotoError(getErrorMessage(err));
    }
  }

  async function handleStudioGenerate(file?: File) {
    if (file) {
      if (file.type && !ALLOWED_MIME.has(file.type)) {
        setPhotoError(t("CarSheet.onlyJPEGPNGOrWebPImagesAreSupported"));
        return;
      }
      if (file.size > MAX_PHOTO_BYTES) {
        setPhotoError(t("CarSheet.photosMustBe8MBOrSmaller"));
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
      onNotify(t("CarSheet.studioCoverApplied"));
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
      onNotify(t("CarSheet.headlightsSaved"));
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
      onNotify(coverCatalogId ? t("CarSheet.bmwBodySelected") : t("CarSheet.automaticBodySelectionEnabled"));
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
      title={t("CarSheet.car")}
      onClose={onClose}
      bottomAction={
        <button type="button" className="sheet-primary-btn" onClick={onClose}>
          {t("CarSheet.done")}
        </button>
      }
    >
      <button type="button" className="setup-invite" onClick={onOpenGuide}>
        <Icon name="layers" />
        <span>{t("CarSheet.updatedInterface")}</span>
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
              <span>{t("CarSheet.carQuickFacts")}</span>
            </span>
            <span className="chevron"><ChevronRightIcon /></span>
          </button>
        </div>
      ) : null}

      {/* Odometer section */}
      <div>
        <h3 className="form-group-label car-odometer-heading">
          <span><Icon name="gauge" size={17} /> {regional.distance === "mi" ? t("CarSheet.mileageMi") : t("CarSheet.mileageKm")}</span>
          {car.odometerUpdatedAt ? (
            <span>{t("CarSheet.lastReading")} {formatDateRu(car.odometerUpdatedAt, currentYear)}</span>
          ) : null}
        </h3>
        <div className="form-group">
          <form className="odo-inline-row" onSubmit={handleOdometerSubmit}>
            <label htmlFor="car-odo-input" className="sr-only">
              {regional.distance === "mi" ? t("CarSheet.currentMileageMi") : t("CarSheet.currentMileageInKilometers")}
            </label>
            <ReadingInput unit={regional.distance}
              ref={odoInputRef}
              id="car-odo-input"
              type="text"
              inputMode="numeric"
              enterKeyHint="done"
              placeholder={regional.distance === "mi" ? "52 320" : "84 200"}
              disabled={readOnly}
              readOnly={odometerSaving}
              aria-invalid={invalidOdometer || undefined}
              aria-describedby={invalidOdometer || odometerError ? "car-odo-error" : undefined}
              value={odometerInput}
              onReading={(reading) => {
                setOdometerInput(reading);
                setOdometerError(null);
              }}
            />
            <button
              type="submit"
              className="odo-save-btn"
              disabled={readOnly || parsedOdo === null || odometerSaving}
            >
              {odometerSaving ? "…" : t("CarSheet.update")}
            </button>
          </form>

          {(invalidOdometer || odometerError) && (
            <p className="car-field-error" role="alert" id="car-odo-error">
              {odometerError ?? t("CarSheet.enterAWholeNumberFrom1To9")}
            </p>
          )}
          {odometerQuery.isError && (
            <div className="sheet-error-box" role="alert">
              {t("CarSheet.couldNotLoadMileageHistory")}
              <button type="button" className="sheet-retry-btn" disabled={odometerQuery.isFetching}
                onClick={() => void odometerQuery.refetch()}>{t("CarSheet.retry")}</button>
            </div>
          )}
          {queue.operations.filter((operation) => operation.carId === carId &&
            operation.payload.kind === "odometer" && operation.state.status !== "synced").map((operation) => (
            <p key={operation.seq} className="maintenance-note" role="status">
              {operation.payload.kind === "odometer"
                ? `${formatOdometerKm(operation.payload.body.odometerKm)} · ${
                  operation.state.status === "failed" ? t("CarSheet.unsent") : t("CarSheet.pending")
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
                {{ expense: t("CarSheet.fromExpense"), service: t("CarSheet.fromService"), manual: t("CarSheet.manual") }[reading.source]}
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
        <h3 id="car-cover-label" className="form-group-label"><CarIcon size={18} /> {t("CarSheet.body")}</h3>
        <div className="form-group">
          {carLocked ? (
            <div className="form-cell"><span>{t("CarSheet.cover")}</span><span>{car.bodyCode || t("CarSheet.autoSelect")}</span></div>
          ) : covers.data ? (
            <div className="car-cover-select">
              <select
                aria-label={t("CarSheet.bmwBodyStyles")}
                value={currentBody?.id ?? ""}
                onChange={(event) => void changeCover(event.target.value)}
                disabled={updateCar.isPending}
              >
                <option value="">{t("CarSheet.autoSelect")}</option>
                {bodies.map((body) => (
                  <option key={body.id} value={body.id}>{body.name} · {body.code}</option>
                ))}
              </select>
              <Icon name="next" size={20} />
            </div>
          ) : covers.isError ? (
            <div className="sheet-error-box" role="alert">
              {t("CarSheet.couldNotLoadBMWBodyStyles")}
              <button type="button" className="sheet-retry-btn" disabled={covers.isFetching}
                onClick={() => void covers.refetch()}>{t("CarSheet.retry")}</button>
            </div>
          ) : <p className="pwa-hint-cell" role="status">{t("CarSheet.loadingBodyStyles")}</p>}
          {car.coverSource === "custom" && (
            <p className="passport-note">{t("CarSheet.removeYourPhotoToSeeTheCover")}</p>
          )}
          {coverError && <div className="sheet-error-box" role="alert">{coverError}</div>}
        </div>
      </div>}

      {/* Car photo section */}
      <div ref={photoSectionRef} className="car-photo-settings" tabIndex={-1} role="group" aria-labelledby="car-photo-label">
        <h3 className="form-group-label" id="car-photo-label"><CameraIcon size={18} /> {t("CarSheet.homeScreenPhoto")}</h3>
        <div className="form-group">
          {photoSrc && (unavailablePhoto === photoSrc ? (
            <p className="pwa-hint-cell" role="status">
              {t("CarSheet.previewUnavailableDownloadTheOriginalInstead")}{" "}
              <button type="button" className="sheet-retry-btn" onClick={() => setUnavailablePhoto(null)}>{t("CarSheet.retry")}</button>
            </p>
          ) : (
            <div className="car-photo-preview">
              <img
                src={photoSrc}
                alt={displayCarName(car.name)}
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
                  ? t("CarSheet.loading")
                  : car.photoUrl
                    ? t("CarSheet.replacePhoto")
                    : t("CarSheet.choosePhoto")}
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
                    {generateStudioPreview.isPending ? t("CarSheet.processingInChatGPT") : t("CarSheet.applyStudioStyleAI")}
                  </span>
                </button>
              ) : (
                <label className="upload-label-btn btn-control">
                  <span>
                    {generateStudioPreview.isPending ? t("CarSheet.processingInChatGPT") : t("CarSheet.studioPhotoAI")}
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
                {t("CarSheet.downloadOriginal")}
              </a>
            )}
            {car.photoUrl ? (
              <button
                type="button"
                className="inline-danger-btn"
                disabled={carLocked || photoBusy}
                onClick={() => void handleDeletePhoto()}
              >
                {bmw && car.coverSource === "custom" ? t("CarSheet.restoreCatalogCover") : t("CarSheet.delete")}
              </button>
            ) : null}
          </div>

          {studioPreview && (
            <div className="studio-ai-preview">
              <StudioLightsEditor
                key={studioPreview.previewId}
                src={studioPreview.previewDataUrl}
                alt={t("CarSheet.studioCoverPreview")}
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
                  {applyStudioCover.isPending ? t("CarSheet.saving") : t("CarSheet.applyCover")}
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
                  {t("CarSheet.cancel")}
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
                {t("CarSheet.adjustHeadlights")}
              </button>
              {lightsEditorOpen && (
                <div className="studio-lights-panel">
                  <StudioLightsEditor
                    key={`${car.id}:${photoRevision}`}
                    src={photoRevision}
                    alt={displayCarName(car.name)}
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
                      {updateCar.isPending ? t("CarSheet.saving") : t("CarSheet.save")}
                    </button>
                    <button
                      type="button"
                      className="upload-label-btn btn-control"
                      disabled={updateCar.isPending}
                      onClick={() => setLightsEditorOpen(false)}
                    >
                      {t("CarSheet.cancel")}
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
                <label>{t("CarSheet.style")}</label>
                <div className="mini-seg" role="group" aria-label={t("CarSheet.cardStyle")}>
                  <button
                    type="button"
                    disabled={carLocked || photoBusy}
                    aria-pressed={car.photoStyle === "cover"}
                    onClick={() => void changePhotoLayout({ photoStyle: "cover" })}
                  >
                    {t("CarSheet.cover")}
                  </button>
                  <button
                    type="button"
                    disabled={carLocked || photoBusy}
                    aria-pressed={car.photoStyle === "studio"}
                    onClick={() => void changePhotoLayout({ photoStyle: "studio" })}
                  >
                    {t("CarSheet.studio")}
                  </button>
                </div>
              </div>

              <div className="form-cell">
                <label>{t("CarSheet.crop")}</label>
                <div className="mini-seg" role="group" aria-label={t("CarSheet.photoFocus")}>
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
          <h3 className="form-group-label"><CarIcon size={18} /> {t("CarSheet.carProfile")}</h3>
          <div className="form-group">
            <div className="form-cell">
              <label htmlFor="car-name">{t("CarSheet.model")}</label>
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
            <p className="sheet-section-note">{t("CarSheet.accountingCurrency")} · {currency}</p>
            {!name.trim() && <p id="car-name-error" className="car-field-error" role="alert">{t("CarSheet.enterACarName")}</p>}
            <div className="form-cell">
              <label htmlFor="car-spec">{t("CarSheet.version")}</label>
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
              <label htmlFor="car-plate">{t("CarSheet.licensePlate")}</label>
              <input
                id="car-plate"
                disabled={carLocked || savingProfile}
                type="text"
                maxLength={24}
                placeholder={t("CarSheet.a418MP777")}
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
            {updateCar.isPending ? t("CarSheet.saving") : t("CarSheet.saveCarDetails")}
          </button>
        ) : null}
      </form>

      {/* Subtle theme toggle */}
      <div>
        <h3 className="form-group-label"><Icon name="sun" size={17} /> {t("CarSheet.appearance")}</h3>
        <div className="form-group">
          <div className="form-cell">
            <label>{t("CarSheet.theme")}</label>
            <div className="mini-seg" role="group" aria-label={t("CarSheet.theme2")}>
              {(
                [
                  ["system", t("CarSheet.auto")],
                  ["light", t("CarSheet.light")],
                  ["dark", t("CarSheet.dark")],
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

      <PwaPanel install={installState} online={queue.isOnline} />

      <div className="car-data">
        <h3 className="form-group-label">{t("CarSheet.carDetails")}</h3>
        <div className="form-group">
          <a
            href={api.exportExpensesCsvUrl()}
            download="checkin-expenses.csv"
            className="pwa-install-row"
          >
            <span>
              <DownloadIcon size={15} />
              <span>{t("CarSheet.downloadExpenseSpreadsheet")}</span>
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
            <span>{t("CarSheet.advanced")}</span>
            <span className="chevron" aria-hidden="true">
              <ChevronRightIcon />
            </span>
          </button>
          {advancedDataOpen && (
            <div id={advancedDataId}>
              <button type="button" className="pwa-install-row btn-control" onClick={exportExcel} disabled={excelBusy}>
                <span><DownloadIcon size={15} /><span>{excelBusy ? t("CarSheet.preparingExcel") : t("CarSheet.downloadExpensesAsExcel")}</span></span>
              </button>
              {excelError && <p className="car-field-error" role="alert">{excelError}</p>}
              <button type="button" className="pwa-install-row btn-control" onClick={onImportCsv}
                disabled={carLocked || !!car.archivedAt}>
                <span>
                  <UploadIcon size={15} />
                  <span>{t("CarSheet.uploadExpenseSpreadsheet")}</span>
                </span>
                <span className="chevron"><ChevronRightIcon /></span>
              </button>
            </div>
          )}
        </div>
        {!car.archivedAt && <JournalTransfer />}
        <RecoveryGuide pending={queue.counts.pending + queue.counts.failed}
          onImport={carLocked || car.archivedAt ? undefined : onImportCsv} />
      </div>
    </DraggableSheet>
  );
}
