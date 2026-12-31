import "../styles/records.css";
import "../styles/secondary.css";
import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import type { CarOption } from "@shared/types";
import type { ProfileSection } from "../components/UserProfile.tsx";
import { carChoiceLabel } from "../lib/garage-access.tsx";
import { t } from "../lib/i18n.ts";
import { formatOdometerKm } from "../lib/money.ts";
import { useWorkspaceFeatures, useWorkspaceNavigationContext, useWorkspaceSession } from "./context.ts";
import { MobileSheet } from "./MobileSheet.tsx";
import { BackButton, Glyph } from "./ui.tsx";
import "./More.css";

export function CarPicker({ cars, renderProfile, onClose, onSelect }: {
  cars: CarOption[];
  renderProfile: (onClose: () => void, section?: ProfileSection) => ReactNode;
  onClose: () => void;
  onSelect: (id: number) => void;
}) {
  const { car } = useWorkspaceSession();
  const { openSetup } = useWorkspaceNavigationContext();
  const { sheets } = useWorkspaceFeatures();
  const [manage, setManage] = useState(false);
  const [detailsOpen, setDetailsOpen] = useState(false);
  const detailsButton = useRef<HTMLButtonElement>(null);
  const returnFocus = useRef(false);
  useLayoutEffect(() => {
    if (detailsOpen || !returnFocus.current) return;
    const frame = requestAnimationFrame(() => {
      detailsButton.current?.focus({ preventScroll: true });
      returnFocus.current = false;
    });
    return () => cancelAnimationFrame(frame);
  }, [detailsOpen]);

  function openDetails() {
    setDetailsOpen(true);
    sheets.handleOpenCarSheet("garage", () => {
      returnFocus.current = true;
      setDetailsOpen(false);
    }, onClose);
  }

  const stageButton = useRef<HTMLButtonElement>(null);
  const wasManaging = useRef(false);
  useLayoutEffect(() => {
    if (manage || wasManaging.current) stageButton.current?.focus();
    wasManaging.current = manage;
  }, [manage]);
  if (detailsOpen) return null;
  return <MobileSheet title={t("More.myCars")} onClose={onClose}
    onBack={manage ? () => setManage(false) : onClose} className="mobile-profile-sheet more-garage-sheet"
    headerAction={manage && <BackButton ref={stageButton} className="more-picker-back" aria-label={t("More.back")} onClick={() => setManage(false)} />}>
    {manage ? renderProfile(onClose, "garage") : <div className="more-car-picker">
      <div>{cars.map(option => {
        const current = option.id === car.id;
        const detail = [
          option.archivedAt && t("More.archived"),
          current && (car.spec || car.plate),
          current && car.odometerKm > 0 && formatOdometerKm(car.odometerKm),
          option.accessRole === "editor" && t("More.familyAccess"),
        ].filter(Boolean).join(" · ");
        return <button key={option.id} type="button" className="auto-row" aria-current={current || undefined} onClick={() => onSelect(option.id)}>
          <Glyph name="car" /><span>{carChoiceLabel(option)}{detail && <small>{detail}</small>}</span><Glyph name={current ? "check" : "chevron-right"} />
        </button>;
      })}</div>
      <div>
        {openSetup && <button className="auto-row" type="button" onClick={() => { onClose(); openSetup(); }}>
          <Glyph name="check" /><span>{t("More.finishSetup")}</span><Glyph name="chevron-right" />
        </button>}
        <button ref={detailsButton} className="auto-row" type="button" onClick={openDetails}>
          <Glyph name="sliders" /><span>{t("More.carDetails")}</span><Glyph name="chevron-right" />
        </button>
        <button ref={stageButton} className="auto-row" type="button" onClick={() => setManage(true)}>
          <Glyph name="plus" /><span>{t("More.addAndArchiveCars")}{cars.length > 1 && <small>{t("More.compareExpenses")}</small>}</span><Glyph name="chevron-right" />
        </button>
      </div>
    </div>}
  </MobileSheet>;
}
