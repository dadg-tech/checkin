import { regionalLocale } from "./regional.ts";

type Catalog = typeof import("./locales/en.json");
export type MessageKey = keyof Catalog;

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

export async function loadCatalog(lang: Language): Promise<Catalog> {
  const catalog = lang === "en" ? await import("./locales/en.ts") : await import("./locales/ru.ts");
  return catalog.default;
}

// Labels in modules imported by both the garage and Parts are evaluated at startup.
const messages = await loadCatalog(language).catch(error => {
  if (typeof document !== "undefined") {
    const retry = document.createElement("button");
    retry.textContent = language === "en" ? "Could not load Check-in. Retry" : "Не удалось загрузить Чек-ин. Повторить";
    retry.onclick = () => window.location.reload();
    document.getElementById("root")?.replaceChildren(retry);
  }
  throw error;
});

// Optional screens install their own messages before evaluating module-level labels.
export function addMessages(section: Partial<Catalog>) {
  Object.assign(messages, section);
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
    const pattern = messages[args[0] as MessageKey];
    return args[1] ? interpolate(pattern, args[1]) : pattern;
  }
  return language === "en" ? args[1] : args[0];
}

export async function switchLanguage() {
  const next = language === "en" ? "ru" : "en";
  try {
    await loadCatalog(next);
  } catch {
    window.alert(t("api.couldNotCompleteTheActionCheckYourConnection"));
    return;
  }
  try {
    localStorage.setItem(key, next);
  } catch {
    window.alert(t("language.allowStorage"));
    return;
  }
  window.location.reload();
}
