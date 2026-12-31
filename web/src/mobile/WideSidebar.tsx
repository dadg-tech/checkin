import type { ReactNode } from "react";
import { displayCarName } from "../lib/car-name.ts";
import { t } from "../lib/i18n.ts";
import { BrandMark } from "../ui/Icon.tsx";
import { useMobile } from "./context.ts";
import { AvatarImage, Glyph } from "./ui.tsx";
import "./wide.css";

export default function WorkspaceSidebar({ children, onOpenPortfolio }: { children: ReactNode; onOpenPortfolio?: () => void }) {
  const { car, openGarage, openProfile, profileRef, user, isArchived, readOnly, canAddExpense } = useMobile();
  return <aside className="workspace-rail" aria-label={t("WorkspaceChrome.mainNavigation")}>
    <div className="workspace-brand"><BrandMark /><b>{t("WorkspaceChrome.checkIn")}</b></div>
    <button type="button" className="rail-vehicle" onClick={event => {
      event.currentTarget.focus({ preventScroll: true });
      openGarage();
    }} aria-haspopup="dialog"
      title={t("WorkspaceChrome.selectVehicle") + ": " + displayCarName(car.name)}>
      <Glyph name="car" /><span><span className="sr-only">{t("WorkspaceChrome.selectVehicle")}: </span>
        <b>{displayCarName(car.name)}</b><small>{isArchived ? t("WorkspaceChrome.archived")
        : readOnly && canAddExpense ? t("FamilyAccessSection.roleFuelOnly")
        : readOnly ? t("WorkspaceChrome.readOnly") : car.plate || t("WorkspaceChrome.myCars")}</small></span>
      <Glyph name="chevron-right" className="sm" />
    </button>
    {children}
    <div className="rail-footer">
      {onOpenPortfolio && <button type="button" className="rail-portfolio" onClick={onOpenPortfolio}
        aria-label={t("WorkspaceChrome.garageSummary")} title={t("WorkspaceChrome.garageSummary")}>
        <Glyph name="chart" /><span>{t("WorkspaceChrome.garageSummary")}</span>
      </button>}
      <button type="button" className="rail-profile" data-route-opener="profile" ref={profileRef} onClick={openProfile}
        title={user.displayName || t("WorkspaceChrome.profileAndSettings")} aria-label={t("WorkspaceChrome.profileAndSettings")}>
        <span className="avatar" aria-hidden="true"><AvatarImage /></span>
        <span><b>{t("WorkspaceChrome.profileAndSettings")}</b></span>
        <Glyph name="sliders" />
      </button>
    </div>
  </aside>;
}
