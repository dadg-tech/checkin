import { t } from "../lib/i18n.ts";
import type { ExpenseTemplate } from "@shared/types";
import { formatKopecks } from "../lib/money.ts";
import { selectQuickTemplates } from "../lib/quick-templates.ts";
import { Icon } from "../ui/Icon.tsx";
import "./QuickTemplateChips.css";

interface QuickTemplateChipsProps {
  templates: ExpenseTemplate[];
  pendingTemplateId: number | null;
  disabled?: boolean;
  onQuickSave: (template: ExpenseTemplate) => void;
  onOpenTemplates: (opener: HTMLButtonElement) => void;
}

export function QuickTemplateChips({
  templates,
  pendingTemplateId,
  disabled = false,
  onQuickSave,
  onOpenTemplates,
}: QuickTemplateChipsProps) {
  const quickTemplates = selectQuickTemplates(templates);
  if (quickTemplates.length === 0) return null;

  const isSaving = pendingTemplateId !== null;

  return (
    <div className="quick-template-strip flex items-center gap-1 min-w-0">
      <div className="quick-template-chips flex gap-1.5 min-w-0" role="group" aria-label={t("QuickTemplateChips.quickExpensePresets")}>
        {quickTemplates.map((template) => {
          const isPending = pendingTemplateId === template.id;
          const amountKopecks = template.amountKopecks;
          return (
            <button
              key={template.id}
              type="button"
              className="quick-template-chip inline-flex items-center gap-1.5 min-h-tap whitespace-nowrap"
              data-category={template.category}
              data-pending={isPending || undefined}
              aria-busy={isPending || undefined}
              disabled={disabled || isSaving}
              onClick={() => onQuickSave(template)}
            >
              <span className="quick-template-chip-icon inline-flex shrink-0" aria-hidden="true">
                <Icon name={template.category} size={16} />
              </span>
              <span className="quick-template-chip-name">{template.name}</span>
              {amountKopecks != null && amountKopecks > 0 ? (
                <span className="quick-template-chip-amount tnum">
                  {formatKopecks(amountKopecks)}
                </span>
              ) : null}
            </button>
          );
        })}
      </div>
      <button
        type="button"
        className="quick-template-manage inline-grid place-items-center"
        aria-label={t("QuickTemplateChips.allTemplates")}
        aria-haspopup="dialog"
        onClick={(event) => onOpenTemplates(event.currentTarget)}
      >
        <Icon name="bookmark" size={16} />
      </button>
    </div>
  );
}
