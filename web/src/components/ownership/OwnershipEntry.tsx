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
    <section className="ownership-entry" aria-label="Помощник и обслуживание">
      <button type="button" aria-haspopup="dialog" className="ownership-ask" onClick={() => open("assistant")}>
        <Icon name="conversation" size={23} />
        {bmw ? "Спросить о моей BMW" : "Спросить о машине"}
        <Icon name="forward" size={18} />
      </button>
      <div className="ownership-links">
        <button type="button" aria-haspopup="dialog" aria-label="Детали и артикулы" onClick={() => open("parts")}>
          <Icon name="layers" size={21} />Детали
        </button>
        <button type="button" aria-haspopup="dialog" aria-label="Проекты дооснащения" onClick={() => open("retrofits")}>
          <Icon name="checklist" size={21} />Проекты
        </button>
        <button type="button" aria-haspopup="dialog" onClick={() => open("workshops")}>
          <Icon name="service" size={21} />Мои СТО
        </button>
        {bmwClub && <button type="button" aria-haspopup="dialog" onClick={() => open("club")}>
          <Icon name="people" size={21} />BMW Club
        </button>}
      </div>
    </section>
  );
}
