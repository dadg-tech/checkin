import { t } from "../../../lib/i18n.ts";
import type { ThemePreference } from "../../../lib/theme.ts";
import { Icon } from "../../../components/Icons.tsx";

interface CarAppearanceSectionProps {
  themePref: ThemePreference;
  onChangeTheme: (pref: ThemePreference) => void;
}

export function CarAppearanceSection({ themePref, onChangeTheme }: CarAppearanceSectionProps) {
  return (
    <div>
      <h3 className="form-group-label"><Icon name="sun" size={17} /> {t("CarSheet.appearance")}</h3>
      <div className="form-group">
        <div className="form-cell">
          <label>{t("CarSheet.theme")}</label>
          <div className="mini-seg" role="group" aria-label={t("CarSheet.theme2")}>
            {(
              [
                ["system", t("CarSheet.auto")],
                ["light", t("CarSheet.light")],
                ["dark", t("CarSheet.dark")],
              ] as const
            ).map(([value, label]) => (
              <button
                key={value}
                type="button"
                aria-pressed={themePref === value}
                onClick={() => onChangeTheme(value)}
              >
                {label}
              </button>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}
