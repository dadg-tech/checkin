import { t } from "./i18n.ts";

// The server uses this exact name to identify an unconfigured car.
export const defaultCarName = "Мой автомобиль";

export function displayCarName(name: string) {
  return name === defaultCarName ? t("car-name.myCar") : name;
}

// Saving unrelated profile edits must not rename a car when the UI language changes.
export function storedCarName(input: string, original: string) {
  const name = input.trim();
  return name === displayCarName(original) ? original : name;
}
