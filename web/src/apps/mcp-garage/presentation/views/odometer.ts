import { t } from "../../domain/locale";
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
    el("h1", t("История пробега", "Odometer history"));
    const items = Array.isArray(d.items) ? d.items : [];
    if (!items.length) el("p", t("Показаний пробега пока нет.", "No odometer readings yet."));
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
          ? t("Вручную", "Manual entry")
          : x.source === "expense"
            ? t("Из расхода", "From expense")
            : x.source === "service"
              ? t("Из обслуживания", "From service entry")
              : x.source;
      add(t("Источник", "Source"), source);
      if (x.expenseId != null) add(t("Расход", "Expense"), "#" + x.expenseId);
      if (x.serviceLogId != null) add(t("Работа", "Service entry"), "#" + x.serviceLogId);
      const id = Number(x.id);
      if (ctx.carId && Number.isInteger(id) && id > 0) {
        const actions = el("div", "", box, "actions");
        const panel = el("div", "", box);
        if (x.source === "manual") {
          button(
            t("Исправить", "Edit"),
            actions,
            () => {
              renderOdometerReadingEditForm(panel, x, ctx.carId);
            },
            "ghost",
          );
        }
        button(
          t("История", "History"),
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
    if (d.hasMore) el("p", t("Показана часть истории. Уточните запрос.", "Only part of the history is shown. Narrow your search."));
    mountOdometerAction(root);
  }

  function mountOdometerAction(parent: HTMLElement) {
    if (!ctx.carId) {
      el(
        "p",
        t("Добавление пробега недоступно: в аргументах инструмента не передан carId.", "Select a car before adding an odometer reading."),
        parent,
        "muted",
      );
      return;
    }
    const actions = el("div", "", parent, "actions");
    const panel = el("div", "", parent);
    button(
      t("Добавить пробег", "Add odometer reading"),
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
    form.setAttribute("aria-label", t("Добавление показания пробега", "Add odometer reading"));
    el("h3", t("Новое показание пробега", "New odometer reading"), form);
    const grid = el("div", "", form, "grid");
    const dateInput = textInput(todayString(), { type: "date" });
    const odoInput = textInput("", {
      type: "number",
      inputmode: "numeric",
      min: 1,
      max: 9999999,
      step: 1,
    });
    field(grid, t("Дата записи", "Reading date"), dateInput);
    field(grid, t("Пробег, км", "Odometer, km"), odoInput, t("Целое число от 1 до 9 999 999.", "A whole number from 1 to 9,999,999."));
    setupReview(form, panel, t("Проверить", "Review"), (review, feedback) => {
      const recordedDate = dateInput.value.trim();
      if (!dateValid(recordedDate)) {
        el("p", t("Укажите дату в формате ГГГГ-ММ-ДД.", "Enter a date as YYYY-MM-DD."), feedback, "error");
        return;
      }
      const odometerKm = positiveInt(odoInput.value, 1, 9999999);
      if (odometerKm == null) {
        el(
          "p",
          t("Укажите пробег целым числом от 1 до 9 999 999 км.", "Enter a whole number from 1 to 9,999,999 km."),
          feedback,
          "error",
        );
        return;
      }
      const args = { carId, recordedDate, odometerKm };
      confirmWrite(ctx.write, review, {
        tool: "add_odometer_reading",
        title: t("Подтвердить показание пробега", "Confirm odometer reading"),
        summary: [
          { label: t("Машина", "Car"), value: "#" + carId },
          { label: t("Дата", "Date"), value: date(recordedDate) },
          { label: t("Пробег", "Odometer"), value: km(odometerKm) },
        ],
        args,
        keyPart: args,
        confirmLabel: t("Записать пробег", "Save reading"),
        successTitle: t("Пробег записан", "Reading saved"),
        successText: () => t("Показание пробега сохранено.", "The odometer reading has been saved."),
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
      el("p", t("Не удалось определить ID показания.", "Could not identify the odometer reading."), panel, "error");
      return;
    }
    const orig = {
      recordedDate: String(reading.recordedDate || "").slice(0, 10),
      odometerKm: String(reading.odometerKm ?? ""),
    };
    const form = el("form", "", panel, "card form");
    form.noValidate = true;
    form.setAttribute("aria-label", t("Исправление показания пробега", "Edit odometer reading"));
    el("h3", t("Исправить показание пробега", "Edit odometer reading"), form);
    const grid = el("div", "", form, "grid");
    const dateInput = textInput(orig.recordedDate, { type: "date" });
    field(grid, t("Дата записи", "Reading date"), dateInput);
    const odoInput = textInput(orig.odometerKm, {
      type: "number",
      inputmode: "numeric",
      min: 1,
      max: 9999999,
      step: 1,
    });
    field(grid, t("Пробег, км", "Odometer, km"), odoInput);
    setupReview(form, panel, t("Проверить изменения", "Review changes"), (review, feedback) => {
      const changes: OdometerChanges = {};
      const summary: SummaryRow[] = [];
      const nextDate = dateInput.value.trim();
      const nextOdo = odoInput.value.trim();
      if (nextDate !== orig.recordedDate) {
        if (!dateValid(nextDate)) {
          el("p", t("Укажите дату в формате ГГГГ-ММ-ДД.", "Enter a date as YYYY-MM-DD."), feedback, "error");
          return;
        }
        changes.recordedDate = nextDate;
        summary.push({
          label: t("Дата", "Date"),
          value: date(orig.recordedDate) + " → " + date(nextDate),
        });
      }
      if (nextOdo !== orig.odometerKm) {
        const value = positiveInt(nextOdo, 1, 9999999);
        if (value == null) {
          el(
            "p",
            t("Укажите пробег целым числом от 1 до 9 999 999 км.", "Enter a whole number from 1 to 9,999,999 km."),
            feedback,
            "error",
          );
          return;
        }
        changes.odometerKm = value;
        summary.push({
          label: t("Пробег", "Odometer"),
          value: km(orig.odometerKm) + " → " + km(value),
        });
      }
      if (!Object.keys(changes).length) {
        el("p", t("Изменений нет.", "No changes."), feedback, "muted");
        return;
      }
      const args = { carId, readingId, ...changes };
      confirmWrite(ctx.write, review, {
        tool: "update_odometer_reading",
        title: t("Подтвердить изменение пробега", "Confirm odometer changes"),
        summary,
        args,
        keyPart: args,
        confirmLabel: t("Сохранить изменения", "Save changes"),
        successTitle: t("Показание обновлено", "Reading updated"),
        successText: () => t("Изменения показания пробега сохранены.", "Your changes to the odometer reading have been saved."),
      });
    });
  }

  return { renderOdometerHistory, mountOdometerAction };
}
