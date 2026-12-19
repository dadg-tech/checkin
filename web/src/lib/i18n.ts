import { regionalLocale } from "./regional.ts";
import en from "./locales/en.json" with { type: "json" };
import ru from "./locales/ru.json" with { type: "json" };

export type MessageKey = keyof typeof en;
const messages: Record<Language, Record<MessageKey, string>> = { ru, en };

const key = "checkin.language";
export type Language = "ru" | "en";

export function readLanguage(read: () => string | null): Language {
  try {
    return read() === "en" ? "en" : "ru";
  } catch {
    return "ru";
  }
}

// A full navigation keeps module-level option lists and lazy screens in sync.
export const language = readLanguage(() => localStorage.getItem(key));

export const locale = regionalLocale(language);

export function translate(lang: Language, id: MessageKey): string {
  return messages[lang][id];
}

type Fields = Record<string, unknown>;

export function interpolate(pattern: string, fields: Fields): string {
  return pattern.replace(/{{([A-Za-z_]\w*)}}/g, (token, name: string) =>
    Object.hasOwn(fields, name) ? String(fields[name]) : token);
}

export function t(id: MessageKey, fields?: Fields): string;
// Retain expression pairs where values depend on runtime data.
export function t(russian: string, english: string): string;
export function t(...args: [MessageKey, Fields?] | [string, string]): string {
  if (typeof args[1] !== "string") {
    const pattern = translate(language, args[0] as MessageKey);
    return args[1] ? interpolate(pattern, args[1]) : pattern;
  }
  return language === "en" ? args[1] : args[0];
}

export function switchLanguage() {
  try {
    localStorage.setItem(key, language === "en" ? "ru" : "en");
  } catch {
    window.alert(t("language.allowStorage"));
    return;
  }
  window.location.reload();
}
