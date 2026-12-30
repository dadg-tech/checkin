import type { RefObject } from "react";
import { useEffect, useState } from "react";
import type { CarResponse } from "@shared/types";
import { getErrorMessage } from "../../../lib/api.ts";
import { t } from "../../../lib/i18n.ts";
import { useBmwCoversQuery, useUpdateCarMutation } from "../../../lib/queries.ts";
import { Icon } from "../../../ui/Icon.tsx";

interface CarCoverSectionProps {
  open: boolean;
  bmw: boolean;
  car: CarResponse;
  carLocked: boolean;
  updateCar: ReturnType<typeof useUpdateCarMutation>;
  sectionRef: RefObject<HTMLDivElement | null>;
  onNotify: (message: string) => void;
}

export function CarCoverSection({
  open,
  bmw,
  car,
  carLocked,
  updateCar,
  sectionRef,
  onNotify,
}: CarCoverSectionProps) {
  const [coverError, setCoverError] = useState<string | null>(null);
  const covers = useBmwCoversQuery(bmw && open && !carLocked);

  useEffect(() => {
    if (!open) return;
    setCoverError(null);
  }, [open]);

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

  if (!bmw) return null;

  return (
    <div ref={sectionRef} className="car-cover-settings scroll-mt-2 rounded-card" tabIndex={-1} role="group" aria-labelledby="car-cover-label">
      <h3 id="car-cover-label" className="form-group-label"><Icon name="car" size={18} /> {t("CarSheet.body")}</h3>
      <div className="form-group">
        {carLocked ? (
          <div className="form-cell"><span>{t("CarSheet.cover")}</span><span>{car.bodyCode || t("CarSheet.autoSelect")}</span></div>
        ) : covers.data ? (
          <div className="car-cover-select relative text-content">
            <select className="block min-h-[52px] w-full cursor-pointer appearance-none"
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
            <button type="button" className="sheet-retry-btn min-h-tap shrink-0" disabled={covers.isFetching}
              onClick={() => void covers.refetch()}>{t("CarSheet.retry")}</button>
          </div>
        ) : <p className="pwa-hint-cell" role="status">{t("CarSheet.loadingBodyStyles")}</p>}
        {car.coverSource === "custom" && (
          <p className="passport-note">{t("CarSheet.removeYourPhotoToSeeTheCover")}</p>
        )}
        {coverError && <div className="sheet-error-box" role="alert">{coverError}</div>}
      </div>
    </div>
  );
}
