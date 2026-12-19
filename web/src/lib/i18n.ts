const key = "checkin.language";
type Language = "ru" | "en";

export function readLanguage(read: () => string | null): Language {
  try {
    return read() === "en" ? "en" : "ru";
  } catch {
    return "ru";
  }
}

// A full navigation keeps module-level option lists and lazy screens in sync.
export const language = readLanguage(() => localStorage.getItem(key));

export const locale = language === "en" ? "en-GB" : "ru-RU";

export function t(ru: string, en: string): string {
  return language === "en" ? en : ru;
}

export function switchLanguage() {
  try {
    localStorage.setItem(key, language === "en" ? "ru" : "en");
  } catch {
    window.alert(t("Чтобы изменить язык, разрешите хранение данных сайта.", "Allow site storage to switch languages."));
    return;
  }
  window.location.reload();
}
