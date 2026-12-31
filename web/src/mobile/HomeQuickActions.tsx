import { QuickTemplateChips } from "../components/QuickTemplateChips.tsx";
import { useState } from "react";
import { useGarageAccess } from "../lib/garage-access.tsx";
import { t } from "../lib/i18n.ts";
import { useMobile } from "./context.ts";
import { Glyph, MobileSheet } from "./ui.tsx";

const key = "checkin.quick-controls.v1";
const defaults = ["camera", "wash", "parking", "fuel", "note"];

function readSelection(): string[] {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(key) ?? "null");
    if (Array.isArray(saved) && saved.length >= 3 && saved.length <= 5 && saved.every(id => typeof id === "string")) return saved;
  } catch {
    // Storage can be unavailable in an embedded webview.
  }
  return defaults;
}

export function HomeQuickActions() {
  const mobile = useMobile();
  const { canWriteNonFuel } = useGarageAccess();
  const [selection, setSelection] = useState(readSelection);
  const [editing, setEditing] = useState(false);
  const actions = [
    { id: "camera", icon: "camera", label: t("Workspace.camera"), run: mobile.isOnline ? () => mobile.openComposer("camera") : undefined },
    { id: "wash", icon: "drop", label: t("MoneyData.carWash"), run: () => mobile.openExpenseCategory("wash") },
    { id: "parking", icon: "parking", label: t("Home.parking"), run: mobile.openParking },
    { id: "fuel", icon: "fuel", label: t("MoneyData.fuel"), run: () => mobile.openComposer("text", "fuel") },
    { id: "note", icon: "compose", label: t("Home.note"), run: () => mobile.openComposer("text", "note") },
    { id: "receipt", icon: "receipt", label: t("OverviewTab.receiptJob"), run: mobile.openReceipt },
    { id: "templates", icon: "bookmark", label: t("OverviewTab.templates"), run: () => mobile.expenses.handleOpenTemplatesSheet() },
    { id: "odometer", icon: "gauge", label: t("OverviewTab.mileage"), run: () => mobile.sheets.handleOpenCarSheet("odometer") },
    { id: "symptom", icon: "sparkles", label: t("OverviewTab.assistant"), run: () => mobile.navigate("assistant") },
  ].filter(action => canWriteNonFuel || action.id === "fuel");
  function toggle(id: string) {
    const next = selection.includes(id) ? selection.filter(value => value !== id) : [...selection, id];
    setSelection(next);
    try {
      localStorage.setItem(key, JSON.stringify(next));
    } catch {
      // Keep the choice for this session when storage is unavailable.
    }
  }
  return <>
    <section className="home-quick-carousel" aria-label={t("OverviewTab.quickActions")}>
      {actions.filter(action => action.run && (!canWriteNonFuel || selection.includes(action.id))).map(({ id, icon, label, run }) =>
        <button key={id} type="button" className="home-quick-action" onClick={run}>
          <Glyph name={icon} /><span className="home-quick-label">{label}</span>
        </button>)}
      {canWriteNonFuel && <button type="button" className="home-quick-action" aria-haspopup="dialog" onClick={() => setEditing(true)}>
        <Glyph name="sliders" /><span className="home-quick-label">{t("OverviewTab.customize")}</span>
      </button>}
    </section>
    {canWriteNonFuel && <QuickTemplateChips templates={mobile.journal.templatesQuery.data?.items ?? []}
      pendingTemplateId={mobile.expenses.pendingQuickTemplateId} disabled={!mobile.isOnline}
      onQuickSave={mobile.expenses.handleQuickTemplateTap} onOpenTemplates={mobile.expenses.handleOpenTemplatesSheet} />}
    {editing && <MobileSheet title={t("OverviewTab.quickActions")} sub={t("OverviewTab.choose3To5QuickActions")} onClose={() => setEditing(false)}>
      <div className="car-actions">
        {actions.map(({ id, icon, label }) => {
          const active = selection.includes(id);
          return <button key={id} type="button" className="auto-row" aria-pressed={active}
            disabled={active ? selection.length <= 3 : selection.length >= 5} onClick={() => toggle(id)}>
            <Glyph name={icon} /><span>{label}</span>{active && <Glyph name="check" />}
          </button>;
        })}
      </div>
    </MobileSheet>}
  </>;
}
