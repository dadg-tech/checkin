import {
  km,
  date,
  dateValid,
  todayString,
  positiveInt,
} from "../../domain/format";
import type {
  OdometerChanges,
  OdometerReading,
  Page,
  SummaryRow,
} from "../../domain/types";
import type { ViewContext } from "../../domain/ports";
import {
  viewElements,
  actionTrigger,
  button,
  clear,
  field,
  textInput,
  kvList,
} from "../../infrastructure/dom";
import { confirmWrite, setupReview } from "../write-review";

export function createOdometerViews(ctx: ViewContext<HTMLElement>) {
  const { root } = ctx;
  const { el } = viewElements(root);

  function renderOdometerHistory(d: Page<OdometerReading>) {
    el("h1", "История пробега");
    const items = Array.isArray(d.items) ? d.items : [];
    if (!items.length) el("p", "Показаний пробега пока нет.");
    for (const x of items) {
      const box = el("div", "", root, "card");
      const head = el("div", "", box, "row-head");
      const kmText = km(x.odometerKm);
      const strong = el("strong", kmText, head);
      strong.style.color = "var(--ink)";
      strong.style.margin = "0";
      el("span", date(x.recordedDate), head, "muted");
      const add = kvList(box);
      const source =
        x.source === "manual"
          ? "Вручную"
          : x.source === "expense"
            ? "Из расхода"
            : x.source === "service"
              ? "Из обслуживания"
              : x.source;
      add("Источник", source);
      if (x.expenseId != null) add("Расход", "#" + x.expenseId);
      if (x.serviceLogId != null) add("Работа", "#" + x.serviceLogId);
      const id = Number(x.id);
      if (ctx.carId && Number.isInteger(id) && id > 0) {
        const actions = el("div", "", box, "actions");
        const panel = el("div", "", box);
        if (x.source === "manual") {
          button(
            "Исправить",
            actions,
            () => {
              renderOdometerReadingEditForm(panel, x, ctx.carId);
            },
            "ghost",
          );
        }
        button(
          "История",
          actions,
          (trigger) => {
            ctx.openTool(
              "get_record_history",
              { carId: ctx.carId, readingId: id },
              actionTrigger(trigger),
            );
          },
          "ghost",
        );
      }
    }
    if (d.hasMore) el("p", "Показана часть истории. Уточните запрос.");
    mountOdometerAction(root);
  }

  function mountOdometerAction(parent: HTMLElement) {
    if (!ctx.carId) {
      el(
        "p",
        "Добавление пробега недоступно: в аргументах инструмента не передан carId.",
        parent,
        "muted",
      );
      return;
    }
    const actions = el("div", "", parent, "actions");
    const panel = el("div", "", parent);
    button(
      "Добавить пробег",
      actions,
      () => {
        renderOdometerForm(panel, ctx.carId);
      },
      "primary",
    );
  }

  function renderOdometerForm(panel: HTMLElement, carId: number | null) {
    clear(panel);
    const form = el("form", "", panel, "card form");
    form.noValidate = true;
    form.setAttribute("aria-label", "Добавление показания пробега");
    el("h3", "Новое показание пробега", form);
    const grid = el("div", "", form, "grid");
    const dateInput = textInput(todayString(), { type: "date" });
    const odoInput = textInput("", {
      type: "number",
      inputmode: "numeric",
      min: 1,
      max: 9999999,
      step: 1,
    });
    field(grid, "Дата записи", dateInput);
    field(grid, "Пробег, км", odoInput, "Целое число от 1 до 9 999 999.");
    setupReview(form, panel, "Проверить", (review, feedback) => {
      const recordedDate = dateInput.value.trim();
      if (!dateValid(recordedDate)) {
        el("p", "Укажите дату в формате ГГГГ-ММ-ДД.", feedback, "error");
        return;
      }
      const odometerKm = positiveInt(odoInput.value, 1, 9999999);
      if (odometerKm == null) {
        el(
          "p",
          "Укажите пробег целым числом от 1 до 9 999 999 км.",
          feedback,
          "error",
        );
        return;
      }
      const args = { carId, recordedDate, odometerKm };
      confirmWrite(ctx.write, review, {
        tool: "add_odometer_reading",
        title: "Подтвердить показание пробега",
        summary: [
          { label: "Машина", value: "#" + carId },
          { label: "Дата", value: date(recordedDate) },
          { label: "Пробег", value: km(odometerKm) },
        ],
        args,
        keyPart: args,
        confirmLabel: "Записать пробег",
        successTitle: "Пробег записан",
        successText: () => "Показание пробега сохранено.",
      });
    });
  }

  function renderOdometerReadingEditForm(
    panel: HTMLElement,
    reading: OdometerReading,
    carId: number | null,
  ) {
    clear(panel);
    const readingId = Number(reading.id);
    if (!Number.isInteger(readingId) || readingId <= 0) {
      el("p", "Не удалось определить ID показания.", panel, "error");
      return;
    }
    const orig = {
      recordedDate: String(reading.recordedDate || "").slice(0, 10),
      odometerKm: String(reading.odometerKm ?? ""),
    };
    const form = el("form", "", panel, "card form");
    form.noValidate = true;
    form.setAttribute("aria-label", "Исправление показания пробега");
    el("h3", "Исправить показание пробега", form);
    const grid = el("div", "", form, "grid");
    const dateInput = textInput(orig.recordedDate, { type: "date" });
    field(grid, "Дата записи", dateInput);
    const odoInput = textInput(orig.odometerKm, {
      type: "number",
      inputmode: "numeric",
      min: 1,
      max: 9999999,
      step: 1,
    });
    field(grid, "Пробег, км", odoInput);
    setupReview(form, panel, "Проверить изменения", (review, feedback) => {
      const changes: OdometerChanges = {};
      const summary: SummaryRow[] = [];
      const nextDate = dateInput.value.trim();
      const nextOdo = odoInput.value.trim();
      if (nextDate !== orig.recordedDate) {
        if (!dateValid(nextDate)) {
          el("p", "Укажите дату в формате ГГГГ-ММ-ДД.", feedback, "error");
          return;
        }
        changes.recordedDate = nextDate;
        summary.push({
          label: "Дата",
          value: date(orig.recordedDate) + " → " + date(nextDate),
        });
      }
      if (nextOdo !== orig.odometerKm) {
        const value = positiveInt(nextOdo, 1, 9999999);
        if (value == null) {
          el(
            "p",
            "Укажите пробег целым числом от 1 до 9 999 999 км.",
            feedback,
            "error",
          );
          return;
        }
        changes.odometerKm = value;
        summary.push({
          label: "Пробег",
          value: km(orig.odometerKm) + " → " + km(value),
        });
      }
      if (!Object.keys(changes).length) {
        el("p", "Изменений нет.", feedback, "muted");
        return;
      }
      const args = { carId, readingId, ...changes };
      confirmWrite(ctx.write, review, {
        tool: "update_odometer_reading",
        title: "Подтвердить изменение пробега",
        summary,
        args,
        keyPart: args,
        confirmLabel: "Сохранить изменения",
        successTitle: "Показание обновлено",
        successText: () => "Изменения показания пробега сохранены.",
      });
    });
  }

  return { renderOdometerHistory, mountOdometerAction };
}
