import {
  expenseDate,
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
      el("h1", "Импорт расходов");
      el(
        "p",
        join(
          "Предпросмотр" + (importId ? " #" + importId : ""),
          "строк: " + summaryValue(d, "total"),
          d.expiresAt && "действует до " + date(d.expiresAt),
        ),
      );
      renderImportTotals(d, root, "preview");
      if (!importId)
        el("p", "Не удалось определить importId предпросмотра.", root, "error");
      if (!carId)
        el(
          "p",
          "Подтверждение недоступно: в аргументах инструмента не передан carId.",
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
          checkbox.setAttribute("aria-label", "Пропустить строку " + rowNumber);
          checkLabel.append(checkbox);
          el("span", "Пропустить", checkLabel);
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
            "Строка " + rowNumber + " не будет импортирована",
          );
          skipLabel.append(disabled);
          el("span", "Ошибка", skipLabel);
        }
        el("span", "Строка " + rowNumber, head, "muted");
        badge(rowStatusLabels[raw] || raw || "Строка", head, kind);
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
            (Number(rowData.litersMl) / 1000).toLocaleString("ru-RU") + " л",
        );
        if (rowData?.comment) el("div", rowData.comment, li, "muted");
        if (kind === "possible" || kind === "duplicate") {
          const parts = [];
          if (rowData?.matchReason)
            parts.push(
              matchReasonLabels[rowData.matchReason] ||
                String(rowData.matchReason),
            );
          if (rowData?.matchRow) parts.push("строка " + rowData.matchRow);
          if (rowData?.matchExpenseId)
            parts.push("расход #" + rowData.matchExpenseId);
          if (parts.length)
            el("div", "Совпадение: " + parts.join(", "), li, "row-meta");
          if (kind === "duplicate" && rowData?.matchRow)
            el("p", "Можно выбрать эту строку вместо совпавшей.", li, "muted");
        }
        if (rowData?.externalTransactionId)
          el(
            "div",
            "ID операции: " + rowData.externalTransactionId,
            li,
            "row-meta",
          );
        if (rowData?.error) {
          const message = rowData.error.message || "Ошибка строки";
          const fieldName = rowData.error.field
            ? rowData.error.field + ": "
            : "";
          el("div", fieldName + message, li, "error");
        }
        rowRefs.push({ rowNumber, kind, checkbox });
      }
      if (!rows.length) el("p", "В предпросмотре нет строк.", root, "muted");
      const review = el("div", "", root);
      const actions = el("div", "", root, "actions");
      const commitButton = button(
        "Подтвердить импорт…",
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
              "Выберите хотя бы одну строку для импорта.",
              feedback,
              "error",
            );
            return;
          }
          const args = { carId, importId, skipRows };
          const summary = [
            { label: "Машина", value: "#" + carId },
            { label: "Импорт", value: "#" + importId },
            { label: "К записи", value: String(selected) },
            {
              label: "Пропустить",
              value:
                String(skipRows.length) +
                (skipRows.length
                  ? " (строки " + skipRows.join(", ") + ")"
                  : ""),
            },
          ];
          commitButton.disabled = true;
          confirmWrite(ctx.write, review, {
            tool: "commit_import_expenses",
            title: "Импортировать расходы?",
            intro:
              "Перед записью проверим совпадения ещё раз. Если расход уже есть в журнале, пропустим его.",
            summary,
            args,
            keyPart: args,
            confirmLabel: "Да, импортировать " + selected,
            successTitle: "Импорт выполнен",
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
      button(
        "Отмена",
        actions,
        () => {
          clear(review);
          commitButton.disabled = !importId || !carId;
        },
        "ghost",
      );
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
        ? "Импорт отменён"
        : status === "committed"
          ? "Импорт выполнен"
          : "Статус импорта",
    );
    el(
      "p",
      join(
        importId ? "Импорт #" + importId : "",
        importStatusLabels[status] || status,
        d.expiresAt && status === "preview" ? "до " + date(d.expiresAt) : "",
      ),
    );
    renderImportTotals(d, root, status);
    if (rows.length) {
      el("h2", "Строки импорта", root);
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
        el("span", "Строка " + (rowData?.row ?? "?"), head, "muted");
        badge(
          rowStatusLabels[raw] || raw || "Строка",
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
          el("div", "Расход #" + rowData.expenseId, li, "row-meta");
        if (rowData?.error) {
          const fieldName = rowData.error.field
            ? rowData.error.field + ": "
            : "";
          el(
            "div",
            fieldName + (rowData.error.message || "Ошибка строки"),
            li,
            "error",
          );
        }
      }
    } else if (status === "expired") {
      el(
        "p",
        "Предпросмотр истёк. Запустите preview_import_expenses заново.",
        root,
        "muted",
      );
    }
    if (!importId) {
      el("p", "Не удалось определить importId.", root, "error");
      return;
    }
    const actionHost = el("div", "", root);
    const feedback = el("div", "", root);
    feedback.setAttribute("role", "status");
    if (carId && status === "committed") {
      const actions = el("div", "", actionHost, "actions");
      button(
        "Откатить импорт…",
        actions,
        () => {
          clear(feedback);
          const args = { carId, importId };
          confirmWrite(ctx.write, actionHost, {
            tool: "rollback_import",
            title: "Откатить импорт #" + importId + "?",
            intro:
              "Будут удалены только неизменённые и несвязанные расходы, созданные этим импортом. Импорт с правками или вложениями откатить нельзя.",
            summary: [
              { label: "Машина", value: "#" + carId },
              { label: "Импорт", value: "#" + importId },
            ],
            args,
            keyPart: args,
            confirmLabel: "Да, откатить",
            danger: true,
            successTitle: "Импорт отменён",
            successText: (data) => importResultText(data),
            onDone: (data, card) => renderImportResultExtras(card, data, carId),
          });
        },
        "danger",
      );
      button(
        "Проверить статус",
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
        "Действия с импортом недоступны: в аргументах инструмента не передан carId.",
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
        { label: "Всего строк", value: String(summaryValue(d, "total")) },
        {
          label: "Готово к записи",
          value:
            summaryValue(d, "ready") +
            (d.readyKopecks != null ? " · " + money(d.readyKopecks) : ""),
        },
        {
          label: "Возможные дубли",
          value:
            summaryValue(d, "possible") +
            (d.possibleKopecks != null ? " · " + money(d.possibleKopecks) : ""),
        },
        { label: "Дубли", value: String(summaryValue(d, "duplicates")) },
        { label: "Ошибки", value: String(summaryValue(d, "invalid")) },
        { label: "Сумма строк", value: money(d.totalKopecks) || "—" },
      ]);
    } else {
      summaryRows(box, [
        {
          label: "Создано",
          value:
            summaryValue(d, "created") +
            (d.createdKopecks != null ? " · " + money(d.createdKopecks) : ""),
        },
        { label: "Пропущено", value: String(summaryValue(d, "skipped")) },
        { label: "Дубли", value: String(summaryValue(d, "duplicate")) },
        { label: "Ошибки", value: String(summaryValue(d, "error")) },
        { label: "Откачено", value: String(summaryValue(d, "rolledBack")) },
        { label: "Всего строк", value: String(summaryValue(d, "total")) },
      ]);
    }
  }

  function importResultText(data: ToolPayload) {
    return join(
      "Создано: " + summaryValue(data, "created"),
      "пропущено: " + summaryValue(data, "skipped"),
      "дублей: " + summaryValue(data, "duplicate"),
      "ошибок: " + summaryValue(data, "error"),
      summaryValue(data, "rolledBack")
        ? "отменено: " + summaryValue(data, "rolledBack")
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
        "Статус импорта",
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
        "Откатить импорт…",
        actions,
        () => {
          const args = { carId, importId };
          confirmWrite(ctx.write, card, {
            tool: "rollback_import",
            title: "Откатить импорт #" + importId + "?",
            intro:
              "Будут удалены только неизменённые и несвязанные расходы, созданные этим импортом.",
            summary: [
              { label: "Машина", value: "#" + carId },
              { label: "Импорт", value: "#" + importId },
            ],
            args,
            keyPart: args,
            confirmLabel: "Да, откатить",
            danger: true,
            successTitle: "Импорт отменён",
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
