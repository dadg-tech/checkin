import type { ExpenseCategory } from "@shared/types";
import { ReadingInput } from "../../../components/ReadingInput.tsx";
import { Icon } from "../../../ui/Icon.tsx";
import { CATEGORIES, getCategoryMeta } from "../../../lib/categories.ts";
import { t } from "../../../lib/i18n.ts";
import { distanceLabel, ledgerLabel, volumeLabel, volumeUnit } from "../../../lib/money.ts";
import { regional } from "../../../lib/regional.ts";
import { telegramHaptic } from "../../../lib/telegram.ts";
import type { VoiceDraftRow, VoiceRowPatch } from "../../../lib/voice.ts";
import { ODOMETER_CATEGORIES, visibleRowWarnings, voiceWarning } from "./voiceHelpers.ts";

interface VoiceRowEditorProps {
  row: VoiceDraftRow;
  index: number;
  latestOdometerKm: number;
  editingLocked: boolean;
  onChange: (id: string, patch: VoiceRowPatch) => void;
  onRemove: (id: string) => void;
}

export function VoiceRowEditor({
  row,
  index,
  latestOdometerKm,
  editingLocked,
  onChange,
  onRemove,
}: VoiceRowEditorProps) {
  const label = t("VoiceBatchSheet.entryValue", { value: index + 1 });
  const warnings = visibleRowWarnings(row, latestOdometerKm);
  const showLiters = row.category === "fuel";
  const showOdometer = ODOMETER_CATEGORIES.has(row.category);

  return (
    <article className="voice-row flex flex-col gap-2" aria-label={label}>
      <header className="voice-row-head flex items-center justify-between gap-2 min-w-0">
        <strong>{label}</strong>
        <button
          type="button"
          className="voice-row-delete min-h-tap inline-flex items-center gap-1 shrink-0"
          aria-label={t("VoiceBatchSheet.removeValue", { value: label.toLowerCase() })}
          disabled={editingLocked}
          onClick={() => {
            telegramHaptic("selection");
            onRemove(row.id);
          }}
        >
          <Icon name="close" size={13} />
          {t("VoiceBatchSheet.remove")}
        </button>
      </header>

      <div className="voice-row-fields grid min-w-0">
        <label className="voice-cell voice-cell-category">
          <span>{t("VoiceBatchSheet.category")}</span>
          <select
            value={row.category}
            disabled={editingLocked}
            aria-label={t("VoiceBatchSheet.categoryLabel", { label: label })}
            onChange={(event) => {
              telegramHaptic("selection");
              onChange(row.id, { category: event.target.value as ExpenseCategory });
            }}
          >
            {CATEGORIES.map(({ id, label: categoryLabel }) => (
              <option key={id} value={id}>{categoryLabel}</option>
            ))}
          </select>
        </label>

        <label className="voice-cell">
          <span>{t("VoiceBatchSheet.amount")}</span>
          <span className="voice-input-suffix relative flex items-center min-w-0">
            <input
              type="text"
              inputMode="decimal"
              placeholder="0"
              value={row.amountInput}
              disabled={editingLocked}
              aria-label={ledgerLabel(t("VoiceBatchSheet.amountInRublesLabel", { label: label }))}
              onChange={(event) => onChange(row.id, { amountInput: event.target.value })}
            />
            <span>{ledgerLabel("₽")}</span>
          </span>
        </label>

        <label className="voice-cell">
          <span>{t("VoiceBatchSheet.date")}</span>
          <input
            type="date"
            value={row.date}
            disabled={editingLocked}
            aria-label={t("VoiceBatchSheet.dateLabel", { label: label })}
            onChange={(event) => onChange(row.id, { date: event.target.value })}
          />
        </label>

        {showLiters && (
          <label className="voice-cell">
            <span>{volumeLabel()}</span>
            <span className="voice-input-suffix relative flex items-center min-w-0">
              <ReadingInput unit={regional.volume}
                type="text"
                inputMode="decimal"
                placeholder="0"
                value={row.litersInput}
                disabled={editingLocked}
                aria-label={`${volumeLabel()}, ${label}`}
                onReading={reading => onChange(row.id, { litersInput: reading })}
              />
              <span>{volumeUnit()}</span>
            </span>
          </label>
        )}

        {showOdometer && (
          <label className="voice-cell">
            <span>{distanceLabel(t("VoiceBatchSheet.odometerKm"))}</span>
            <span className="voice-input-suffix relative flex items-center min-w-0">
              <ReadingInput unit={regional.distance}
                type="text"
                inputMode="numeric"
                placeholder="—"
                value={row.odometerInput}
                disabled={editingLocked}
                aria-label={t(`${regional.distance === "km" ? "Пробег в километрах" : "Пробег в милях"}, ${label}`, `${regional.distance === "km" ? "Odometer in kilometers" : "Odometer in miles"}, ${label}`)}
                onReading={reading => onChange(row.id, { odometerInput: reading })}
              />
              <span>{distanceLabel(t("VoiceBatchSheet.km"))}</span>
            </span>
          </label>
        )}

        <label className="voice-cell voice-cell-comment">
          <span>{t("VoiceBatchSheet.comment")}</span>
          <input
            type="text"
            maxLength={500}
            placeholder={getCategoryMeta(row.category).commentPlaceholder}
            value={row.comment}
            disabled={editingLocked}
            aria-label={t("VoiceBatchSheet.commentLabel", { label: label })}
            onChange={(event) => onChange(row.id, { comment: event.target.value })}
          />
        </label>

        {row.category === "fuel" && (
          <label className="voice-full-tank flex items-center justify-between gap-3 min-h-tap">
            <span>{t("VoiceBatchSheet.fullTank")}</span>
            <input
              type="checkbox"
              checked={row.fullTank}
              disabled={editingLocked}
              onChange={(event) => onChange(row.id, { fullTank: event.target.checked })}
            />
          </label>
        )}
      </div>

      {warnings.length > 0 && (
        <div className="voice-row-warnings">
          {warnings.map((warning, warningIndex) => (
            <span className="voice-warning-pill inline-flex items-center wrap-anywhere" key={`${warning}-${warningIndex}`}>{voiceWarning(warning)}</span>
          ))}
        </div>
      )}
    </article>
  );
}
