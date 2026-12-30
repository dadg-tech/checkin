import { Icon } from "../ui/Icon.tsx";
import { language, switchLanguage } from "../lib/i18n.ts";

export function LanguageSwitch({ className, compact = false }: { className: string; compact?: boolean }) {
  const target = language === "ru" ? "en" : "ru";
  const label = target === "en" ? "English (beta)" : "Русский";
  return (
    <button type="button" className={className} onClick={switchLanguage}
      lang={target} aria-label={label} title={compact ? label : undefined}>
      <Icon name="globe" size={compact ? 20 : 18} />
      <span>{compact ? target.toUpperCase() : label}</span>
    </button>
  );
}
