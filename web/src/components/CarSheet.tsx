import "../styles/records.css";
import "../styles/secondary.css";
import { displayCarName, storedCarName } from "../lib/car-name.ts";
import { t } from "../lib/i18n.ts";
import { useModuleFeatures } from "../lib/module-features.ts";
import { SheetHost } from "./SheetHost.ts";
import { lazy, Suspense, useContext, useEffect, useId, useRef, useState, type FormEvent } from "react";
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
import type { ThemePreference } from "../lib/theme.ts";
import "./CarSheet.css";
import { Sheet } from "../ui/Sheet.tsx";
import { useDiscardChanges } from "../ui/useDiscardChanges.tsx";
import { Icon } from "../ui/Icon.tsx";
import { CarAppearanceSection } from "../features/garage/car-sheet/CarAppearanceSection.tsx";
import { CarCoverSection } from "../features/garage/car-sheet/CarCoverSection.tsx";
import { CarDataSection } from "../features/garage/car-sheet/CarDataSection.tsx";
import { CarOdometerSection, type ReadingLinks } from "../features/garage/car-sheet/CarOdometerSection.tsx";
import { CarPhotoSection } from "../features/garage/car-sheet/CarPhotoSection.tsx";
import { CarProfileSection } from "../features/garage/car-sheet/CarProfileSection.tsx";

const CarPassportSection = lazy(() => import("./CarPassportSection.tsx").then(module => ({ default: module.CarPassportSection })));

interface CarSheetProps {
  open: boolean;
  focusSection: CarSheetFocus;
  car: CarResponse;
  odometerQuery: UseQueryResult<OdometerListResponse>;
  readingLinks: ReadingLinks;
  onOpenGuide: () => void;
  onOpenCheatSheet?: () => void;
  onImportCsv: () => void;
  onOpenJournal: (month: string) => void;
  themePref: ThemePreference;
  onChangeTheme: (pref: ThemePreference) => void;
  onClose: () => void;
  onNotify: (message: string) => void;
}

