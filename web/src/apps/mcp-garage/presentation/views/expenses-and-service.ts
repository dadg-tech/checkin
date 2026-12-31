import { t } from "../../domain/locale";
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
    el("h1", t("Перед визитом в сервис", "Before your service visit"));
    el("p", join(d.name, d.odometerUpdatedAt && km(d.odometerKm)));
    const tasks = d.maintenance?.items || [],
      issues = d.openIssues?.items || [];
    if (!tasks.length && !issues.length)
      el("p", t("В плане нет работ и открытых проблем.", "No planned work or open issues."));
    for (const x of tasks)
      row(
        x.title,
        join(statusLabel()[x.status ?? ""], date(x.dueDate), km(x.dueOdometerKm)),
        x.status === "overdue"
          ? t("Согласуйте ближайшую дату с сервисом.", "Arrange the next available date with the workshop.")
          : x.status === "due_soon"
            ? t("Запланируйте визит до наступления срока.", "Book a visit before the due date.")
            : t("Сверьте интервал с сервисной книжкой.", "Check the interval in the service book."),
      );
    for (const x of issues)
      row(
        x.title,
        t("Открытая проблема", "Open issue"),
        t("Опишите мастеру условия появления проблемы и уточните план диагностики.", "Tell the mechanic when the issue occurs and ask how they plan to diagnose it."),
      );
    if (d.maintenance?.hasMore || d.openIssues?.hasMore)
      el("p", t("Показана часть плана. Запросите больше записей.", "Only part of the plan is shown. Request more entries."));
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
        el("h1", t("Расходы", "Expenses"));
        el("p", t("Расходов нет.", "No expenses."));
      } else if (ctx.toolName === "get_attachments") {
        renderAttachments(d);
      } else if (ctx.toolName === "get_odometer_history") {
        renderOdometerHistory(d);
      } else if (ctx.toolName === "get_maintenance" || plan) {
        el("h1", t("Предстоящих ТО пока нет", "No upcoming maintenance"));
        el("p", t("Добавьте работу в разделе «Сервис» в гараже.", "Add a task in the Service section of your garage."));
      } else {
        el("h1", t("Нет совпадений", "No matches"));
        el("p", t("Попробуйте изменить запрос или период.", "Try a different search or date range."));
      }
      return;
    }
    if (plan) {
      el("h1", t("Предстоящие ТО", "Upcoming maintenance"));
      for (const x of d.items)
        row(
          x.title,
          join(
            statusLabel()[x.status ?? ""],
            date(x.dueDate),
            km(x.dueOdometerKm),
          ),
          join(
            x.kmRemaining != null && t("Остаток ", "Remaining ") + km(x.kmRemaining),
            x.estimatedDueDate && t("Прогноз ", "Estimated date ") + date(x.estimatedDueDate),
            money(x.expectedAmountKopecks, d.currency),
            x.notes,
          ),
        );
      if (d.hasMore) el("p", t("Показана часть результатов. Уточните запрос.", "Only some results are shown. Narrow your search."));
      return;
    }
    if (reference) {
      el("h1", t("Справочник BMW", "BMW guide"));
      el(
        "p",
        t("Примеры комплектаций. Уточните вариант по документам автомобиля.", "These are example trim levels. Check your vehicle documents for the exact version."),
      );
      for (const x of d.items)
        row(
          x.chassis + " · " + x.model,
          join(x.engine, x.market),
          join(x.drive, x.gearbox),
        );
      if (d.hasMore) el("p", t("Показана часть результатов. Уточните запрос.", "Only some results are shown. Narrow your search."));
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
      el("h1", t("Неисправности", "Vehicle issues"));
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
      if (d.hasMore) el("p", t("Показана часть результатов. Уточните запрос.", "Only some results are shown. Narrow your search."));
      return;
    }
    el("h1", t("История обслуживания", "Service history"));
    if (!d.items.length) el("p", t("Попробуйте изменить запрос или период.", "Try a different search or date range."));
    for (const x of d.items)
      row(
        x.title,
        join(date(x.doneDate), km(x.odometerKm), money(x.amountKopecks)),
        x.comment,
      );
    if (d.hasMore) el("p", t("Показана часть результатов. Уточните запрос.", "Only some results are shown. Narrow your search."));
  }

  function renderServiceHistory(
    d: Page<ServiceRecord> & { items: ServiceRecord[] },
  ) {
    el("h1", t("История обслуживания", "Service history"));
    for (const x of d.items) {
      const item = row(
        x.title,
        join(date(x.doneDate), km(x.odometerKm), money(x.amountKopecks)),
        x.comment || t("Дополнительных сведений нет", "No additional details"),
      );
      if (ctx.carId && Number.isInteger(Number(x.id)) && Number(x.id) > 0) {
        const actions = el("div", "", item.bodyHost, "actions");
        const panel = el("div", "", item.bodyHost);
        button(
          t("Исправить", "Edit"),
          actions,
          (trigger) => {
            item.box.open = true;
            const heading = panel.querySelector("form h3");
            if (heading instanceof HTMLElement) heading.focus();
            else renderServiceEditForm(panel, x, ctx.carId, trigger);
          },
          "ghost",
        );
        button(
          t("Вложения", "Attachments"),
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
          t("История", "History"),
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
    if (d.hasMore) el("p", t("Показана часть результатов. Уточните запрос.", "Only some results are shown. Narrow your search."));
  }

  function renderExpenses(d: Page<ExpenseRecord> & { items: ExpenseRecord[] }) {
    el("h1", t("Расходы", "Expenses"));
    el(
      "p",
      t("Записей: ", "Entries: ") + fmt(d.items.length) + (d.hasMore ? t(" · показана часть", " · partial list") : ""),
    );
    if (!ctx.carId)
      el(
        "p",
        t("Изменение записей недоступно: в аргументах инструмента не передан carId.", "Select a car before editing entries."),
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
            fmt(x.litersMl / 1000) + t(" л", " L"),
          x.tankStatus === "unknown"
            ? t("неизвестно, полный ли бак", "tank status unknown")
            : x.isFullTank === false && t("частичная заправка", "partial refill"),
          x.attachmentCount ? t("вложений: ", "attachments: ") + fmt(x.attachmentCount) : "",
        ),
        join(x.refundReason, x.comment) || t("Без комментария", "No comment"),
      );
      for (const part of x.lineItems || []) {
        el(
          "p",
          join(
            part.name,
            (Number.isFinite(Number(part.quantity)) ? fmt(part.quantity) : part.quantity) + (part.unit ? " " + part.unit : ""),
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
          t("Исправить", "Edit"),
          actions,
          (trigger) => {
            item.box.open = true;
            const heading = panel.querySelector("form h3");
            if (heading instanceof HTMLElement) heading.focus();
            else renderExpenseEditForm(panel, x, ctx.carId, trigger);
          },
          "ghost",
        );
        button(
          t("Вложения", "Attachments"),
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
          t("История", "History"),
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
    if (d.hasMore) el("p", t("Показана часть результатов. Уточните запрос.", "Only some results are shown. Narrow your search."));
  }

  function renderExpenseEditForm(
    panel: HTMLElement,
    expense: ExpenseRecord,
    carId: number | null,
    opener: HTMLButtonElement,
  ) {
    clear(panel);
    const expenseId = Number(expense.id);
    if (!Number.isInteger(expenseId) || expenseId <= 0) {
      el("p", t("Не удалось определить ID расхода.", "Could not identify the expense."), panel, "error");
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
    form.setAttribute("aria-label", t("Исправление расхода", "Edit expense"));
    el("h3", t("Исправить расход", "Edit expense"), form);
    const grid = el("div", "", form, "grid");
    const monthOnly = expense.datePrecision === "month";
    const dateInput = textInput(orig.date, {
      type: monthOnly ? "text" : "date",
    });
    field(grid, monthOnly ? t("Месяц или точная дата", "Month or exact date") : t("Дата", "Date"), dateInput);
    const catInput = selectInput(categoryOptions(), orig.category);
    field(grid, t("Категория", "Category"), catInput);
    const amountInput = textInput(orig.amountRubles, { inputmode: "decimal" });
    field(grid, t("Сумма, ₽", "Amount, ₽"), amountInput, t("Например, 1250.50", "For example, 1250.50"));
    const commentInput = textArea(orig.comment);
    field(
      grid,
      t("Комментарий", "Comment"),
      commentInput,
      t("Пустой комментарий очистит поле.", "Leave this blank to remove the comment."),
      true,
    );
    const odoInput = textInput(orig.odometerKm, {
      type: "number",
      inputmode: "numeric",
      min: 1,
      max: 9999999,
      step: 1,
    });
    field(grid, t("Пробег, км", "Odometer, km"), odoInput, t("Оставьте пустым, чтобы не менять.", "Leave blank to keep the current value."));
    const litersInput = textInput(orig.litersMl, {
      type: "number",
      inputmode: "numeric",
      min: 1,
      step: 1,
    });
    field(grid, t("Топливо, мл", "Fuel, mL"), litersInput, t("Только для категории «Топливо».", "Only for the Fuel category."));
    const tankInput = selectInput(
      [["", t("Не менять", "Keep current value")], ...Object.entries(tankLabels())],
      orig.tankStatus,
    );
    field(grid, t("Заправка", "Refill"), tankInput);
    setupReview(form, panel, t("Проверить изменения", "Review changes"), (review, feedback) => {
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
            t("Укажите месяц ГГГГ-ММ или дату ГГГГ-ММ-ДД.", "Enter a month as YYYY-MM or a date as YYYY-MM-DD."),
            feedback,
            "error",
          );
          return;
        }
        changes.date = next.date;
        if (monthOnly || month) changes.datePrecision = month ? "month" : "day";
        summary.push({
          label: t("Дата", "Date"),
          value: date(orig.date) + " → " + date(next.date),
        });
      }
      if (next.category !== orig.category) {
        changes.category = next.category;
        summary.push({
          label: t("Категория", "Category"),
          value:
            categoryLabel(orig.category) + " → " + categoryLabel(next.category),
        });
      }
      const nextKopecks = rublesToKopecks(next.amountRubles);
      if (nextKopecks == null) {
        el(
          "p",
          t("Укажите сумму положительным числом с точностью до копеек.", "Enter a positive amount with up to two decimal places."),
          feedback,
          "error",
        );
        return;
      }
      if (origKopecks && nextKopecks !== BigInt(origKopecks)) {
        changes.amountRubles = kopecksToRubles(nextKopecks.toString());
        summary.push({
          label: t("Сумма", "Amount"),
          value: money(origKopecks) + " → " + money(nextKopecks.toString()),
        });
      } else if (!origKopecks && nextKopecks > 0n) {
        changes.amountRubles = kopecksToRubles(nextKopecks.toString());
        summary.push({ label: t("Сумма", "Amount"), value: money(nextKopecks.toString()) });
      }
      if (next.comment !== orig.comment) {
        changes.comment = next.comment;
        summary.push({
          label: t("Комментарий", "Comment"),
          value: (orig.comment || "—") + " → " + (next.comment || "—"),
        });
      }
      if (next.odometerKm !== "" && next.odometerKm !== orig.odometerKm) {
        const value = positiveInt(next.odometerKm, 1, 9999999);
        if (value == null) {
          el(
            "p",
            t("Пробег должен быть целым числом от 1 до 9 999 999.", "Enter a whole number from 1 to 9,999,999."),
            feedback,
            "error",
          );
          return;
        }
        changes.odometerKm = value;
        summary.push({
          label: t("Пробег", "Odometer"),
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
            t("Объём топлива укажите в миллилитрах целым числом.", "Enter the fuel volume in whole milliliters."),
            feedback,
            "error",
          );
          return;
        }
        changes.litersMl = value;
        summary.push({
          label: t("Топливо, мл", "Fuel, mL"),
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
          label: t("Заправка", "Refill"),
          value:
            (tankLabels()[orig.tankStatus] || "—") +
            " → " +
            tankLabels()[next.tankStatus],
        });
      }
      if (!Object.keys(changes).length) {
        el("p", t("Изменений нет. Поправьте нужные поля.", "No changes yet. Edit a field to continue."), feedback, "muted");
        return;
      }
      const args = { carId, expenseId, ...changes };
      confirmWrite(ctx.write, review, {
        tool: "update_expense",
        title: t("Подтвердить изменение расхода", "Confirm expense changes"),
        intro:
          t("Будут изменены только отмеченные поля расхода #", "Only the listed fields will change for expense #") + expenseId + ".",
        summary,
        args,
        keyPart: args,
        confirmLabel: t("Сохранить изменения", "Save changes"),
        successTitle: t("Расход обновлён", "Expense updated"),
        successText: () => t("Изменения расхода сохранены.", "Your changes to the expense have been saved."),
      });
    }, opener);
  }

  function renderServiceEditForm(
    panel: HTMLElement,
    log: ServiceRecord,
    carId: number | null,
    opener: HTMLButtonElement,
  ) {
    clear(panel);
    const serviceLogId = Number(log.id);
    if (!Number.isInteger(serviceLogId) || serviceLogId <= 0) {
      el("p", t("Не удалось определить ID записи обслуживания.", "Could not identify the service entry."), panel, "error");
      return;
    }
    const kindOptions: [string, string][] = [
      ["service", t("ТО", "Maintenance")],
      ["repair", t("Ремонт", "Repair")],
      ["document", t("Документ", "Document")],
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
    form.setAttribute("aria-label", t("Исправление записи обслуживания", "Edit service entry"));
    el("h3", t("Исправить запись обслуживания", "Edit service entry"), form);
    if (log.amountKopecks != null)
      el(
        "p",
        t("Стоимость: ", "Cost: ") +
          money(log.amountKopecks) +
          t(". Связанные платежи меняются в приложении.", ". Edit linked payments in the app."),
        form,
        "muted",
      );
    const grid = el("div", "", form, "grid");
    const kindInput = selectInput(kindOptions, orig.kind);
    field(grid, t("Тип работы", "Type of work"), kindInput);
    const titleInput = textInput(orig.title);
    field(grid, t("Название", "Title"), titleInput, "", true);
    const dateInput = textInput(orig.doneDate, { type: "date" });
    field(grid, t("Дата выполнения", "Completion date"), dateInput);
    const odoInput = textInput(orig.odometerKm, {
      type: "number",
      inputmode: "numeric",
      min: 1,
      max: 9999999,
      step: 1,
    });
    field(grid, t("Пробег, км", "Odometer, km"), odoInput, t("Оставьте пустым, чтобы не менять.", "Leave blank to keep the current value."));
    const commentInput = textArea(orig.comment);
    field(
      grid,
      t("Комментарий", "Comment"),
      commentInput,
      t("Пустой комментарий очистит поле.", "Leave this blank to remove the comment."),
      true,
    );
    setupReview(form, panel, t("Проверить изменения", "Review changes"), (review, feedback) => {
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
          label: t("Тип", "Type"),
          value: label(orig.kind) + " → " + label(next.kind),
        });
      }
      if (next.title !== orig.title) {
        if (!next.title) {
          el("p", t("Название не может быть пустым.", "Enter a title."), feedback, "error");
          return;
        }
        changes.title = next.title;
        summary.push({
          label: t("Название", "Title"),
          value: orig.title + " → " + next.title,
        });
      }
      if (next.doneDate !== orig.doneDate) {
        if (!dateValid(next.doneDate)) {
          el("p", t("Укажите дату в формате ГГГГ-ММ-ДД.", "Enter a date as YYYY-MM-DD."), feedback, "error");
          return;
        }
        changes.doneDate = next.doneDate;
        summary.push({
          label: t("Дата", "Date"),
          value: date(orig.doneDate) + " → " + date(next.doneDate),
        });
      }
      if (next.odometerKm !== "" && next.odometerKm !== orig.odometerKm) {
        const value = positiveInt(next.odometerKm, 1, 9999999);
        if (value == null) {
          el(
            "p",
            t("Пробег должен быть целым числом от 1 до 9 999 999.", "Enter a whole number from 1 to 9,999,999."),
            feedback,
            "error",
          );
          return;
        }
        changes.odometerKm = value;
        summary.push({
          label: t("Пробег", "Odometer"),
          value:
            (orig.odometerKm ? km(orig.odometerKm) : "—") + " → " + km(value),
        });
      }
      if (next.comment !== orig.comment) {
        changes.comment = next.comment;
        summary.push({
          label: t("Комментарий", "Comment"),
          value: (orig.comment || "—") + " → " + (next.comment || "—"),
        });
      }
      if (!Object.keys(changes).length) {
        el("p", t("Изменений нет. Поправьте нужные поля.", "No changes yet. Edit a field to continue."), feedback, "muted");
        return;
      }
      const args = { carId, serviceLogId, ...changes };
      confirmWrite(ctx.write, review, {
        tool: "update_service_log",
        title: t("Подтвердить изменение записи", "Confirm entry changes"),
        intro:
          t("Будут изменены только отмеченные поля записи #", "Only the listed fields will change for entry #") + serviceLogId + ".",
        summary,
        args,
        keyPart: args,
        confirmLabel: t("Сохранить изменения", "Save changes"),
        successTitle: t("Запись обновлена", "Entry updated"),
        successText: () => t("Изменения записи обслуживания сохранены.", "Your changes to the service entry have been saved."),
      });
    }, opener);
  }

  return { renderServiceVisit, renderItems };
}
