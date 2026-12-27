import { t } from '../../lib/i18n.ts';
import { useModuleFeatures } from "../../lib/module-features.ts";
import { useGarageAccess } from "../../lib/garage-access.tsx";
import type { Expense, MonthlySummaryResponse, ServiceZone } from "@shared/types";
import { Icon } from "../Icons.tsx";
import "./OwnershipEntry.css";

export type OwnershipAction = {
  kind: "ownership";
  section: "assistant" | "forecast" | "parts" | "retrofits" | "workshops" | "estimate" | "club" | "receipt" | "visit" | "lastOrder" | "planVisit";
  zone?: ServiceZone;
  forecast?: MonthlySummaryResponse["forecast"];
  expense?: Expense;
  estimateText?: string;
  estimateId?: number;
};

interface Props {
  bmw: boolean;
  onOpen: (action: OwnershipAction) => void;
  /** CarTab surfaces parts and retrofit projects as dedicated entries. */
  showCatalogLinks?: boolean;
}

export function OwnershipEntry({ bmw, onOpen, showCatalogLinks = true }: Props) {
  const { bmwClub } = useModuleFeatures();
  const { readOnly } = useGarageAccess();
  const open = (section: OwnershipAction["section"]) => onOpen({ kind: "ownership", section });
  return (
    <section className="ownership-entry" aria-label={t("OwnershipEntry.assistantAndService")}>
      <button type="button" aria-haspopup="dialog" className="ownership-ask" onClick={() => open("assistant")}>
        <Icon name="conversation" size={23} />
        {bmw ? t("OwnershipEntry.askAboutMyBMW") : t("OwnershipEntry.askAboutMyCar")}
        <Icon name="forward" size={18} />
      </button>
      <div className={showCatalogLinks ? "ownership-links" : "ownership-links ownership-links--compact"}>
        {showCatalogLinks && (
          <>
            <button type="button" aria-haspopup="dialog" aria-label={t("OwnershipEntry.partsAndPartNumbers")} onClick={() => open("parts")}>
              <Icon name="layers" size={21} />{t("OwnershipEntry.parts")}
            </button>
            <button type="button" aria-haspopup="dialog" aria-label={t("OwnershipEntry.retrofitProjects")} onClick={() => open("retrofits")}>
              <Icon name="checklist" size={21} />{t("OwnershipEntry.projects")}
            </button>
          </>
        )}
        <button type="button" aria-haspopup="dialog" onClick={() => open("workshops")}>
          <Icon name="service" size={21} />{t("OwnershipEntry.myWorkshops")}
        </button>
        {!readOnly && <button type="button" aria-haspopup="dialog" onClick={() => open("planVisit")}>
          <Icon name="checklist" size={21} />{t("ServiceVisit.open")}
        </button>}
        {bmwClub && <button type="button" aria-haspopup="dialog" onClick={() => open("club")}>
          <Icon name="people" size={21} />BMW Club
        </button>}
      </div>
    </section>
  );
}
