import {
  expenseDate,
  fmt,
  refundLabel,
  km,
  date,
  join,
  money,
  rawStatus,
  summaryValue,
} from "../../domain/format";
import {
  importStatusLabels,
  rowStatusLabels,
  matchReasonLabels,
  categoryLabel,
} from "../../domain/labels";
import { t } from "../../domain/locale";
import type { ImportPayload, ToolPayload } from "../../domain/types";
import type { ViewContext } from "../../domain/ports";
import {
  viewElements,
  actionTrigger,
  button,
  clear,
  badge,
  summaryRows,
} from "../../infrastructure/dom";
import { confirmWrite } from "../write-review";

export function createImportViews(ctx: ViewContext<HTMLElement>) {
  const { root } = ctx;
  const { el } = viewElements(root);

  function importIdOf(d: Pick<ImportPayload, "importId"> | null | undefined) {
    const id = Number(d?.importId);
    return Number.isInteger(id) && id > 0 ? id : null;
  }

  function renderImport(d: ImportPayload) {
    const status = String(d.status || "preview");
    const importId = importIdOf(d);
    const rows = Array.isArray(d.rows) ? d.rows : [];
    const carId = ctx.carId;
    const isPreview = status === "preview";
    if (isPreview) {
      el("h1", t("Импорт расходов", "Import expenses"));
      el(
        "p",
        join(
          t("Предпросмотр", "Preview") + (importId ? " #" + importId : ""),
          t("строк: ", "rows: ") + fmt(summaryValue(d, "total")),
          d.expiresAt && t("действует до ", "valid until ") + date(d.expiresAt),
        ),
      );
      renderImportTotals(d, root, "preview");
      if (!importId)
        el(
          "p",
          t("Не удалось определить importId предпросмотра.", "The preview is missing its import ID."),
          root,
          "error",
        );
      if (!carId)
        el(
          "p",
          t(
            "Для подтверждения импорта в запросе нужен идентификатор машины (carId).",
            "To confirm the import, include the vehicle ID (carId) in the request.",
          ),
          root,
          "muted",
        );
      const skip = new Set<number>();
      const rowRefs: {
        rowNumber: number;
        kind: string;
        checkbox: HTMLInputElement | null;
      }[] = [];
      const list = el("ul", "", root, "rows");
      for (let i = 0; i < rows.length; i++) {
        const rowData = rows[i];
        const rowNumber =
          Number.isInteger(Number(rowData?.row)) && Number(rowData?.row) > 0
            ? Number(rowData?.row)
            : i + 1;
        const raw = rawStatus(rowData);
        const kind =
          raw === "ready"
            ? "ready"
            : raw === "possible"
              ? "possible"
              : raw === "duplicate"
                ? "duplicate"
                : "invalid";
        if (kind === "possible" || kind === "duplicate") skip.add(rowNumber);
        const li = el("li", "", list, "row-item");
        const head = el("div", "", li, "row-head");
        let checkbox: HTMLInputElement | null = null;
        if (kind !== "invalid") {
          const checkLabel = el("label", "", head, "row-check");
          checkbox = document.createElement("input");
          checkbox.type = "checkbox";
          checkbox.checked = skip.has(rowNumber);
          checkbox.setAttribute(
            "aria-label",
            t("Пропустить строку ", "Skip row ") + fmt(rowNumber),
          );
          checkLabel.append(checkbox);
          el("span", t("Пропустить", "Skip"), checkLabel);
          checkbox.addEventListener("change", () => {
            if (checkbox?.checked) skip.add(rowNumber);
            else skip.delete(rowNumber);
            clear(review);
            commitButton.disabled = !importId || !carId;
          });
        } else {
          const skipLabel = el("label", "", head, "row-check");
          const disabled = document.createElement("input");
          disabled.type = "checkbox";
          disabled.checked = true;
          disabled.disabled = true;
          disabled.setAttribute(
            "aria-label",
            t(
              "Строка " + fmt(rowNumber) + " не будет импортирована",
              "Row " + fmt(rowNumber) + " will not be imported",
            ),
          );
          skipLabel.append(disabled);
          el("span", t("Ошибка", "Error"), skipLabel);
        }
        el("span", t("Строка ", "Row ") + fmt(rowNumber), head, "muted");
        badge(rowStatusLabels()[raw] || raw || t("Строка", "Row"), head, kind);
        const summary = el("div", "", li, "row-meta");
        const amount =
          rowData?.amountKopecks != null ? money(rowData.amountKopecks) : "";
        summary.textContent = join(
          date(expenseDate(rowData)),
          refundLabel(rowData),
          rowData?.category && categoryLabel(rowData.category),
          amount,
          rowData?.odometerKm != null && km(rowData.odometerKm),
          rowData?.litersMl != null &&
            fmt(Number(rowData.litersMl) / 1000) + t(" л", " L"),
        );
        if (rowData?.comment) el("div", rowData.comment, li, "muted");
        if (kind === "possible" || kind === "duplicate") {
          const parts = [];
          if (rowData?.matchReason)
            parts.push(
              matchReasonLabels()[rowData.matchReason] ||
                String(rowData.matchReason),
            );
          if (rowData?.matchRow)
            parts.push(t("строка ", "row ") + fmt(rowData.matchRow));
          if (rowData?.matchExpenseId)
            parts.push(t("расход #", "expense #") + rowData.matchExpenseId);
          if (parts.length)
            el("div", t("Совпадение: ", "Match: ") + parts.join(", "), li, "row-meta");
          if (kind === "duplicate" && rowData?.matchRow)
            el(
              "p",
              t(
                "Можно выбрать эту строку вместо совпавшей.",
                "You can select this row instead of the matching one.",
              ),
              li,
              "muted",
            );
        }
        if (rowData?.externalTransactionId)
          el(
            "div",
            t("ID операции: ", "Transaction ID: ") + rowData.externalTransactionId,
            li,
            "row-meta",
          );
        if (rowData?.error) {
          const message = rowData.error.message || t("Ошибка строки", "Row error");
          const fieldName = rowData.error.field
            ? rowData.error.field + ": "
            : "";
          el("div", fieldName + message, li, "error");
        }
        rowRefs.push({ rowNumber, kind, checkbox });
      }
      if (!rows.length)
        el("p", t("В предпросмотре нет строк.", "No rows in the preview."), root, "muted");
      const review = el("div", "", root);
      const actions = el("div", "", root, "actions");
      const commitButton = button(
        t("Подтвердить импорт…", "Confirm import…"),
        actions,
        () => {
          clear(review);
          clear(feedback);
          if (!importId || !carId) return;
          const skipRows = Array.from(skip).sort((a, b) => a - b);
          const selected = rowRefs.filter(
            (x) => x.kind !== "invalid" && !skip.has(x.rowNumber),
          ).length;
          if (!selected) {
            el(
              "p",
              t("Выберите хотя бы одну строку для импорта.", "Select at least one row to import."),
              feedback,
              "error",
            );
            return;
          }
          const args = { carId, importId, skipRows };
          const summary = [
            { label: t("Машина", "Vehicle"), value: "#" + carId },
            { label: t("Импорт", "Import"), value: "#" + importId },
            { label: t("К записи", "To import"), value: fmt(selected) },
            {
              label: t("Пропустить", "Skip"),
              value:
                fmt(skipRows.length) +
                (skipRows.length
                  ? (skipRows.length === 1 ? t(" (строка ", " (row ") : t(" (строки ", " (rows ")) +
                    skipRows.map(row => fmt(row)).join(", ") + ")"
                  : ""),
            },
          ];
          commitButton.disabled = true;
          confirmWrite(ctx.write, review, {
            tool: "commit_import_expenses",
            title: t("Импортировать расходы?", "Import expenses?"),
            intro: t(
              "Перед записью проверим совпадения ещё раз. Если расход уже есть в журнале, пропустим его.",
              "We’ll check for duplicates again and skip expenses already in the logbook.",
            ),
            summary,
            args,
            keyPart: args,
            confirmLabel: t("Да, импортировать ", "Yes, import ") + fmt(selected),
            successTitle: t("Импорт выполнен", "Import complete"),
            successText: (data) => importResultText(data),
            onCancel: () => {
              commitButton.disabled = !importId || !carId;
            },
            onDone: (data, card) => {
              disableImportControls();
              renderImportResultExtras(card, data, carId);
            },
          });
        },
        "primary",
      );
      commitButton.disabled = !importId || !carId;
      const feedback = el("div", "", root);
      feedback.setAttribute("role", "status");
      function disableImportControls() {
        commitButton.disabled = true;
        for (const ref of rowRefs)
          if (ref.checkbox) ref.checkbox.disabled = true;
      }
      return;
    }
    el(
      "h1",
      status === "rolled_back"
        ? t("Импорт отменён", "Import undone")
        : status === "committed"
          ? t("Импорт выполнен", "Import complete")
          : t("Статус импорта", "Import status"),
    );
    el(
      "p",
      join(
        importId ? t("Импорт #", "Import #") + importId : "",
        importStatusLabels()[status] || status,
        d.expiresAt && status === "preview" ? t("до ", "until ") + date(d.expiresAt) : "",
      ),
    );
    renderImportTotals(d, root, status);
    if (rows.length) {
      el("h2", t("Строки импорта", "Import rows"), root);
      const list = el("ul", "", root, "rows");
      for (const rowData of rows) {
        const raw = rawStatus(rowData);
        const kind = [
          "ready",
          "possible",
          "duplicate",
          "invalid",
          "created",
          "skipped",
          "error",
          "rolled_back",
        ].includes(raw)
          ? raw
          : "";
        const li = el("li", "", list, "row-item");
        const head = el("div", "", li, "row-head");
        el(
          "span",
          t("Строка ", "Row ") + (rowData?.row != null ? fmt(rowData.row) : "?"),
          head,
          "muted",
        );
        badge(
          rowStatusLabels()[raw] || raw || t("Строка", "Row"),
          head,
          kind === "created" ? "created" : kind === "ok" ? "created" : kind,
        );
        const meta = join(
          date(expenseDate(rowData)),
          refundLabel(rowData),
          rowData?.category && categoryLabel(rowData.category),
          rowData?.amountKopecks != null && money(rowData.amountKopecks),
        );
        if (meta) el("div", meta, li, "row-meta");
        if (rowData?.comment) el("div", rowData.comment, li, "muted");
        if (rowData?.expenseId != null)
          el("div", t("Расход #", "Expense #") + rowData.expenseId, li, "row-meta");
        if (rowData?.error) {
          const fieldName = rowData.error.field
            ? rowData.error.field + ": "
            : "";
          el(
            "div",
            fieldName + (rowData.error.message || t("Ошибка строки", "Row error")),
            li,
            "error",
          );
        }
      }
    } else if (status === "expired") {
      el(
        "p",
        t(
          "Предпросмотр истёк. Запустите preview_import_expenses заново.",
          "This preview has expired. Run preview_import_expenses again.",
        ),
        root,
        "muted",
      );
    }
    if (!importId) {
      el("p", t("Не удалось определить importId.", "The import ID is missing."), root, "error");
      return;
    }
    const actionHost = el("div", "", root);
    const feedback = el("div", "", root);
    feedback.setAttribute("role", "status");
    if (carId && status === "committed") {
      const actions = el("div", "", actionHost, "actions");
      button(
        t("Откатить импорт…", "Undo import…"),
        actions,
        () => {
          clear(feedback);
          const args = { carId, importId };
          confirmWrite(ctx.write, actionHost, {
            tool: "rollback_import",
            title: t("Откатить импорт #", "Undo import #") + importId + "?",
            intro: t(
              "Будут удалены только неизменённые и несвязанные расходы, созданные этим импортом. Импорт с правками или вложениями откатить нельзя.",
              "This removes only unedited, unlinked expenses created by this import. You can’t undo an import with edits or attachments.",
            ),
            summary: [
              { label: t("Машина", "Vehicle"), value: "#" + carId },
              { label: t("Импорт", "Import"), value: "#" + importId },
            ],
            args,
            keyPart: args,
            confirmLabel: t("Да, откатить", "Yes, undo"),
            danger: true,
            successTitle: t("Импорт отменён", "Import undone"),
            successText: (data) => importResultText(data),
            onDone: (data, card) => renderImportResultExtras(card, data, carId),
          });
        },
        "danger",
      );
      button(
        t("Проверить статус", "Check status"),
        actions,
        (trigger) => {
          ctx.openTool(
            "get_import_status",
            { carId, importId },
            actionTrigger(trigger),
          );
        },
        "ghost",
      );
    } else if (!carId) {
      el(
        "p",
        t(
          "Для действий с импортом в запросе нужен идентификатор машины (carId).",
          "Import actions require a vehicle ID (carId) in the request.",
        ),
        actionHost,
        "muted",
      );
    }
  }

  function renderImportTotals(
    d: ImportPayload,
    parent: HTMLElement,
    status: string,
  ) {
    const isPreview = status === "preview";
    const box = el("div", "", parent, "card");
    if (isPreview) {
      summaryRows(box, [
        { label: t("Всего строк", "Total rows"), value: fmt(summaryValue(d, "total")) },
        {
          label: t("Готово к записи", "Ready to import"),
          value:
            fmt(summaryValue(d, "ready")) +
            (d.readyKopecks != null ? " · " + money(d.readyKopecks) : ""),
        },
        {
          label: t("Возможные дубли", "Possible duplicates"),
          value:
            fmt(summaryValue(d, "possible")) +
            (d.possibleKopecks != null ? " · " + money(d.possibleKopecks) : ""),
        },
        { label: t("Дубли", "Duplicates"), value: fmt(summaryValue(d, "duplicates")) },
        { label: t("Ошибки", "Errors"), value: fmt(summaryValue(d, "invalid")) },
        { label: t("Сумма строк", "Total amount"), value: money(d.totalKopecks) || "—" },
      ]);
    } else {
      summaryRows(box, [
        {
          label: t("Создано", "Created"),
          value:
            fmt(summaryValue(d, "created")) +
            (d.createdKopecks != null ? " · " + money(d.createdKopecks) : ""),
        },
        { label: t("Пропущено", "Skipped"), value: fmt(summaryValue(d, "skipped")) },
        { label: t("Дубли", "Duplicates"), value: fmt(summaryValue(d, "duplicate")) },
        { label: t("Ошибки", "Errors"), value: fmt(summaryValue(d, "error")) },
        { label: t("Отменено", "Undone"), value: fmt(summaryValue(d, "rolledBack")) },
        { label: t("Всего строк", "Total rows"), value: fmt(summaryValue(d, "total")) },
      ]);
    }
  }

  function importResultText(data: ToolPayload) {
    return join(
      t("Создано: ", "Created: ") + fmt(summaryValue(data, "created")),
      t("пропущено: ", "skipped: ") + fmt(summaryValue(data, "skipped")),
      t("дублей: ", "duplicates: ") + fmt(summaryValue(data, "duplicate")),
      t("ошибок: ", "errors: ") + fmt(summaryValue(data, "error")),
      summaryValue(data, "rolledBack")
        ? t("отменено: ", "undone: ") + fmt(summaryValue(data, "rolledBack"))
        : "",
    );
  }

  function renderImportResultExtras(
    card: HTMLElement,
    data: ToolPayload,
    carId: number | null,
  ) {
    const importId = importIdOf(data);
    if (!importId) return;
    const actions = el("div", "", card, "actions");
    if (carId) {
      const buttonId = importId;
      button(
        t("Статус импорта", "Import status"),
        actions,
        (trigger) => {
          ctx.openTool(
            "get_import_status",
            { carId, importId: buttonId },
            actionTrigger(trigger),
          );
        },
        "ghost",
      );
    }
    if (carId && String(data.status) === "committed") {
      button(
        t("Откатить импорт…", "Undo import…"),
        actions,
        () => {
          const args = { carId, importId };
          confirmWrite(ctx.write, card, {
            tool: "rollback_import",
            title: t("Откатить импорт #", "Undo import #") + importId + "?",
            intro: t(
              "Будут удалены только неизменённые и несвязанные расходы, созданные этим импортом.",
              "This removes only unedited, unlinked expenses created by this import.",
            ),
            summary: [
              { label: t("Машина", "Vehicle"), value: "#" + carId },
              { label: t("Импорт", "Import"), value: "#" + importId },
            ],
            args,
            keyPart: args,
            confirmLabel: t("Да, откатить", "Yes, undo"),
            danger: true,
            successTitle: t("Импорт отменён", "Import undone"),
            successText: (result) => importResultText(result),
            onDone: (result, resultCard) =>
              renderImportResultExtras(resultCard, result, carId),
          });
        },
        "danger",
      );
    }
  }

  return { renderImport };
}
