import type { Dispatch, RefObject, SetStateAction } from "react";
import { useEffect, useState, type ChangeEvent } from "react";
import type { CarPhotoStyle, CarResponse, StudioCoverPreviewResponse, StudioLight } from "@shared/types";
import { getErrorMessage } from "../../../lib/api.ts";
import { displayCarName } from "../../../lib/car-name.ts";
import { useCarScope } from "../../../lib/car-scope.ts";
import { t } from "../../../lib/i18n.ts";
import type { CarSheetFocus } from "../useCarDetails.ts";
import {
  useApplyStudioCoverMutation,
  useDeleteCarPhotoMutation,
  useGenerateStudioCoverPreviewMutation,
  useStudioCoverStatusQuery,
  useUpdateCarMutation,
  useUploadCarPhotoMutation,
} from "../../../lib/queries.ts";
import { photoFrame } from "../../../components/CarCover.tsx";
import { Icon } from "../../../ui/Icon.tsx";
import { StudioLightsEditor } from "../../../components/StudioLightsEditor.tsx";

const MAX_PHOTO_BYTES = 8 * 1024 * 1024;
const ALLOWED_MIME = new Set(["image/jpeg", "image/png", "image/webp"]);

const FOCAL_PRESETS = [
  { label: t("CarSheet.higher"), value: 28 },
  { label: t("CarSheet.center"), value: 55 },
  { label: t("CarSheet.lower"), value: 78 },
] as const;

interface CarPhotoSectionProps {
  open: boolean;
  focusSection: CarSheetFocus;
  car: CarResponse;
  bmw: boolean;
  carLocked: boolean;
  updateCar: ReturnType<typeof useUpdateCarMutation>;
  uploadPhoto: ReturnType<typeof useUploadCarPhotoMutation>;
  deletePhoto: ReturnType<typeof useDeleteCarPhotoMutation>;
  generateStudioPreview: ReturnType<typeof useGenerateStudioCoverPreviewMutation>;
  applyStudioCover: ReturnType<typeof useApplyStudioCoverMutation>;
  studioPreview: StudioCoverPreviewResponse | null;
  setStudioPreview: Dispatch<SetStateAction<StudioCoverPreviewResponse | null>>;
  previewLights: StudioLight[];
  setPreviewLights: Dispatch<SetStateAction<StudioLight[]>>;
  sectionRef: RefObject<HTMLDivElement | null>;
  onNotify: (message: string) => void;
}

export function CarPhotoSection({
  open,
  focusSection,
  car,
  bmw,
  carLocked,
  updateCar,
  uploadPhoto,
  deletePhoto,
  generateStudioPreview,
  applyStudioCover,
  studioPreview,
  setStudioPreview,
  previewLights,
  setPreviewLights,
  sectionRef,
  onNotify,
}: CarPhotoSectionProps) {
  const { api } = useCarScope();
  const [photoError, setPhotoError] = useState<string | null>(null);
  const [unavailablePhoto, setUnavailablePhoto] = useState<string | null>(null);
  const [lightsEditorOpen, setLightsEditorOpen] = useState(false);
  const [editingLights, setEditingLights] = useState<StudioLight[]>([]);
  const photoSrc = car.photoPreviewUrl ?? car.photoUrl;
  const studioStatus = useStudioCoverStatusQuery(open && !carLocked);
  const photoBusy = uploadPhoto.isPending || deletePhoto.isPending || updateCar.isPending;
  const photoRevision = car.photoPreviewUrl ?? car.photoUrl ?? "";

  useEffect(() => {
    if (!open) return;
    setPhotoError(null);
    setLightsEditorOpen(false);
    setEditingLights([]);
  }, [open, focusSection]);

  useEffect(() => {
    setLightsEditorOpen(false);
    setEditingLights([]);
  }, [car.id, photoRevision]);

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

  return (
    <div ref={sectionRef} className="car-photo-settings scroll-mt-2 rounded-card" tabIndex={-1} role="group" aria-labelledby="car-photo-label">
      <h3 className="form-group-label" id="car-photo-label"><Icon name="camera" size={18} /> {t("CarSheet.homeScreenPhoto")}</h3>
      <div className="form-group">
        {photoSrc && (unavailablePhoto === photoSrc ? (
          <p className="pwa-hint-cell" role="status">
            {t("CarSheet.previewUnavailableDownloadTheOriginalInstead")}{" "}
            <button type="button" className="sheet-retry-btn min-h-tap shrink-0" onClick={() => setUnavailablePhoto(null)}>{t("CarSheet.retry")}</button>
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

        <div className="car-photo-actions flex items-center justify-between gap-2">
          <label className="upload-label-btn btn-control">
            <Icon name="camera" size={15} />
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
              <Icon name="download" size={15} />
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
          <div className="studio-ai-preview grid gap-3 p-3">
            <StudioLightsEditor
              key={studioPreview.previewId}
              src={studioPreview.previewDataUrl}
              alt={t("CarSheet.studioCoverPreview")}
              lights={previewLights}
              onChange={setPreviewLights}
            />
            <div className="studio-ai-preview-actions flex flex-wrap gap-2">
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
          <div className="studio-saved-lights grid gap-2">
            <button
              type="button"
              className="upload-label-btn btn-control"
              disabled={carLocked || photoBusy}
              onClick={openLightsEditor}
            >
              {t("CarSheet.adjustHeadlights")}
            </button>
            {lightsEditorOpen && (
              <div className="studio-lights-panel grid gap-3 rounded-card p-3">
                <StudioLightsEditor
                  key={`${car.id}:${photoRevision}`}
                  src={photoRevision}
                  alt={displayCarName(car.name)}
                  lights={editingLights}
                  onChange={setEditingLights}
                />
                <div className="studio-lights-panel-actions flex flex-wrap gap-2">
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
  );
}
