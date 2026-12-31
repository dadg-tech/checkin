import { date, fmt, money } from "../../domain/format";
import { labelFor, isSecretKey } from "../../domain/labels";
import { t } from "../../domain/locale";
import type { ViewContext } from "../../domain/ports";
import { viewElements, kvList } from "../../infrastructure/dom";

function fieldText(value: unknown, key = "") {
  if (typeof value === "boolean") return value ? t("Да", "Yes") : t("Нет", "No");
  const raw = String(value ?? "");
  if (/Kopecks$/.test(key)) return money(value) || raw;
  if (
    /(?:^date|^month|Date|At|Month)$/.test(key) &&
    /^\d{4}-\d{2}(?:-\d{2}(?:T.*)?)?$/.test(raw)
  ) return date(raw);
  if (typeof value === "number" && /(?:^count|^total|^quantity|Count|Days|Km|Ml)$/.test(key))
    return fmt(value);
  return raw;
}

export function createGenericViews({
  root,
}: Pick<ViewContext<HTMLElement>, "root">) {
  const { el } = viewElements(root);

  function renderGenericExtras(d: object, skipKeys: readonly string[]) {
    const skip = new Set(skipKeys);
    const entries = Object.entries(d).filter(
      ([k, v]) =>
        !skip.has(k) &&
        v != null &&
        v !== "" &&
        !isSecretKey(k) &&
        typeof v !== "object",
    );
    if (!entries.length) return;
    const box = el("details", "", root);
    el("summary", t("Прочие поля", "Other fields"), box);
    const add = kvList(box);
    for (const [key, value] of entries)
      add(labelFor(key), fieldText(value, key));
  }

  function renderValue(
    value: unknown,
    parent: HTMLElement,
    depth: number,
    labelText?: string,
  ) {
    if (value == null) return;
    if (typeof value !== "object") {
      const add = kvList(parent);
      add(labelText || "", fieldText(value));
      return;
    }
    if (depth > 3) {
      const add = kvList(parent);
      add(labelText || t("Данные", "Data"), t("[вложенные данные]", "[nested data]"));
      return;
    }
    if (Array.isArray(value)) {
      if (!value.length) return;
      const box = el("details", "", parent);
      const summary = el("summary", labelText || t("Список", "List"), box);
      el("span", t("Записей: ", "Records: ") + fmt(value.length), summary);
      for (const item of value) {
        if (item && typeof item === "object") {
          const card = el("div", "", box, "card");
          renderObjectFields(item, card, depth + 1);
        } else {
          el("p", fieldText(item), box);
        }
      }
      return;
    }
    const box = el("details", "", parent);
    const summary = el("summary", labelText || t("Подробности", "Details"), box);
    el("span", "", summary);
    renderObjectFields(value, box, depth + 1);
  }

  function renderObjectFields(obj: object, parent: HTMLElement, depth: number) {
    let shown = 0;
    for (const [key, value] of Object.entries(obj)) {
      if (value == null || value === "" || isSecretKey(key)) continue;
      if (typeof value === "object") {
        renderValue(value, parent, depth, labelFor(key));
        shown++;
      } else {
        const add = kvList(parent);
        add(labelFor(key), fieldText(value, key));
        shown++;
      }
    }
    if (!shown) el("p", t("Данных нет.", "No data."), parent, "muted");
  }

  function renderGeneric(d: unknown) {
    el("h1", "Check-in");
    if (Array.isArray(d)) {
      if (!d.length) el("p", t("Записей нет.", "No records."));
      for (const item of d) {
        const box = el("div", "", root, "card");
        if (item && typeof item === "object") renderObjectFields(item, box, 1);
        else el("p", fieldText(item), box);
      }
      return;
    }
    if (d == null || typeof d !== "object") {
      el("p", d == null ? t("Данных нет.", "No data.") : fieldText(d), root);
      return;
    }
    const box = el("div", "", root, "card");
    renderObjectFields(d, box, 1);
  }

  function renderUnavailable() {
    el("p", t(
      "Данные недоступны. Повторите запрос в Check-in.",
      "Data unavailable. Try the request again in Check-in.",
    ));
  }

  function renderHostError(text: string, toolName: string) {
    el("h1", "Check-in");
    if (toolName === "get_car_passport") {
      el(
        "p",
        t(
          "Паспорт недоступен. Для просмотра VIN и паспорта нужно разрешение passport.",
          "Vehicle passport unavailable. You need the passport permission to view the VIN and vehicle passport.",
        ),
      );
    } else {
      renderUnavailable();
    }
    if (text && text.length <= 300) el("p", text, root, "error");
  }

  return {
    renderGenericExtras,
    renderGeneric,
    renderUnavailable,
    renderHostError,
  };
}
