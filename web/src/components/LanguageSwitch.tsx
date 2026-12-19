import { language, switchLanguage } from "../lib/i18n.ts";

export function LanguageSwitch({ className }: { className: string }) {
  return (
    <button type="button" className={className} onClick={switchLanguage}>
      {language === "ru" ? <span lang="en">English (beta)</span> : <span lang="ru">Русский</span>}
    </button>
  );
}
