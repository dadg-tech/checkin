export type WidgetLanguage = "ru" | "en";

// Each sandboxed widget has its own module scope. Resolve labels at render
// time, after the host has supplied its locale in the initialization reply.
let language: WidgetLanguage = "ru";

export function supportedLanguage(value: unknown): WidgetLanguage | undefined {
  if (typeof value !== "string") return;
  const code = value.trim().split(/[-_]/)[0]?.toLowerCase();
  if (code === "ru" || code === "en") return code;
}

export function setLanguage(value: WidgetLanguage) {
  language = value;
}

export function t(ru: string, en: string) {
  return language === "en" ? en : ru;
}

export function localizedLabels<K extends string>(
  ru: Readonly<Record<K, string>>,
  en: Readonly<Record<K, string>>,
): () => Readonly<Record<string, string>> {
  return () => (language === "en" ? en : ru);
}
