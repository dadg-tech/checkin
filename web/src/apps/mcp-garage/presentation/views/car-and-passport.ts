import {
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
    el("strong", d.odometerUpdatedAt ? km(d.odometerKm) : "Пробег не указан");
    row(
      "Состояние записи",
      d.archivedAt ? "В архиве" : "В гараже",
      d.odometerUpdatedAt
        ? "Пробег обновлён " + date(d.odometerUpdatedAt)
        : "Добавьте показания в Check-in.",
    );
    if (ctx.carId) mountOdometerAction(root);
  }

  function renderAttachments(d: AttachmentsPayload) {
    const items = Array.isArray(d.items)
      ? d.items
      : Array.isArray(d.attachments)
        ? d.attachments
        : [];
    el("h1", "Вложения и чеки");
    if (!items.length) {
      el("p", "Вложений нет.");
      return;
    }
    el("p", "Файлов: " + items.length + (d.hasMore ? " · показана часть" : ""));
    for (const x of items) {
      const kind = String(x.contentType || "").includes("pdf")
        ? "PDF"
        : String(x.contentType || "").startsWith("image/")
          ? String(x.contentType).slice(6).toUpperCase()
          : "Файл";
      const box = el("div", "", root, "card");
      const head = el("div", "", box, "row-head");
      const name = el("strong", x.originalName || "Без имени", head);
      name.style.color = "var(--ink)";
      badge(kind, head, "ready");
      if (x.deletedAt) badge("Удалён", head, "duplicate");
      const previewUrl = attachmentPreviewUrl(x.previewUrl);
      if (!x.deletedAt && previewUrl) {
        const image = el("img", "", box);
        image.alt = "Предпросмотр " + (x.originalName || "чека");
        image.loading = "lazy";
        image.referrerPolicy = "no-referrer";
        image.style.maxWidth = "100%";
        image.style.maxHeight = "50vh";
        image.addEventListener("error", () =>
          image.replaceWith(
            "Предпросмотр недоступен. Обновите список вложений.",
          ),
        );
        image.src = previewUrl;
      }
      const meta = kvList(box);
      meta("Размер", bytes(x.sizeBytes));
      meta("Добавлен", date(x.createdAt));
      if (x.expenseId != null) meta("Расход", "#" + x.expenseId);
      if (x.serviceLogId != null) meta("Работа", "#" + x.serviceLogId);
      if (x.targetType && x.targetId != null)
        meta("Связь", x.targetType + " #" + x.targetId);
    }
    if (d.hasMore) el("p", "Показана часть списка. Уточните запрос.");
  }

  function renderPassport(d: PassportPayload) {
    el("h1", "Паспорт автомобиля");
    const vin = typeof d.vin === "string" ? d.vin : "";
    if (vin) {
      const box = el("div", "", root, "card");
      el("p", "VIN", box, "muted");
      const value = el("strong", vin, box, "mono");
      value.style.fontSize = "18px";
      value.style.color = "var(--ink)";
      value.style.overflowWrap = "anywhere";
    } else {
      el("p", "VIN не указан.", root);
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
      el("h2", "Характеристики", root);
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
      el("h2", "Владение и покупка", root);
      const add = kvList(root);
      for (const [key, value] of ownershipRows) add(labelFor(key), value);
    }
    const policies = Array.isArray(d.insurancePolicies)
      ? d.insurancePolicies
      : [];
    if (policies.length) {
      el("h2", "Страховые полисы", root);
      for (const policy of policies) {
        const box = el("div", "", root, "card");
        const head = el("div", "", box, "row-head");
        const label =
          policy.kind === "osago"
            ? "ОСАГО"
            : policy.kind === "kasko"
              ? "КАСКО"
              : "Полис";
        const title = el("strong", join(label, policy.company), head);
        title.style.color = "var(--ink)";
        const add = kvList(box);
        add("Номер полиса", policy.policyNumber);
        add("Действие", join(date(policy.startDate), date(policy.endDate)));
        add("Стоимость", money(policy.premiumKopecks));
        add("Примечание", policy.notes);
      }
    }
    const extra = Array.isArray(d.items) ? d.items : [];
    if (extra.length) {
      el("h2", "Дополнительные сведения", root);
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
      el("p", "Паспорт не заполнен.", root, "muted");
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
      expense: "Расход",
      service_log: "Запись обслуживания",
      odometer_reading: "Показание пробега",
    };
    el("h1", "История изменений");
    el(
      "p",
      join(
        typeLabels[d.recordType ?? ""] || d.recordType,
        "#" + (d.recordId ?? ""),
        d.deleted && "удалена",
      ),
    );
    if (d.deletedAt) el("p", "Удалена " + date(d.deletedAt), root, "muted");
    const items = Array.isArray(d.items) ? d.items : [];
    if (!items.length) {
      el("p", "Изменений нет.", root, "muted");
      return;
    }
    for (const entry of items) {
      const box = el("div", "", root, "card");
      const head = el("div", "", box, "row-head");
      badge(entry.action || "изменение", head, "ready");
      el("span", date(entry.at), head, "muted");
      if (entry.actor?.displayName)
        el("p", "Автор: " + entry.actor.displayName, box, "muted");
      const changes = Array.isArray(entry.changes) ? entry.changes : [];
      if (!changes.length) el("p", "Поля не изменены.", box, "muted");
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
