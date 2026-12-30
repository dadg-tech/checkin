import { useState } from "react";
import type { CarResponse } from "@shared/types";
import { photoFrame } from "../../../components/CarCover.tsx";
import { Icon } from "../../../ui/Icon.tsx";
import { displayCarName } from "../../../lib/car-name.ts";
import { daysSinceIsoDate, formatFullDateRu } from "../../../lib/date.ts";
import { t } from "../../../lib/i18n.ts";
import { formatOdometerKm } from "../../../lib/money.ts";

export function CompactVehicleHeader({ car, readOnly, onOpenGarage, onOpenOdometer, onOpenServiceBook, onSetup }: {
  car: CarResponse;
  readOnly: boolean;
  onOpenGarage: () => void;
  onOpenOdometer: () => void;
  onOpenServiceBook: (opener?: HTMLElement) => void;
  onSetup?: () => void;
}) {
  const name = displayCarName(car.name);
  const photo = car.photoPreviewUrl;
  const family = car.accessRole === "editor" ? [t("CarHeroCard.family"), car.ownerDisplayName].filter(Boolean).join(" · ") : null;
  const access = car.archivedAt ? t("OverviewTab.archivedVehicle") : readOnly ? t("onboarding.readOnlyAccess") : null;
  const specs = [car.spec.trim(), car.plate.trim()].filter(Boolean).join(" · ");
  const hasReading = car.odometerKm > 0 || car.odometerUpdatedAt !== null;
  const age = daysSinceIsoDate(car.odometerUpdatedAt);
  const stale = hasReading && (age === null || age < 0 || age >= 30);
  const recorded = age === null || !car.odometerUpdatedAt ? null : formatFullDateRu(car.odometerUpdatedAt);
  const reading = hasReading ? formatOdometerKm(car.odometerKm)
    : readOnly ? t("CarHeroCard.mileageUnknown") : t("CarHeroCard.setMileage");
  const detailsLabel = t("OverviewTab.aboutVehicle");
  const readingAction = readOnly ? t("CarHeroCard.mileageHistory") : t("CarHeroCard.updateMileage");

  return (
    <header className="overview-identity grid items-center gap-x-3 gap-y-2 px-1 pt-1 pb-3">
      <div className="overview-identity-copy col-span-full">
        <h2>
          <button type="button" className="overview-car-name flex max-w-full items-center gap-2 wrap-anywhere" aria-haspopup="dialog" onClick={onOpenGarage}>
            <span dir="auto">{name}</span><Icon name="next" size={16} weight="bold" />
          </button>
        </h2>
        {(family || access) && <p className="overview-identity-meta">{[family, access].filter(Boolean).join(" · ")}</p>}
        {specs && <p className="overview-identity-meta" dir="auto">{specs}</p>}
      </div>
      <button type="button" className="overview-odometer flex min-w-0 flex-col items-start gap-1" aria-haspopup="dialog" onClick={onOpenOdometer}
        aria-label={`${t("CarHeroCard.mileage")}: ${reading}${recorded ? ` · ${t("CarHeroCard.reading")} ${recorded}` : ""}${stale ? ` · ${t("OverviewTab.staleOdometer")}` : ""}. ${readingAction}`}>
        <span className="overview-caption">{t("CarHeroCard.mileage")}</span>
        <strong className="tnum">{reading}<Icon name="next" size={14} weight="bold" /></strong>
        {recorded && <span className="overview-caption">{t("CarHeroCard.reading")} {recorded}</span>}
        {stale && <span className="overview-caption" data-tone="warn">{readOnly ? t("OverviewTab.staleOdometer") : t("CarHeroCard.updateMileage")}</span>}
      </button>
      {photo ? (
        <VehicleThumbnail key={photo} photo={photo} car={car} label={detailsLabel} onOpen={onOpenServiceBook} />
      ) : (
        <button type="button" className="section-action overview-about justify-self-end text-end" aria-haspopup="dialog"
          onClick={event => onOpenServiceBook(event.currentTarget)}>{detailsLabel}</button>
      )}
      {onSetup && <button type="button" className="section-action overview-setup col-span-full justify-self-start" onClick={onSetup}>{t("CarHeroCard.setUpCar")}</button>}
    </header>
  );
}

function VehicleThumbnail({ car, photo, label, onOpen }: {
  car: CarResponse;
  photo: string;
  label: string;
  onOpen: (opener?: HTMLElement) => void;
}) {
  const [unavailable, setUnavailable] = useState(false);
  return (
    <button type="button" className={unavailable ? "section-action overview-about justify-self-end text-end" : "overview-thumb min-h-tap min-w-0 cursor-pointer rounded-field"}
      aria-label={label} aria-haspopup="dialog" onClick={event => onOpen(event.currentTarget)}>
      {unavailable ? label : (
        <img src={photo} alt="" width={128} height={72} decoding="async" style={photoFrame(car)} onError={() => setUnavailable(true)} />
      )}
    </button>
  );
}
