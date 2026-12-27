import { date, money } from "../../domain/format";
import { labelFor, isSecretKey } from "../../domain/labels";
import type { ViewContext } from "../../domain/ports";
import { viewElements, kvList } from "../../infrastructure/dom";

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
    el("summary", "Прочие поля", box);
    const add = kvList(box);
    for (const [key, value] of entries)
      add(
        labelFor(key),
        typeof value === "boolean" ? (value ? "Да" : "Нет") : String(value),
      );
  }

  function renderValue(
    value: unknown,
    parent: HTMLElement,
    depth: number,
    labelText?: string,
  ) {
    if (value == null) return;
    if (typeof value !== "object") {
      const text =
        typeof value === "boolean" ? (value ? "Да" : "Нет") : String(value);
      const add = kvList(parent);
      add(labelText || "", text);
      return;
    }
    if (depth > 3) {
      const add = kvList(parent);
      add(labelText || "Данные", "[вложенные данные]");
      return;
    }
    if (Array.isArray(value)) {
      if (!value.length) return;
      const box = el("details", "", parent);
      const summary = el("summary", labelText || "Список", box);
      el("span", "Записей: " + value.length, summary);
      for (const item of value) {
        if (item && typeof item === "object") {
          const card = el("div", "", box, "card");
          renderObjectFields(item, card, depth + 1);
        } else {
          el("p", String(item ?? ""), box);
        }
      }
      return;
    }
    const box = el("details", "", parent);
    const summary = el("summary", labelText || "Подробности", box);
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
        const label = labelFor(key);
        let text =
          typeof value === "boolean" ? (value ? "Да" : "Нет") : String(value);
        if (/Kopecks$/.test(key)) text = money(value) || text;
        if (
          key === "date" ||
          (/(Date|At)$/.test(key) && /^\d{4}-\d{2}-\d{2}/.test(text))
        )
          text = date(text);
        const add = kvList(parent);
        add(label, text);
        shown++;
      }
    }
    if (!shown) el("p", "Данных нет.", parent, "muted");
  }

  function renderGeneric(d: unknown) {
    el("h1", "Check-in");
    if (Array.isArray(d)) {
      if (!d.length) el("p", "Записей нет.");
      for (const item of d) {
        const box = el("div", "", root, "card");
        if (item && typeof item === "object") renderObjectFields(item, box, 1);
        else el("p", String(item ?? ""), box);
      }
      return;
    }
    if (d === null || typeof d !== "object") {
      el("p", String(d), root);
      return;
    }
    const box = el("div", "", root, "card");
    renderObjectFields(d, box, 1);
  }

  function renderUnavailable() {
    el("p", "Данные недоступны. Повторите запрос в Check-in.");
  }

  function renderHostError(text: string, toolName: string) {
    el("h1", "Check-in");
    if (toolName === "get_car_passport") {
      el(
        "p",
        "Паспорт недоступен. Для просмотра VIN и паспорта нужно разрешение passport.",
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
