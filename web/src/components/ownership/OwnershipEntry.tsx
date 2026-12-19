import { t } from '../../lib/i18n.ts';
import { useModuleFeatures } from "../../lib/module-features.ts";
import type { Expense, MonthlySummaryResponse, ServiceZone } from "@shared/types";
import { Icon } from "../Icons.tsx";
import "./OwnershipEntry.css";

export type OwnershipAction = {
  kind: "ownership";
  section: "assistant" | "forecast" | "parts" | "retrofits" | "workshops" | "estimate" | "club" | "receipt" | "visit" | "lastOrder";
  zone?: ServiceZone;
  forecast?: MonthlySummaryResponse["forecast"];
  expense?: Expense;
};

interface Props {
  bmw: boolean;
  onOpen: (action: OwnershipAction) => void;
}

export function OwnershipEntry({ bmw, onOpen }: Props) {
  const { bmwClub } = useModuleFeatures();
  const open = (section: OwnershipAction["section"]) => onOpen({ kind: "ownership", section });
  return (
    <section className="ownership-entry" aria-label={t("OwnershipEntry.assistantAndService")}>
      <button type="button" aria-haspopup="dialog" className="ownership-ask" onClick={() => open("assistant")}>
        <Icon name="conversation" size={23} />
        {bmw ? t("OwnershipEntry.askAboutMyBMW") : t("OwnershipEntry.askAboutMyCar")}
        <Icon name="forward" size={18} />
      </button>
      <div className="ownership-links">
        <button type="button" aria-haspopup="dialog" aria-label={t("OwnershipEntry.partsAndPartNumbers")} onClick={() => open("parts")}>
          <Icon name="layers" size={21} />{t("OwnershipEntry.parts")}
        </button>
        <button type="button" aria-haspopup="dialog" aria-label={t("OwnershipEntry.retrofitProjects")} onClick={() => open("retrofits")}>
          <Icon name="checklist" size={21} />{t("OwnershipEntry.projects")}
        </button>
        <button type="button" aria-haspopup="dialog" onClick={() => open("workshops")}>
          <Icon name="service" size={21} />{t("OwnershipEntry.myWorkshops")}
        </button>
        {bmwClub && <button type="button" aria-haspopup="dialog" onClick={() => open("club")}>
          <Icon name="people" size={21} />BMW Club
        </button>}
      </div>
    </section>
  );
}
