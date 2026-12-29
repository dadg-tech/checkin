import {
  expenseDate,
  refundLabel,
  fmt,
  km,
  date,
  join,
  money,
  dateValid,
  positiveInt,
  rublesToKopecks,
  kopecksString,
  kopecksToRubles,
  amountValue,
} from "../../domain/format";
import {
  statusLabel,
  categoryOptions,
  tankLabels,
  categoryLabel,
} from "../../domain/labels";
import type {
  AttachmentsPayload,
  ExpenseChanges,
  ExpenseRecord,
  ItemsPayload,
  OdometerReading,
  Page,
  ServiceChanges,
  ServiceRecord,
  ServiceVisit,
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
  textArea,
  selectInput,
} from "../../infrastructure/dom";
import { confirmWrite, setupReview } from "../write-review";

export function createExpenseAndServiceViews(
  ctx: ViewContext<HTMLElement>,
  renderAttachments: (data: AttachmentsPayload) => void,
  renderOdometerHistory: (data: Page<OdometerReading>) => void,
) {
  const { root } = ctx;
  const { el, row } = viewElements(root);

  function renderServiceVisit(d: ServiceVisit) {
    el("h1", "Перед визитом в сервис");
    el("p", join(d.name, d.odometerUpdatedAt && km(d.odometerKm)));
    const tasks = d.maintenance?.items || [],
      issues = d.openIssues?.items || [];
    if (!tasks.length && !issues.length)
      el("p", "В плане нет работ и открытых проблем.");
    for (const x of tasks)
      row(
        x.title,
        join(statusLabel[x.status ?? ""], date(x.dueDate), km(x.dueOdometerKm)),
        x.status === "overdue"
          ? "Согласуйте ближайшую дату с сервисом."
          : x.status === "due_soon"
            ? "Запланируйте визит до наступления срока."
            : "Сверьте интервал с сервисной книжкой.",
      );
    for (const x of issues)
      row(
        x.title,
        "Открытая проблема",
        "Опишите мастеру условия появления проблемы и уточните план диагностики.",
      );
    if (d.maintenance?.hasMore || d.openIssues?.hasMore)
      el("p", "Показана часть плана. Запросите больше записей.");
  }

  function renderItems(d: ItemsPayload) {
    const plan =
      "odometerKm" in d &&
      !d.items.some(
        (x) => x && ("date" in x || "doneDate" in x || "chassis" in x),
      );
    const reference = d.items[0]?.chassis;
    const first = d.items[0];
    if (!d.items.length) {
      if (ctx.toolName === "get_expenses") {
        el("h1", "Расходы");
        el("p", "Расходов нет.");
      } else if (ctx.toolName === "get_attachments") {
        renderAttachments(d);
      } else if (ctx.toolName === "get_odometer_history") {
        renderOdometerHistory(d);
      } else {
        el("h1", "Нет совпадений");
        el("p", "Попробуйте изменить запрос или период.");
      }
      return;
    }
    if (plan) {
      el("h1", "Предстоящие ТО");
      for (const x of d.items)
        row(
          x.title,
          join(
            statusLabel[x.status ?? ""],
            date(x.dueDate),
            km(x.dueOdometerKm),
          ),
          join(
            x.kmRemaining != null && "Остаток " + km(x.kmRemaining),
            x.estimatedDueDate && "Прогноз " + date(x.estimatedDueDate),
            money(x.expectedAmountKopecks, d.currency),
            x.notes,
          ),
        );
      if (d.hasMore) el("p", "Показана часть результатов. Уточните запрос.");
      return;
    }
    if (reference) {
      el("h1", "Справочник BMW");
      el(
        "p",
        "Примеры комплектаций. Уточните вариант по документам автомобиля.",
      );
      for (const x of d.items)
        row(
          x.chassis + " · " + x.model,
          join(x.engine, x.market),
          join(x.drive, x.gearbox),
        );
      if (d.hasMore) el("p", "Показана часть результатов. Уточните запрос.");
      return;
    }
    if (
      first &&
      ("date" in first || "amountKopecks" in first) &&
      ("category" in first || "amount" in first)
    ) {
      renderExpenses(d);
      return;
    }
    if (
      first &&
      ("originalName" in first ||
        ("contentType" in first && "sizeBytes" in first))
    ) {
      renderAttachments(d);
      return;
    }
    if (first && "recordedDate" in first && "odometerKm" in first) {
      renderOdometerHistory(d);
      return;
    }
    if (first && ("doneDate" in first || "kind" in first) && "title" in first) {
      renderServiceHistory(d);
      return;
    }
    if (first && "reportedDate" in first && "severity" in first) {
      el("h1", "Неисправности");
      for (const x of d.items)
        row(
          x.title,
          join(
            x.severity,
            x.status,
            date(x.reportedDate),
            km(x.reportedOdometerKm),
          ),
          x.description,
        );
      if (d.hasMore) el("p", "Показана часть результатов. Уточните запрос.");
      return;
    }
    el("h1", "История обслуживания");
    if (!d.items.length) el("p", "Попробуйте изменить запрос или период.");
    for (const x of d.items)
      row(
        x.title,
        join(date(x.doneDate), km(x.odometerKm), money(x.amountKopecks)),
        x.comment,
      );
    if (d.hasMore) el("p", "Показана часть результатов. Уточните запрос.");
  }

  function renderServiceHistory(
    d: Page<ServiceRecord> & { items: ServiceRecord[] },
  ) {
    el("h1", "История обслуживания");
    for (const x of d.items) {
      const item = row(
        x.title,
        join(date(x.doneDate), km(x.odometerKm), money(x.amountKopecks)),
        x.comment || "Дополнительных сведений нет",
      );
      if (ctx.carId && Number.isInteger(Number(x.id)) && Number(x.id) > 0) {
        const actions = el("div", "", item.bodyHost, "actions");
        const panel = el("div", "", item.bodyHost);
        button(
          "Исправить",
          actions,
          () => {
            item.box.open = true;
            renderServiceEditForm(panel, x, ctx.carId);
          },
          "ghost",
        );
        button(
          "Вложения",
          actions,
          (trigger) => {
            ctx.openTool(
              "get_attachments",
              { carId: ctx.carId, serviceLogId: Number(x.id) },
              actionTrigger(trigger),
            );
          },
          "ghost",
        );
        button(
          "История",
          actions,
          (trigger) => {
            ctx.openTool(
              "get_record_history",
              { carId: ctx.carId, serviceLogId: Number(x.id) },
              actionTrigger(trigger),
            );
          },
          "ghost",
        );
      }
    }
    if (d.hasMore) el("p", "Показана часть результатов. Уточните запрос.");
  }

  function renderExpenses(d: Page<ExpenseRecord> & { items: ExpenseRecord[] }) {
    el("h1", "Расходы");
    el(
      "p",
      "Записей: " + d.items.length + (d.hasMore ? " · показана часть" : ""),
    );
    if (!ctx.carId)
      el(
        "p",
        "Изменение записей недоступно: в аргументах инструмента не передан carId.",
        root,
        "muted",
      );
    for (const x of d.items) {
      const item = row(
        join(
          refundLabel(x),
          categoryLabel(x.category),
          amountValue(x),
          date(expenseDate(x)),
        ),
        join(
          x.odometerKm != null && km(x.odometerKm),
          x.litersMl != null &&
            (x.litersMl / 1000).toLocaleString("ru-RU") + " л",
          x.tankStatus === "unknown"
            ? "неизвестно, полный ли бак"
            : x.isFullTank === false && "частичная заправка",
          x.attachmentCount ? "вложений: " + x.attachmentCount : "",
        ),
        join(x.refundReason, x.comment) || "Без комментария",
      );
      for (const part of x.lineItems || []) {
        el(
          "p",
          join(
            part.name,
            part.quantity + (part.unit ? " " + part.unit : ""),
            money(part.amountKopecks),
          ),
          item.bodyHost,
        );
      }
      const actions = el("div", "", item.bodyHost, "actions");
      const panel = el("div", "", item.bodyHost);
      const id = Number(x.id);
      if (ctx.carId && Number.isInteger(id) && id > 0) {
        button(
          "Исправить",
          actions,
          () => {
            item.box.open = true;
            renderExpenseEditForm(panel, x, ctx.carId);
          },
          "ghost",
        );
        button(
          "Вложения",
          actions,
          (trigger) => {
            ctx.openTool(
              "get_attachments",
              { carId: ctx.carId, expenseId: id },
              actionTrigger(trigger),
            );
          },
          "ghost",
        );
        button(
          "История",
          actions,
          (trigger) => {
            ctx.openTool(
              "get_record_history",
              { carId: ctx.carId, expenseId: id },
              actionTrigger(trigger),
            );
          },
          "ghost",
        );
      }
    }
    if (d.hasMore) el("p", "Показана часть результатов. Уточните запрос.");
  }

  function renderExpenseEditForm(
    panel: HTMLElement,
    expense: ExpenseRecord,
    carId: number | null,
  ) {
    clear(panel);
    const expenseId = Number(expense.id);
    if (!Number.isInteger(expenseId) || expenseId <= 0) {
      el("p", "Не удалось определить ID расхода.", panel, "error");
      return;
    }
    const origAmountRaw = expense.amountKopecks ?? expense.amount;
    const origKopecks = kopecksString(origAmountRaw);
    const orig = {
      date: String(expenseDate(expense) || "").slice(0, 10),
      category: String(expense.category || "other"),
      amountRubles: kopecksToRubles(origKopecks),
      comment: String(expense.comment || ""),
      odometerKm: expense.odometerKm == null ? "" : String(expense.odometerKm),
      litersMl: expense.litersMl == null ? "" : String(expense.litersMl),
      tankStatus:
        expense.tankStatus ||
        (expense.isFullTank == null
          ? ""
          : expense.isFullTank
            ? "full"
            : "partial"),
    };
    const form = el("form", "", panel, "card form");
    form.noValidate = true;
    form.setAttribute("aria-label", "Исправление расхода");
    el("h3", "Исправить расход", form);
    const grid = el("div", "", form, "grid");
    const monthOnly = expense.datePrecision === "month";
    const dateInput = textInput(orig.date, {
      type: monthOnly ? "text" : "date",
    });
    field(grid, monthOnly ? "Месяц или точная дата" : "Дата", dateInput);
    const catInput = selectInput(categoryOptions, orig.category);
    field(grid, "Категория", catInput);
    const amountInput = textInput(orig.amountRubles, { inputmode: "decimal" });
    field(grid, "Сумма, ₽", amountInput, "Например, 1250.50");
    const commentInput = textArea(orig.comment);
    field(
      grid,
      "Комментарий",
      commentInput,
      "Пустой комментарий очистит поле.",
      true,
    );
    const odoInput = textInput(orig.odometerKm, {
      type: "number",
      inputmode: "numeric",
      min: 1,
      max: 9999999,
      step: 1,
    });
    field(grid, "Пробег, км", odoInput, "Оставьте пустым, чтобы не менять.");
    const litersInput = textInput(orig.litersMl, {
      type: "number",
      inputmode: "numeric",
      min: 1,
      step: 1,
    });
    field(grid, "Топливо, мл", litersInput, "Только для категории «Топливо».");
    const tankInput = selectInput(
      [["", "Не менять"], ...Object.entries(tankLabels)],
      orig.tankStatus,
    );
    field(grid, "Заправка", tankInput);
    setupReview(form, panel, "Проверить изменения", (review, feedback) => {
      const next = {
        date: dateInput.value.trim(),
        category: catInput.value,
        amountRubles: amountInput.value.trim(),
        comment: commentInput.value.trim(),
        odometerKm: odoInput.value.trim(),
        litersMl: litersInput.value.trim(),
        tankStatus: tankInput.value,
      };
      const changes: ExpenseChanges = {};
      const summary: SummaryRow[] = [];
      if (next.date !== orig.date) {
        const month = /^\d{4}-(0[1-9]|1[0-2])$/.test(next.date);
        if (!month && !dateValid(next.date)) {
          el(
            "p",
            "Укажите месяц ГГГГ-ММ или дату ГГГГ-ММ-ДД.",
            feedback,
            "error",
          );
          return;
        }
        changes.date = next.date;
        if (monthOnly || month) changes.datePrecision = month ? "month" : "day";
        summary.push({
          label: "Дата",
          value: date(orig.date) + " → " + date(next.date),
        });
      }
      if (next.category !== orig.category) {
        changes.category = next.category;
        summary.push({
          label: "Категория",
          value:
            categoryLabel(orig.category) + " → " + categoryLabel(next.category),
        });
      }
      const nextKopecks = rublesToKopecks(next.amountRubles);
      if (nextKopecks == null) {
        el(
          "p",
          "Укажите сумму положительным числом с точностью до копеек.",
          feedback,
          "error",
        );
        return;
      }
      if (origKopecks && nextKopecks !== BigInt(origKopecks)) {
        changes.amountRubles = kopecksToRubles(nextKopecks.toString());
        summary.push({
          label: "Сумма",
          value: money(origKopecks) + " → " + money(nextKopecks.toString()),
        });
      } else if (!origKopecks && nextKopecks > 0n) {
        changes.amountRubles = kopecksToRubles(nextKopecks.toString());
        summary.push({ label: "Сумма", value: money(nextKopecks.toString()) });
      }
      if (next.comment !== orig.comment) {
        changes.comment = next.comment;
        summary.push({
          label: "Комментарий",
          value: (orig.comment || "—") + " → " + (next.comment || "—"),
        });
      }
      if (next.odometerKm !== "" && next.odometerKm !== orig.odometerKm) {
        const value = positiveInt(next.odometerKm, 1, 9999999);
        if (value == null) {
          el(
            "p",
            "Пробег должен быть целым числом от 1 до 9 999 999.",
            feedback,
            "error",
          );
          return;
        }
        changes.odometerKm = value;
        summary.push({
          label: "Пробег",
          value:
            (orig.odometerKm ? km(orig.odometerKm) : "—") + " → " + km(value),
        });
      }
      const fuelCategory = next.category === "fuel";
      if (
        fuelCategory &&
        next.litersMl !== "" &&
        next.litersMl !== orig.litersMl
      ) {
        const value = positiveInt(next.litersMl, 1, 100000000);
        if (value == null) {
          el(
            "p",
            "Объём топлива укажите в миллилитрах целым числом.",
            feedback,
            "error",
          );
          return;
        }
        changes.litersMl = value;
        summary.push({
          label: "Топливо, мл",
          value:
            (orig.litersMl ? fmt(orig.litersMl) : "—") + " → " + fmt(value),
        });
      }
      if (
        fuelCategory &&
        next.tankStatus &&
        next.tankStatus !== orig.tankStatus
      ) {
        changes.tankStatus = next.tankStatus;
        summary.push({
          label: "Заправка",
          value:
            (tankLabels[orig.tankStatus] || "—") +
            " → " +
            tankLabels[next.tankStatus],
        });
      }
      if (!Object.keys(changes).length) {
        el("p", "Изменений нет. Поправьте нужные поля.", feedback, "muted");
        return;
      }
      const args = { carId, expenseId, ...changes };
      confirmWrite(ctx.write, review, {
        tool: "update_expense",
        title: "Подтвердить изменение расхода",
        intro:
          "Будут изменены только отмеченные поля расхода #" + expenseId + ".",
        summary,
        args,
        keyPart: args,
        confirmLabel: "Сохранить изменения",
        successTitle: "Расход обновлён",
        successText: () => "Изменения расхода сохранены.",
      });
    });
  }

  function renderServiceEditForm(
    panel: HTMLElement,
    log: ServiceRecord,
    carId: number | null,
  ) {
    clear(panel);
    const serviceLogId = Number(log.id);
    if (!Number.isInteger(serviceLogId) || serviceLogId <= 0) {
      el("p", "Не удалось определить ID записи обслуживания.", panel, "error");
      return;
    }
    const kindOptions: [string, string][] = [
      ["service", "ТО"],
      ["repair", "Ремонт"],
      ["document", "Документ"],
    ];
    const orig = {
      kind: String(log.kind || "service"),
      title: String(log.title || ""),
      doneDate: String(log.doneDate || "").slice(0, 10),
      odometerKm: log.odometerKm == null ? "" : String(log.odometerKm),
      comment: String(log.comment || ""),
    };
    const form = el("form", "", panel, "card form");
    form.noValidate = true;
    form.setAttribute("aria-label", "Исправление записи обслуживания");
    el("h3", "Исправить запись обслуживания", form);
    if (log.amountKopecks != null)
      el(
        "p",
        "Стоимость: " +
          money(log.amountKopecks) +
          ". Связанные платежи меняются в приложении.",
        form,
        "muted",
      );
    const grid = el("div", "", form, "grid");
    const kindInput = selectInput(kindOptions, orig.kind);
    field(grid, "Тип работы", kindInput);
    const titleInput = textInput(orig.title);
    field(grid, "Название", titleInput, "", true);
    const dateInput = textInput(orig.doneDate, { type: "date" });
    field(grid, "Дата выполнения", dateInput);
    const odoInput = textInput(orig.odometerKm, {
      type: "number",
      inputmode: "numeric",
      min: 1,
      max: 9999999,
      step: 1,
    });
    field(grid, "Пробег, км", odoInput, "Оставьте пустым, чтобы не менять.");
    const commentInput = textArea(orig.comment);
    field(
      grid,
      "Комментарий",
      commentInput,
      "Пустой комментарий очистит поле.",
      true,
    );
    setupReview(form, panel, "Проверить изменения", (review, feedback) => {
      const next = {
        kind: kindInput.value,
        title: titleInput.value.trim(),
        doneDate: dateInput.value.trim(),
        odometerKm: odoInput.value.trim(),
        comment: commentInput.value.trim(),
      };
      const changes: ServiceChanges = {};
      const summary: SummaryRow[] = [];
      if (next.kind !== orig.kind) {
        changes.kind = next.kind;
        const label = (v: string) =>
          (kindOptions.find(([k]) => k === v) || [v, v])[1];
        summary.push({
          label: "Тип",
          value: label(orig.kind) + " → " + label(next.kind),
        });
      }
      if (next.title !== orig.title) {
        if (!next.title) {
          el("p", "Название не может быть пустым.", feedback, "error");
          return;
        }
        changes.title = next.title;
        summary.push({
          label: "Название",
          value: orig.title + " → " + next.title,
        });
      }
      if (next.doneDate !== orig.doneDate) {
        if (!dateValid(next.doneDate)) {
          el("p", "Укажите дату в формате ГГГГ-ММ-ДД.", feedback, "error");
          return;
        }
        changes.doneDate = next.doneDate;
        summary.push({
          label: "Дата",
          value: date(orig.doneDate) + " → " + date(next.doneDate),
        });
      }
      if (next.odometerKm !== "" && next.odometerKm !== orig.odometerKm) {
        const value = positiveInt(next.odometerKm, 1, 9999999);
        if (value == null) {
          el(
            "p",
            "Пробег должен быть целым числом от 1 до 9 999 999.",
            feedback,
            "error",
          );
          return;
        }
        changes.odometerKm = value;
        summary.push({
          label: "Пробег",
          value:
            (orig.odometerKm ? km(orig.odometerKm) : "—") + " → " + km(value),
        });
      }
      if (next.comment !== orig.comment) {
        changes.comment = next.comment;
        summary.push({
          label: "Комментарий",
          value: (orig.comment || "—") + " → " + (next.comment || "—"),
        });
      }
      if (!Object.keys(changes).length) {
        el("p", "Изменений нет. Поправьте нужные поля.", feedback, "muted");
        return;
      }
      const args = { carId, serviceLogId, ...changes };
      confirmWrite(ctx.write, review, {
        tool: "update_service_log",
        title: "Подтвердить изменение записи",
        intro:
          "Будут изменены только отмеченные поля записи #" + serviceLogId + ".",
        summary,
        args,
        keyPart: args,
        confirmLabel: "Сохранить изменения",
        successTitle: "Запись обновлена",
        successText: () => "Изменения записи обслуживания сохранены.",
      });
    });
  }

  return { renderServiceVisit, renderItems };
}
