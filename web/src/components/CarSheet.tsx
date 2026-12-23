import { displayCarName, storedCarName } from "../lib/car-name.ts";
import { PwaPanel } from "./PwaPanel.tsx";
import { t } from "../lib/i18n.ts";
import { useModuleFeatures } from "../lib/module-features.ts";
import { useEffect, useRef, useState, type FormEvent } from "react";
import type { UseQueryResult } from "@tanstack/react-query";
import type { CarResponse, OdometerListResponse, StudioCoverPreviewResponse, StudioLight } from "@shared/types";
import type { CarSheetFocus } from "../features/garage/useCarDetails.ts";
import { getErrorMessage } from "../lib/api.ts";
import { useCarScope } from "../lib/car-scope.ts";
import { useGarageAccess } from "../lib/garage-access.tsx";
import { useOfflineQueue } from "../lib/offline-queue-context.tsx";
import {
  useApplyStudioCoverMutation,
  useCreateOdometerMutation,
  useDeleteCarPhotoMutation,
  useGenerateStudioCoverPreviewMutation,
  useSaveCarPassportMutation,
  useUpdateCarMutation,
  useUploadCarPhotoMutation,
} from "../lib/queries.ts";
import type { PwaInstallState } from "../lib/pwa.ts";
import type { ThemePreference } from "../lib/theme.ts";
import { CarPassportSection } from "./CarPassportSection.tsx";
import "./CarSheet.css";
import { DraggableSheet } from "./DraggableSheet.tsx";
import { ChevronRightIcon, Icon } from "./Icons.tsx";
import { CarAppearanceSection } from "../features/garage/car-sheet/CarAppearanceSection.tsx";
import { CarCoverSection } from "../features/garage/car-sheet/CarCoverSection.tsx";
import { CarDataSection } from "../features/garage/car-sheet/CarDataSection.tsx";
import { CarOdometerSection } from "../features/garage/car-sheet/CarOdometerSection.tsx";
import { CarPhotoSection } from "../features/garage/car-sheet/CarPhotoSection.tsx";
import { CarProfileSection } from "../features/garage/car-sheet/CarProfileSection.tsx";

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
  const { currency } = useCarScope();
  const queue = useOfflineQueue();
  const [name, setName] = useState(displayCarName(car.name));
  const [spec, setSpec] = useState(car.spec);
  const [plate, setPlate] = useState(car.plate);
  const [profileError, setProfileError] = useState<string | null>(null);
  const [studioPreview, setStudioPreview] = useState<StudioCoverPreviewResponse | null>(null);
  const [previewLights, setPreviewLights] = useState<StudioLight[]>([]);
  const [odometerBusy, setOdometerBusy] = useState(false);

  const odoInputRef = useRef<HTMLInputElement | null>(null);
  const passportSectionRef = useRef<HTMLDivElement | null>(null);
  const photoSectionRef = useRef<HTMLDivElement | null>(null);
  const coverSectionRef = useRef<HTMLDivElement | null>(null);
  const { bmw } = useModuleFeatures();

  const createOdometer = useCreateOdometerMutation();
  const updateCar = useUpdateCarMutation();
  const savePassport = useSaveCarPassportMutation();
  const uploadPhoto = useUploadCarPhotoMutation();
  const deletePhoto = useDeleteCarPhotoMutation();
  const generateStudioPreview = useGenerateStudioCoverPreviewMutation();
  const applyStudioCover = useApplyStudioCoverMutation();
  const savingProfile = savePassport.isPending && Boolean(savePassport.variables.profile);

  useEffect(() => {
    if (!open) return;
    setName(displayCarName(car.name));
    setSpec(car.spec);
    setPlate(car.plate);
  }, [open, car.name, car.spec, car.plate]);

  useEffect(() => {
    if (!open) return;
    setProfileError(null);
    setStudioPreview(null);
    setPreviewLights([]);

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

  const profileDirty =
    storedCarName(name, car.name) !== car.name ||
    spec.trim() !== car.spec.trim() ||
    plate.trim() !== car.plate.trim();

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

      <CarOdometerSection
        open={open}
        focusSection={focusSection}
        car={car}
        odometerQuery={odometerQuery}
        readOnly={readOnly}
        inputRef={odoInputRef}
        createOdometer={createOdometer}
        odometerBusy={odometerBusy}
        setOdometerBusy={setOdometerBusy}
        onNotify={onNotify}
      />

      <div ref={passportSectionRef} className="car-passport-anchor" tabIndex={-1}>
        <CarPassportSection
          open={open}
          save={savePassport}
          profileBusy={profileDirty || updateCar.isPending}
          readOnly={carLocked}
        />
      </div>

      <CarCoverSection
        open={open}
        bmw={bmw}
        car={car}
        carLocked={carLocked}
        updateCar={updateCar}
        sectionRef={coverSectionRef}
        onNotify={onNotify}
      />

      <CarPhotoSection
        open={open}
        focusSection={focusSection}
        car={car}
        bmw={bmw}
        carLocked={carLocked}
        updateCar={updateCar}
        uploadPhoto={uploadPhoto}
        deletePhoto={deletePhoto}
        generateStudioPreview={generateStudioPreview}
        applyStudioCover={applyStudioCover}
        studioPreview={studioPreview}
        setStudioPreview={setStudioPreview}
        previewLights={previewLights}
        setPreviewLights={setPreviewLights}
        sectionRef={photoSectionRef}
        onNotify={onNotify}
      />

      <CarProfileSection
        form={{
          name,
          spec,
          plate,
          setName,
          setSpec,
          setPlate,
          error: profileError,
          clearError: () => setProfileError(null),
          dirty: profileDirty,
          locked: carLocked,
          saving: savingProfile,
          pending: updateCar.isPending,
          currency,
          onSubmit: handleProfileSubmit,
        }}
      />

      <CarAppearanceSection themePref={themePref} onChangeTheme={onChangeTheme} />

      <PwaPanel install={installState} online={queue.isOnline} />

      <CarDataSection
        open={open}
        focusSection={focusSection}
        car={car}
        carLocked={carLocked}
        onImportCsv={onImportCsv}
      />
    </DraggableSheet>
  );
}
