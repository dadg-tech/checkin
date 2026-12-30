import { t } from "../../domain/locale";
import {
  fmt,
  km,
  date,
  join,
  money,
  bytes,
  formatChangeValue,
} from "../../domain/format";
import { labelFor } from "../../domain/labels";
import type {
  AttachmentsPayload,
  CarRecord,
  PassportPayload,
  RecordHistory,
} from "../../domain/types";
import type { ViewContext } from "../../domain/ports";
import {
  viewElements,
  badge,
  kvList,
  attachmentPreviewUrl,
} from "../../infrastructure/dom";

export function createCarAndPassportViews(
  ctx: ViewContext<HTMLElement>,
  mountOdometerAction: (parent: HTMLElement) => void,
  renderGenericExtras: (data: object, skipKeys: readonly string[]) => void,
) {
  const { root } = ctx;
  const { el, row } = viewElements(root);

  function renderCar(d: CarRecord) {
    el("h1", d.name);
    el("p", d.spec);
    el("strong", d.odometerUpdatedAt ? km(d.odometerKm) : t("Пробег не указан", "Odometer reading missing"));
    row(
      t("Состояние записи", "Vehicle status"),
      d.archivedAt ? t("В архиве", "Archived") : t("В гараже", "In the garage"),
      d.odometerUpdatedAt
        ? t("Пробег обновлён ", "Odometer updated on ") + date(d.odometerUpdatedAt)
        : t("Добавьте показания в Check-in.", "Add a reading in Check-in."),
    );
    if (ctx.carId) mountOdometerAction(root);
  }

  function renderAttachments(d: AttachmentsPayload) {
    const items = Array.isArray(d.items)
      ? d.items
      : Array.isArray(d.attachments)
        ? d.attachments
        : [];
    el("h1", t("Вложения и чеки", "Attachments and receipts"));
    if (!items.length) {
      el("p", t("Вложений нет.", "No attachments."));
      return;
    }
    el("p", t("Файлов: ", "Files: ") + fmt(items.length) + (d.hasMore ? t(" · показана часть", " · partial list") : ""));
    for (const x of items) {
      const kind = String(x.contentType || "").includes("pdf")
        ? "PDF"
        : String(x.contentType || "").startsWith("image/")
          ? String(x.contentType).slice(6).toUpperCase()
          : t("Файл", "File");
      const box = el("div", "", root, "card");
      const head = el("div", "", box, "row-head");
      const name = el("strong", x.originalName || t("Без имени", "Untitled"), head);
      name.style.color = "var(--ink)";
      badge(kind, head, "ready");
      if (x.deletedAt) badge(t("Удалён", "Deleted"), head, "duplicate");
      const previewUrl = attachmentPreviewUrl(x.previewUrl);
      if (!x.deletedAt && previewUrl) {
        const image = el("img", "", box);
        image.alt = t("Предпросмотр ", "Preview of ") + (x.originalName || t("чека", "receipt"));
        image.loading = "lazy";
        image.referrerPolicy = "no-referrer";
        image.style.maxWidth = "100%";
        image.style.maxHeight = "50vh";
        image.addEventListener("error", () =>
          image.replaceWith(
            t("Предпросмотр недоступен. Обновите список вложений.", "Preview unavailable. Refresh the attachment list."),
          ),
        );
        image.src = previewUrl;
      }
      const meta = kvList(box);
      meta(t("Размер", "Size"), bytes(x.sizeBytes));
      meta(t("Добавлен", "Added"), date(x.createdAt));
      if (x.expenseId != null) meta(t("Расход", "Expense"), "#" + x.expenseId);
      if (x.serviceLogId != null) meta(t("Работа", "Service entry"), "#" + x.serviceLogId);
      if (x.targetType && x.targetId != null)
        meta(t("Связь", "Linked to"), x.targetType + " #" + x.targetId);
    }
    if (d.hasMore) el("p", t("Показана часть списка. Уточните запрос.", "Only part of the list is shown. Narrow your search."));
  }

  function renderPassport(d: PassportPayload) {
    el("h1", t("Паспорт автомобиля", "Vehicle passport"));
    const vin = typeof d.vin === "string" ? d.vin : "";
    if (vin) {
      const box = el("div", "", root, "card");
      el("p", "VIN", box, "muted");
      const value = el("strong", vin, box, "mono");
      value.style.fontSize = "18px";
      value.style.color = "var(--ink)";
      value.style.overflowWrap = "anywhere";
    } else {
      el("p", t("VIN не указан.", "No VIN recorded."), root);
    }
    const details = (
      [
        ["plate", d.plate],
        ["engine", d.engine],
        ["engineNumber", d.engineNumber],
        ["trim", d.trim],
        ["color", d.color],
        ["productionDate", d.productionDate ? date(d.productionDate) : ""],
        ["country", d.country],
      ] satisfies [string, unknown][]
    ).filter(([, value]) => value != null && String(value).trim() !== "");
    if (details.length) {
      el("h2", t("Характеристики", "Specifications"), root);
      const add = kvList(root);
      for (const [key, value] of details) add(labelFor(key), value);
    }
    const ownership =
      d.ownership && typeof d.ownership === "object" ? d.ownership : null;
    const ownershipRows = ownership
      ? (
          [
            [
              "purchaseDate",
              ownership.purchaseDate ? date(ownership.purchaseDate) : "",
            ],
            ["purchasePriceKopecks", money(ownership.purchasePriceKopecks)],
            [
              "initialOdometerKm",
              ownership.initialOdometerKm != null
                ? km(ownership.initialOdometerKm)
                : "",
            ],
            [
              "receivedDate",
              ownership.receivedDate ? date(ownership.receivedDate) : "",
            ],
          ] satisfies [string, unknown][]
        ).filter(([, value]) => value !== "" && value != null)
      : [];
    if (ownershipRows.length) {
      el("h2", t("Владение и покупка", "Ownership and purchase"), root);
      const add = kvList(root);
      for (const [key, value] of ownershipRows) add(labelFor(key), value);
    }
    const policies = Array.isArray(d.insurancePolicies)
      ? d.insurancePolicies
      : [];
    if (policies.length) {
      el("h2", t("Страховые полисы", "Insurance policies"), root);
      for (const policy of policies) {
        const box = el("div", "", root, "card");
        const head = el("div", "", box, "row-head");
        const label =
          policy.kind === "osago"
            ? t("ОСАГО", "OSAGO")
            : policy.kind === "kasko"
              ? t("КАСКО", "KASKO")
              : t("Полис", "Policy");
        const title = el("strong", join(label, policy.company), head);
        title.style.color = "var(--ink)";
        const add = kvList(box);
        add(t("Номер полиса", "Policy number"), policy.policyNumber);
        add(t("Действие", "Validity period"), join(date(policy.startDate), date(policy.endDate)));
        add(t("Стоимость", "Premium"), money(policy.premiumKopecks));
        add(t("Примечание", "Notes"), policy.notes);
      }
    }
    const extra = Array.isArray(d.items) ? d.items : [];
    if (extra.length) {
      el("h2", t("Дополнительные сведения", "Additional details"), root);
      const add = kvList(root);
      for (const item of extra) {
        if (item && (item.key != null || item.value != null))
          add(item.key ?? "", item.value ?? "");
      }
    }
    if (
      !vin &&
      !details.length &&
      !ownershipRows.length &&
      !policies.length &&
      !extra.length
    )
      el("p", t("Паспорт не заполнен.", "The vehicle passport is empty."), root, "muted");
    renderGenericExtras(d, [
      "vin",
      "items",
      "plate",
      "engine",
      "engineNumber",
      "trim",
      "color",
      "productionDate",
      "country",
      "ownership",
      "insurancePolicies",
    ]);
  }

  function renderRecordHistory(d: RecordHistory) {
    const typeLabels: Readonly<Record<string, string>> = {
      expense: t("Расход", "Expense"),
      service_log: t("Запись обслуживания", "Service entry"),
      odometer_reading: t("Показание пробега", "Odometer reading"),
    };
    el("h1", t("История изменений", "Change history"));
    el(
      "p",
      join(
        typeLabels[d.recordType ?? ""] || d.recordType,
        "#" + (d.recordId ?? ""),
        d.deleted && t("удалена", "deleted"),
      ),
    );
    if (d.deletedAt) el("p", t("Удалена ", "Deleted on ") + date(d.deletedAt), root, "muted");
    const items = Array.isArray(d.items) ? d.items : [];
    if (!items.length) {
      el("p", t("Изменений нет.", "No changes."), root, "muted");
      return;
    }
    for (const entry of items) {
      const box = el("div", "", root, "card");
      const head = el("div", "", box, "row-head");
      badge(entry.action || t("изменение", "change"), head, "ready");
      el("span", date(entry.at), head, "muted");
      if (entry.actor?.displayName)
        el("p", t("Автор: ", "By ") + entry.actor.displayName, box, "muted");
      const changes = Array.isArray(entry.changes) ? entry.changes : [];
      if (!changes.length) el("p", t("Поля не изменены.", "No fields changed."), box, "muted");
      for (const change of changes) {
        const add = kvList(box);
        const format = (value: unknown) => {
          if (
            /Kopecks$/i.test(String(change.field || "")) &&
            value != null &&
            /^-?\d+$/.test(String(value))
          )
            return money(value) || formatChangeValue(value);
          return formatChangeValue(value);
        };
        add(
          labelFor(change.field),
          format(change.old) + " → " + format(change.new),
        );
      }
    }
  }

  return { renderCar, renderAttachments, renderPassport, renderRecordHistory };
}