export function CarSheet({
  open,
  focusSection,
  car,
  odometerQuery,
  readingLinks,
  onOpenGuide,
  onOpenCheatSheet,
  onImportCsv,
  onOpenJournal,
  themePref,
  onChangeTheme,
  onClose,
  onNotify,
}: CarSheetProps) {
  const { readOnly, manageCar, editor, canWriteNonFuel } = useGarageAccess();
  const { currency } = useCarScope();
  const queue = useOfflineQueue();
  const compact = useContext(SheetHost)?.viewport?.dataset.layout === "compact";
  const mileageOnly = compact && focusSection === "odometer";
  const carReadOnly = readOnly || Boolean(car.archivedAt);
  const carLocked = carReadOnly || !manageCar || !queue.isOnline;
  const visualPanelId = useId();
  const [visualOpen, setVisualOpen] = useState(focusSection === "photo" || focusSection === "cover");
  const [name, setName] = useState(displayCarName(car.name));
  const [spec, setSpec] = useState(car.spec);
  const [plate, setPlate] = useState(car.plate);
  const [editingPassport, setEditingPassport] = useState(false);
  const [profileError, setProfileError] = useState<string | null>(null);
  const [studioPreview, setStudioPreview] = useState<StudioCoverPreviewResponse | null>(null);
  const [previewLights, setPreviewLights] = useState<StudioLight[]>([]);
  const [odometerBusy, setOdometerBusy] = useState(false);
  const [odometerDirty, setOdometerDirty] = useState(false);
  const [passportDirty, setPassportDirty] = useState(false);
  const [passportBusy, setPassportBusy] = useState(false);

  const odoInputRef = useRef<HTMLInputElement | null>(null);
  const passportSectionRef = useRef<HTMLDivElement | null>(null);
  const passportField = useRef<HTMLElement | null>(null);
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

  const syncedRef = useRef({ name: car.name, spec: car.spec, plate: car.plate });
  const profileDirty =
    storedCarName(name, syncedRef.current.name) !== syncedRef.current.name ||
    spec.trim() !== syncedRef.current.spec.trim() ||
    plate.trim() !== syncedRef.current.plate.trim();
  const profileDirtyRef = useRef(profileDirty);
  profileDirtyRef.current = profileDirty;
  const profileBusy = updateCar.isPending || savingProfile;
  const busy = profileBusy || passportBusy || odometerBusy;
  const { requestClose, requestLeave, discardDialog } = useDiscardChanges({
    open, dirty: odometerDirty || !mileageOnly && (profileDirty || passportDirty), busy, onClose, telegram: true,
    onKeepEditing: () => {
      if (passportDirty && passportField.current?.isConnected) passportField.current.focus({ preventScroll: true });
      else if (odometerDirty) odoInputRef.current?.focus({ preventScroll: true });
    },
  });

  const wasOpen = useRef(false);
  useEffect(() => {
    const opening = open && !wasOpen.current;
    wasOpen.current = open;
    if (!open) return;
    if (opening || !profileDirtyRef.current) {
      syncedRef.current = { name: car.name, spec: car.spec, plate: car.plate };
      setName(displayCarName(car.name));
      setSpec(car.spec);
      setPlate(car.plate);
    }
  }, [open, car.name, car.spec, car.plate]);

  useEffect(() => {
    if (!open) return;
    setProfileError(null);
    setStudioPreview(null);
    setPreviewLights([]);
    setVisualOpen(focusSection === "photo" || focusSection === "cover");

    const timer = window.setTimeout(() => {
      if (focusSection === "photo" || focusSection === "cover" || focusSection === "passport") {
        const section =
          focusSection === "cover"
            ? coverSectionRef.current ?? photoSectionRef.current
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

  async function handleProfileSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const trimmedName = storedCarName(name, car.name);
    if (carLocked || updateCar.isPending || !trimmedName || savingProfile || editingPassport) return;
    setProfileError(null);
    try {
      const updated = await updateCar.mutateAsync({
        name: trimmedName,
        spec: spec.trim(),
        plate: plate.trim(),
      });
      syncedRef.current = { name: updated.name, spec: updated.spec, plate: updated.plate };
      onNotify(t("CarSheet.carDetailsSaved"));
    } catch (err) {
      setProfileError(getErrorMessage(err));
    }
  }

  return (
    <Sheet
      open={open}
      formLayout={!mileageOnly}
      focusOnOpen
      title={t("CarSheet.car")}
      onClose={requestClose}
      dismissDisabled={busy}
      rightAction={compact && <button type="button" className="sheet-nav-btn sheet-glass-btn" disabled={busy} onClick={requestClose}
        aria-label={mileageOnly ? t("CarSheet.closeWithoutSaving") : t("CarSheet.done")}>
        <Icon name="close" size={18} />
      </button>}
      bottomAction={!compact &&
        <button type="button" className="sheet-primary-btn" disabled={busy} onClick={requestClose}>
          {t("CarSheet.done")}
        </button>
      }
    >
      <div className="car-settings grid grid-cols-1 gap-5 wrap-anywhere">
        <header className="car-settings-identity">
          <h2 dir="auto">{displayCarName(car.name)}</h2>
          <p>{t(car.archivedAt ? "CarSheet.archivedAccess" : car.accessRole === "viewer" ? "FamilyAccessSection.roleViewer"
            : readOnly ? "UserProfile.readOnly" : car.accessRole === "fuel_only" ? "FamilyAccessSection.roleFuelOnly"
            : editor ? "CarSheet.familyEditor" : "CarSheet.ownerAccess")}</p>
          {!carReadOnly && car.accessRole === "fuel_only" && <p>{t("R5Service.fuelMileage")}</p>}
          {!car.archivedAt && car.accessRole === "viewer" && <p>{t("FamilyAccessSection.roleViewerDescription")}</p>}
          {!queue.isOnline && canWriteNonFuel && !car.archivedAt && <p role="status">{t("CarSheet.offlineEditingHint")}</p>}
        </header>

        <CarOdometerSection
          open={open}
          focusSection={focusSection}
          car={car}
          odometerQuery={odometerQuery}
          readingLinks={mileageOnly ? {
            openExpense: expense => requestLeave(() => readingLinks.openExpense(expense)),
            openService: log => requestLeave(() => readingLinks.openService(log)),
          } : undefined}
          readOnly={carReadOnly || !canWriteNonFuel}
          inputRef={odoInputRef}
          createOdometer={createOdometer}
          odometerBusy={odometerBusy}
          setOdometerBusy={setOdometerBusy}
          onDirtyChange={setOdometerDirty}
          onNotify={onNotify}
        />

        {!mileageOnly && <>
        <CarProfileSection
          editingPassport={editingPassport}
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

        <div ref={passportSectionRef} className="car-passport-anchor scroll-mt-2 rounded-card" tabIndex={-1}
          onFocusCapture={event => {
            if (event.target.matches("input, select, textarea")) passportField.current = event.target;
          }}>
          <Suspense fallback={<div aria-busy="true" className="min-h-tap" />}>
            <CarPassportSection
              open={open}
              save={savePassport}
              profilePlate={plate}
              onEditingChange={setEditingPassport}
              onDirtyChange={setPassportDirty}
              onBusyChange={setPassportBusy}
              onPlateSaved={(savedPlate) => {
                syncedRef.current.plate = savedPlate;
                setPlate(savedPlate);
              }}
              profileBusy={profileDirty || updateCar.isPending}
              readOnly={carLocked}
            />
          </Suspense>
        </div>

        <section className="car-visual-settings" aria-labelledby={visualPanelId + "-heading"}>
          <h3 className="form-group-label" id={visualPanelId + "-heading"}>{t("CarSheet.vehicleAppearance")}</h3>
          <div className="form-group">
            <button type="button" className="disclosure-btn mcp-toggle" aria-expanded={visualOpen}
              aria-controls={visualPanelId} onClick={() => setVisualOpen(!visualOpen)}>
              {t(bmw ? "CarSheet.photoAndCover" : "CarSheet.homeScreenPhoto")}
              <span className="chevron" aria-hidden="true"><Icon name="next" size={12} weight="bold" /></span>
            </button>
          </div>
          <div id={visualPanelId} className="car-visual-panel grid-cols-1 gap-5 wrap-anywhere" hidden={!visualOpen}>
            <CarCoverSection
              open={open && visualOpen}
              bmw={bmw}
              car={car}
              carLocked={carLocked}
              updateCar={updateCar}
              sectionRef={coverSectionRef}
              onNotify={onNotify}
            />

            <CarPhotoSection
              open={open && visualOpen}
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
          </div>
        </section>

        {!compact && <CarDataSection
          open={open}
          focusSection={focusSection}
          car={car}
          carLocked={carLocked}
          onImportCsv={() => requestLeave(onImportCsv)}
          onOpenJournal={month => requestLeave(() => onOpenJournal(month))}
        />}

        {!compact && <CarAppearanceSection themePref={themePref} onChangeTheme={onChangeTheme} />}

        {onOpenCheatSheet ? (
          <div className="form-group">
            <button
              type="button"
              className="pwa-install-row car-cheat-entry"
              aria-haspopup="dialog"
              onClick={() => requestLeave(onOpenCheatSheet)}
            >
              <span className="car-cheat-entry-label inline-flex min-w-0 items-center gap-2">
                <Icon name="bookmark" size={17} />
                <span>{t("CarSheet.carQuickFacts")}</span>
              </span>
              <span className="chevron"><Icon name="next" size={12} weight="bold" /></span>
            </button>
          </div>
        ) : null}
        <div className="form-group">
          <button type="button" className="pwa-install-row car-guide-entry" onClick={() => requestLeave(onOpenGuide)}>
            <span className="car-cheat-entry-label inline-flex min-w-0 items-center gap-2"><Icon name="layers" size={17} /> {t("CarSheet.updatedInterface")}</span>
            <Icon name="next" size={16} />
          </button>
        </div>
        </>}
      </div>
      {discardDialog}
    </Sheet>
  );
}
