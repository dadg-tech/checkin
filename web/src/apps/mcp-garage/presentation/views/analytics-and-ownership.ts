import {
  expenseDate,
  refundLabel,
  km,
  date,
  join,
  money,
  summaryValue,
  errorMessage,
} from "../../domain/format";
import { statusLabel, categoryLabel } from "../../domain/labels";
import type {
  AnalyticsPayload,
  ComparedCar,
  DepreciationPayload,
  ExpenseForecast,
  Forecast,
  HealthPayload,
  IssueRecord,
  MaintenanceForecast,
  MaintenanceRecord,
  MarketChange,
  MarketWatch,
  OwnershipCost,
  OwnershipPayload,
  Page,
  Period,
  ReportPayload,
  TimelinePayload,
  ToolArguments,
} from "../../domain/types";
import type { ViewContext } from "../../domain/ports";
import {
  viewElements,
  actionTrigger,
  button,
  clear,
  badge,
  kvList,
  summaryRows,
  bars,
} from "../../infrastructure/dom";

export function createAnalyticsAndOwnershipViews(
  ctx: ViewContext<HTMLElement>,
) {
  const { root } = ctx;
  const { el, row, tabs } = viewElements(root);

  function renderAnalytics(d: AnalyticsPayload) {
    const isPeriod = "months" in d || ("current" in d && "previous" in d);
    el("h1", money(d.current?.totalKopecks ?? d.totalKopecks));
    el(
      "p",
      d.current
        ? join(
            date(d.current.from),
            date(d.current.to),
            "Изменение " + money(d.deltaKopecks),
          )
        : join(
            d.period === "all"
              ? "За всё время"
              : d.period === "year"
                ? d.month?.slice(0, 4)
                : d.month,
            "Записей " + d.entryCount,
          ),
    );
    if (isPeriod) {
      const periodTabs = ["Категории", "12 месяцев", "Сравнение"];
      tabs(
        (d.months || []).length ? periodTabs : ["Категории", "Показатели"],
        (key, box) => {
          if (key === "Показатели") {
            el(
              "p",
              join(
                km(d.distanceKm),
                d.costPerKmKopecks != null && money(d.costPerKmKopecks) + "/км",
                d.totalLiters != null && d.totalLiters + " л топлива",
              ),
              box,
            );
            return;
          }
          if (key === "Сравнение") {
            const cur = d.current || {};
            const prev = d.previous || {};
            summaryRows(box, [
              {
                label: "Текущий период",
                value: join(
                  date(cur.from),
                  date(cur.to),
                  money(cur.totalKopecks),
                ),
              },
              {
                label: "Предыдущий период",
                value: join(
                  date(prev.from),
                  date(prev.to),
                  money(prev.totalKopecks),
                ),
              },
              {
                label: "Разница",
                value: join(
                  money(d.deltaKopecks),
                  d.deltaPercent != null ? d.deltaPercent + "%" : "",
                ),
              },
            ]);
            const rows = (d.byCategory || []).map((x) => ({
              label: join(
                categoryLabel(x.category),
                x.deltaPercent != null ? x.deltaPercent + "%" : "",
              ),
              value: join(
                money(x.currentKopecks),
                "ранее " + money(x.previousKopecks),
              ),
              raw: Number(x.currentKopecks) || 0,
            }));
            if (!rows.length) el("p", "Нет категорий для сравнения.", box);
            else
              bars(
                box,
                rows.map((x) => ({
                  label: x.label,
                  text: x.value,
                  value: x.raw,
                })),
              );
            return;
          }
          const list =
            key === "Категории" ? d.byCategory || [] : d.months || [];
          const values = list.map((x) =>
            Number(x.currentKopecks ?? x.totalKopecks ?? 0),
          );
          if (!list.length) el("p", "Расходов за период нет", box);
          list.forEach((x, i) => {
            const line = el(
              "p",
              join(
                key === "Категории" ? categoryLabel(x.category) : x.month,
                money(x.currentKopecks ?? x.totalKopecks),
                x.previousKopecks != null &&
                  "ранее " + money(x.previousKopecks),
              ),
              box,
            );
            const m = el("meter", "", line);
            m.max = Math.max(1, ...values);
            m.value = values[i] ?? 0;
            m.setAttribute("aria-label", line.textContent ?? "");
          });
        },
        root,
      );
    } else {
      tabs(
        ["Категории", "Показатели"],
        (key, box) => {
          if (key === "Показатели") {
            summaryRows(box, [
              { label: "Пробег", value: km(d.distanceKm) || "—" },
              {
                label: "Стоимость км",
                value:
                  d.costPerKmKopecks != null
                    ? money(d.costPerKmKopecks) + "/км"
                    : "—",
              },
              {
                label: "Топливо",
                value: d.totalLiters != null ? d.totalLiters + " л" : "—",
              },
              {
                label: "Резерв на ТО",
                value: money(d.monthlyReserveKopecks) || "—",
              },
              {
                label: "Норма месяца",
                value: money(d.monthlyNormKopecks) || "—",
              },
            ]);
            if (d.ownershipCost) renderOwnershipDetails(box, d.ownershipCost);
            return;
          }
          const list = d.byCategory || [];
          const values = list.map((x) =>
            Number(x.totalKopecks ?? x.currentKopecks ?? 0),
          );
          if (!list.length) el("p", "Расходов за период нет", box);
          bars(
            box,
            list.map((x) => ({
              label: categoryLabel(x.category),
              text: join(
                money(x.totalKopecks ?? x.currentKopecks),
                x.sharePercent != null ? x.sharePercent + "%" : "",
              ),
              value: Number(x.totalKopecks ?? x.currentKopecks) || 0,
            })),
          );
          list.forEach((x, i) => {
            const line = el(
              "p",
              join(
                categoryLabel(x.category),
                money(x.totalKopecks ?? x.currentKopecks),
                x.previousKopecks != null &&
                  "ранее " + money(x.previousKopecks),
              ),
              box,
            );
            const m = el("meter", "", line);
            m.max = Math.max(1, ...values);
            m.value = values[i] ?? 0;
            m.setAttribute("aria-label", line.textContent ?? "");
          });
        },
        root,
      );
    }
    if (d.ownershipCost && isPeriod)
      renderOwnershipDetails(root, d.ownershipCost);
  }

  function renderOwnershipDetails(parent: HTMLElement, cost: OwnershipCost) {
    const box = el("details", "", parent);
    const summary = el("summary", "Стоимость владения", box);
    el(
      "span",
      join(date(cost.from), date(cost.through), cost.days + " дн."),
      summary,
    );
    const add = kvList(box);
    add("Топливо и мойка", money(cost.fuelWashKopecks));
    add("Парковки и дороги", money(cost.parkingKopecks));
    add("Обслуживание", money(cost.serviceKopecks));
    add("Страхование", money(cost.insuranceKopecks));
    add(
      "Шины",
      join(
        money(cost.tiresKopecks),
        cost.tireSets ? cost.tireSets + " компл." : "",
      ),
    );
    add("Прочее", money(cost.otherKopecks));
    add("Пробег", km(cost.distanceKm));
    if (cost.tireMileageMissing)
      el("p", "Для части шин не указан пробег.", box, "muted");
  }

  function periodText(d: Period) {
    if (d.period === "all") return "За всё время";
    if (d.period === "year") return "Год " + String(d.month || "").slice(0, 4);
    if (d.period === "month") return d.month || "";
    return "";
  }

  function depreciationReasonText(reason: unknown) {
    switch (reason) {
      case "no_tracking_data":
        return "Недостаточно данных о пробеге и периоде владения.";
      case "no_saved_valuation":
        return "Рыночная оценка не сохранена.";
      case "stale_valuation":
        return "Сохранённая рыночная оценка устарела.";
      case "insufficient_quotes":
        return "Недостаточно месячных котировок для расчёта.";
      case "":
      case undefined:
        return "";
      default:
        return String(reason);
    }
  }

  function periodNav(
    parent: HTMLElement,
    tool: string,
    current: string,
    extra: ToolArguments = {},
  ) {
    if (!ctx.carId) return;
    const nav = el("nav", "", parent);
    nav.setAttribute("aria-label", "Период");
    for (const [key, label] of [
      ["all", "Всё время"],
      ["year", "Год"],
      ["month", "Месяц"],
    ] as const) {
      const b = button(
        label,
        nav,
        () => {
          const args = Object.assign({ carId: ctx.carId, period: key }, extra);
          ctx.reloadWith(tool, args, actionTrigger(b));
        },
        "ghost",
      );
      b.setAttribute("aria-pressed", String((current || "all") === key));
    }
  }

  function ownershipBarItems(cost: OwnershipCost) {
    const fields = [
      ["fuelWashKopecks", "Топливо и мойка"],
      ["parkingKopecks", "Парковки и дороги"],
      ["otherKopecks", "Прочее"],
      ["runningKopecks", "Текущие расходы"],
      ["serviceKopecks", "Сервис"],
      ["insuranceKopecks", "Страхование"],
      ["tiresKopecks", "Шины"],
      ["maintenanceKopecks", "Обслуживание (начислено)"],
      ["marketChangeKopecks", "Изменение рынка"],
    ] as const;
    return fields
      .map(([key, label]) => ({
        label,
        value: Number(cost[key]) || 0,
        text: money(cost[key]),
      }))
      .filter((x) => x.text);
  }

  function renderOwnershipSummary(
    parent: HTMLElement,
    cost?: OwnershipCost | null,
  ) {
    if (!cost) {
      el(
        "p",
        "Недостаточно данных о пробеге и периоде владения.",
        parent,
        "muted",
      );
      return;
    }
    const box = el("div", "", parent, "card");
    const total = el("strong", money(cost.totalKopecks), box);
    total.style.color = "var(--blue)";
    el(
      "p",
      join(
        date(cost.from),
        date(cost.through),
        cost.days ? cost.days + " дн." : "",
        cost.distanceKm != null && km(cost.distanceKm),
      ),
      box,
    );
    summaryRows(box, [
      {
        label: "Стоимость км",
        value:
          cost.costPerKmKopecks != null
            ? money(cost.costPerKmKopecks) + "/км"
            : "нет данных",
      },
      {
        label: "Стоимость дня",
        value:
          cost.costPerDayKopecks != null
            ? money(cost.costPerDayKopecks) + "/день"
            : "—",
      },
      { label: "Текущие расходы", value: money(cost.runningKopecks) || "—" },
      {
        label: "Начислено за период",
        value: money(cost.maintenanceKopecks) || "—",
      },
    ]);
    const items = ownershipBarItems(cost);
    if (items.length) bars(box, items);
    if (cost.tireMileageMissing)
      el("p", "Для части шин не указан пробег.", box, "muted");
  }

  function marketChangeCard(
    parent: HTMLElement,
    change: MarketChange,
    included: boolean,
  ) {
    if (!change) return;
    const box = el("div", "", parent, "card");
    el(
      "h3",
      included ? "Изменение рынка (учтено в стоимости)" : "Изменение рынка",
      box,
    );
    summaryRows(box, [
      {
        label: "Начало",
        value: join(change.fromMonth, money(change.startPriceKopecks)),
      },
      {
        label: "Конец",
        value: join(change.throughMonth, money(change.endPriceKopecks)),
      },
      { label: "Изменение", value: money(change.amountKopecks) },
    ]);
    if (change.projected)
      el("p", "Последний месяц спрогнозирован по тренду.", box, "muted");
  }

  function marketWatchBox(parent: HTMLElement, market?: MarketWatch | null) {
    if (!market) {
      el("p", "Сохранённой рыночной оценки нет.", parent, "muted");
      return;
    }
    const box = el("div", "", parent, "card");
    el("h3", "Рыночная оценка", box);
    const model =
      market.model && typeof market.model === "object" ? market.model : null;
    const modelName = model
      ? model.name ||
        model.title ||
        join(model.brand || model.make, model.model)
      : "";
    const meta = join(
      modelName,
      market.year,
      market.updatedAt && "обновлено " + date(market.updatedAt),
    );
    if (meta) el("p", meta, box);
    if (market.stale) el("p", "Оценка устарела.", box, "error");
    const months = Array.isArray(market.months) ? market.months : [];
    if (months.length) {
      const ordered = months
        .slice()
        .sort((a, b) =>
          String(a.month || "").localeCompare(String(b.month || "")),
        );
      el("h3", "Цены по месяцам", box);
      summaryRows(
        box,
        ordered.map((point) => ({
          label: String(point.month || ""),
          value: money(point.priceKopecks) || "—",
        })),
      );
    } else {
      el("p", "Котировок пока нет.", box, "muted");
    }
  }

  function forecastBox(
    parent: HTMLElement,
    forecast?: Forecast | null,
    showEntries = true,
  ) {
    if (!forecast || typeof forecast !== "object") return;
    const box = el("div", "", parent, "card");
    summaryRows(box, [
      { label: "Прогноз до", value: date(forecast.until) || "—" },
      { label: "Сумма прогноза", value: money(forecast.totalKopecks) || "—" },
      {
        label: "Резерв в месяц",
        value: money(forecast.monthlyReserveKopecks) || "—",
      },
      {
        label: "Неизвестных сумм",
        value: String(summaryValue(forecast, "unknownCount")),
      },
    ]);
    if (forecast.incomplete)
      el(
        "p",
        "Прогноз неполный: часть работ без сроков или сумм.",
        box,
        "muted",
      );
    if (showEntries) {
      const entries = Array.isArray(forecast.entries) ? forecast.entries : [];
      if (entries.length) {
        el("h3", "Ближайшие работы", box);
        for (const entry of entries) {
          row(
            entry.title || "Работа",
            join(
              date(entry.date),
              entry.amountKopecks != null
                ? money(entry.amountKopecks)
                : "сумма неизвестна",
            ),
            join(
              entry.source && "Источник: " + entry.source,
              entry.reason && "Основание: " + entry.reason,
            ),
            box,
          );
        }
      }
    }
    for (const [key, label] of [
      ["missingTarget", "Без срока или пробега"],
      ["unscheduled", "Без расписания"],
      ["calendarOnly", "Только по календарю"],
    ] as const) {
      const values = Array.isArray(forecast[key]) ? forecast[key] : [];
      if (values.length) {
        el("h3", label, box);
        el("p", values.join(", "), box, "muted");
      }
    }
    return box;
  }

  function maintenanceItemRow(
    x: MaintenanceRecord,
    parent: HTMLElement,
    currency?: string,
  ) {
    return row(
      x.title,
      join(statusLabel[x.status ?? ""], date(x.dueDate), km(x.dueOdometerKm)),
      join(
        x.kmRemaining != null && "Остаток " + km(x.kmRemaining),
        x.estimatedDueDate && "Прогноз " + date(x.estimatedDueDate),
        money(x.expectedAmountKopecks, currency),
        x.notes,
      ),
      parent,
    );
  }

  function issueRow(x: IssueRecord, parent: HTMLElement) {
    row(
      x.title,
      join(
        x.severity,
        x.status,
        date(x.reportedDate),
        km(x.reportedOdometerKm),
      ),
      x.description,
      parent,
    );
  }

  function renderTimeline(d: TimelinePayload) {
    const initialItems = Array.isArray(d.items) ? d.items : [];
    el("h1", "Хронология событий");
    el(
      "p",
      join(
        d.year ? d.year + " год" : "",
        "событий: " + (d.total ?? initialItems.length),
        initialItems.length && d.offset
          ? "показаны с " + (Number(d.offset) + 1)
          : "",
      ),
    );
    if (
      Array.isArray(d.availableYears) &&
      d.availableYears.length &&
      ctx.carId
    ) {
      const nav = el("nav", "", root);
      nav.setAttribute("aria-label", "Год");
      for (const year of d.availableYears) {
        const b = button(
          String(year),
          nav,
          () => {
            ctx.reloadWith(
              "get_car_timeline",
              {
                carId: ctx.carId,
                year: String(year),
                limit: d.limit || 50,
                offset: 0,
              },
              actionTrigger(b),
            );
          },
          "ghost",
        );
        b.setAttribute("aria-pressed", String(String(year) === String(d.year)));
      }
    } else if (!ctx.carId) {
      el(
        "p",
        "Выбор года и связи недоступны: в аргументах инструмента не передан carId.",
        root,
        "muted",
      );
    }
    const allItems = initialItems.slice();
    let hasMore = Boolean(d.hasMore);
    let nextOffset = Number.isFinite(Number(d.offset))
      ? Number(d.offset) + initialItems.length
      : initialItems.length;
    let activeFilter = "all";
    const filterBar = el("nav", "", root);
    filterBar.setAttribute("aria-label", "Тип событий");
    const listHost = el("div", "", root);
    const footer = el("div", "", root);
    const typeLabels: Readonly<Record<string, string>> = {
      expense: "Расход",
      service: "Обслуживание",
      reading: "Пробег",
      issue: "Неисправность",
      inspection: "Осмотр",
      tire_changeover: "Шины",
    };
    const typeFilter = (type?: string) => {
      if (activeFilter === "all") return true;
      if (activeFilter === "service")
        return (
          type === "service" ||
          type === "inspection" ||
          type === "tire_changeover"
        );
      return type === activeFilter;
    };
    function renderList() {
      clear(listHost);
      const shown = allItems.filter((event) => typeFilter(event.type));
      if (!shown.length) el("p", "Событий нет.", listHost, "muted");
      for (const event of shown) {
        const box = el("div", "", listHost, "card");
        const head = el("div", "", box, "row-head");
        const type = String(event.type || "event");
        badge(
          typeLabels[type] || type,
          head,
          type === "issue" ? "duplicate" : "ready",
        );
        el("span", date(expenseDate(event)), head, "muted");
        const title = el(
          "strong",
          event.title ||
            (event.season
              ? event.season === "winter"
                ? "Зимние шины"
                : "Летние шины"
              : typeLabels[type] || "Событие"),
          box,
        );
        title.style.color = "var(--ink)";
        title.style.fontSize = "16px";
        title.style.margin = "6px 0";
        const meta = join(
          refundLabel(event),
          event.category && categoryLabel(event.category),
          event.amountKopecks != null && money(event.amountKopecks),
          event.odometerKm != null && km(event.odometerKm),
          event.litersMl != null &&
            (Number(event.litersMl) / 1000).toLocaleString("ru-RU") + " л",
          event.status && "статус: " + event.status,
          event.severity && "важность: " + event.severity,
          event.itemCount != null && "пунктов: " + event.itemCount,
          event.failedCount != null && "замечаний: " + event.failedCount,
        );
        if (meta) el("div", meta, box, "row-meta");
        if (event.comment) el("p", event.comment, box);
        const actions = el("div", "", box, "actions");
        if (ctx.carId && (type === "expense" || type === "service")) {
          const targetId =
            type === "expense" ? (event.expenseId ?? event.id) : event.id;
          button(
            "Вложения",
            actions,
            (trigger) => {
              const args: ToolArguments = { carId: ctx.carId };
              if (type === "expense") args.expenseId = Number(targetId);
              else args.serviceLogId = Number(targetId);
              ctx.openTool("get_attachments", args, actionTrigger(trigger));
            },
            "ghost",
          );
        }
        if (ctx.carId && type === "service" && event.expenseId != null) {
          button(
            "Вложения расхода",
            actions,
            (trigger) => {
              ctx.openTool(
                "get_attachments",
                { carId: ctx.carId, expenseId: Number(event.expenseId) },
                actionTrigger(trigger),
              );
            },
            "ghost",
          );
        }
      }
      renderFooter();
    }
    function renderFooter() {
      clear(footer);
      if (hasMore && ctx.carId) {
        const more = button(
          "Показать ещё",
          footer,
          async () => {
            more.disabled = true;
            ctx.setToast("");
            try {
              const args: ToolArguments = {
                carId: ctx.carId,
                limit: Number(d.limit) || 50,
                offset: nextOffset,
              };
              if (d.year) args.year = d.year;
              const data = (await ctx.callTool(
                "get_car_timeline",
                args,
              )) as TimelinePayload | null;
              const nextItems = Array.isArray(data?.items) ? data.items : [];
              allItems.push(...nextItems);
              const base = Number.isFinite(Number(data?.offset))
                ? Number(data?.offset)
                : nextOffset;
              nextOffset = base + nextItems.length;
              hasMore = Boolean(data?.hasMore) && nextItems.length > 0;
              renderList();
            } catch (err) {
              ctx.setToast(
                errorMessage(err, "Не удалось загрузить продолжение."),
                "error",
              );
              more.disabled = false;
            }
          },
          "ghost",
        );
        if (d.total != null)
          el(
            "p",
            "Показано " + allItems.length + " из " + d.total,
            footer,
            "muted",
          );
      } else if (hasMore) {
        el("p", "Показана часть событий. Уточните запрос.", footer, "muted");
      } else if (d.total != null && allItems.length) {
        el(
          "p",
          "Показано " + allItems.length + " из " + d.total,
          footer,
          "muted",
        );
      }
    }
    const filters = [
      ["all", "Все"],
      ["expense", "Расходы"],
      ["service", "Обслуживание"],
      ["reading", "Пробег"],
      ["issue", "Проблемы"],
    ] as const;
    for (const [key, label] of filters) {
      const b = button(
        label,
        filterBar,
        () => {
          activeFilter = key;
          for (const item of filterBar.children)
            item.setAttribute("aria-pressed", String(item === b));
          renderList();
        },
        "ghost",
      );
      b.setAttribute("aria-pressed", String(key === activeFilter));
    }
    renderList();
  }

  function renderOwnershipCost(d: OwnershipPayload) {
    el("h1", "Стоимость владения");
    el(
      "p",
      join(
        periodText(d),
        d.currency,
        d.trackingStartedOn && "учёт с " + date(d.trackingStartedOn),
      ),
    );
    if (d.ownershipCost) {
      renderOwnershipSummary(root, d.ownershipCost);
    } else {
      el(
        "p",
        "Недостаточно данных о пробеге и периоде владения.",
        root,
        "muted",
      );
    }
    if (d.cashTotalKopecks != null) {
      const box = el("div", "", root, "card");
      el("h3", "Фактические расходы", box);
      summaryRows(box, [
        { label: "Сумма", value: money(d.cashTotalKopecks) || "—" },
        { label: "Записей", value: String(summaryValue(d, "entryCount")) },
      ]);
    }
    if (d.marketChange)
      marketChangeCard(root, d.marketChange, Boolean(d.marketIncluded));
    else if ("marketIncluded" in d)
      el("p", "Рыночная оценка не включена в итог.", root, "muted");
    periodNav(root, "get_ownership_cost", d.period || "all");
  }

  function renderCostPerKm(d: OwnershipPayload) {
    el(
      "h1",
      d.costPerKmKopecks != null
        ? money(d.costPerKmKopecks) + "/км"
        : "Стоимость километра",
    );
    el(
      "p",
      join(
        periodText(d),
        date(d.from) && date(d.from) + " — " + date(d.through),
        d.days ? d.days + " дн." : "",
        d.distanceKm != null && km(d.distanceKm),
        d.currency,
      ),
    );
    if (d.costPerKmKopecks == null)
      el(
        "p",
        "Нужны два показания пробега, чтобы посчитать стоимость километра.",
        root,
        "muted",
      );
    const box = el("div", "", root, "card");
    summaryRows(box, [
      {
        label: "Стоимость км",
        value:
          d.costPerKmKopecks != null
            ? money(d.costPerKmKopecks) + "/км"
            : "нет данных",
      },
      {
        label: "Стоимость дня",
        value:
          d.costPerDayKopecks != null
            ? money(d.costPerDayKopecks) + "/день"
            : "—",
      },
      {
        label: "Фактические расходы",
        value: money(d.cash?.totalKopecks) || "—",
      },
      { label: "Записей", value: String(summaryValue(d.cash, "entryCount")) },
      { label: "Заправок", value: String(summaryValue(d.cash, "fuelCount")) },
      {
        label: "Литров топлива",
        value: d.cash?.totalLiters != null ? d.cash.totalLiters + " л" : "—",
      },
    ]);
    if (d.ownershipCost) renderOwnershipSummary(root, d.ownershipCost);
    if (d.marketChange)
      marketChangeCard(root, d.marketChange, Boolean(d.marketIncluded));
    periodNav(root, "get_cost_per_km", d.period || "all");
  }

  function renderExpenseForecast(d: ExpenseForecast) {
    el("h1", "Прогноз расходов");
    el("p", join(d.month, d.currency));
    tabs(
      ["Норма месяца", "3 месяца", "Работы"],
      (key, box) => {
        if (key === "Норма месяца") {
          if (!d.monthlyNorm) {
            el(
              "p",
              "Норма пока не рассчитана: нужно больше завершённых месяцев.",
              box,
              "muted",
            );
            return;
          }
          const card = el("div", "", box, "card");
          const total = el("strong", money(d.monthlyNorm.totalKopecks), card);
          total.style.color = "var(--blue)";
          summaryRows(card, [
            {
              label: "Регулярные траты",
              value: money(d.monthlyNorm.regularKopecks) || "—",
            },
            {
              label: "Резерв",
              value: money(d.monthlyNorm.reserveKopecks) || "—",
            },
            {
              label: "Разовые траты",
              value: money(d.monthlyNorm.oneOffKopecks) || "—",
            },
            {
              label: "Учтено месяцев",
              value: String(summaryValue(d.monthlyNorm, "historyMonths")),
            },
          ]);
          if (d.monthlyNorm.reason)
            el(
              "p",
              "Причина: " +
                categoryLabel(d.monthlyNorm.reason.category) +
                " · " +
                money(d.monthlyNorm.reason.totalKopecks),
              card,
              "muted",
            );
        } else if (key === "3 месяца") {
          const months = Array.isArray(d.months) ? d.months : [];
          if (months.length) {
            el("h3", "Помесячный прогноз", box);
            bars(
              box,
              months.map((m) => ({
                label: m.month || "",
                text: join(
                  money(m.totalKopecks),
                  m.unknownCount ? "неизвестно: " + m.unknownCount : "",
                ),
                value: Number(m.totalKopecks) || 0,
              })),
            );
            summaryRows(
              box,
              months.map((m) => ({
                label: String(m.month || ""),
                value: join(
                  "база " + (money(m.recurringBaseKopecks) || "—"),
                  "план " + (money(m.plannedKopecks) || "—"),
                  "итого " + (money(m.totalKopecks) || "—"),
                ),
              })),
            );
          } else {
            el("p", "Помесячный прогноз недоступен.", box, "muted");
          }
          forecastBox(box, d.forecast, false);
        } else {
          forecastBox(box, d.forecast, true);
        }
      },
      root,
    );
    if (!d.monthlyNorm && !(d.months || []).length)
      forecastBox(root, d.forecast, true);
  }

  function renderMaintenanceForecast(d: MaintenanceForecast) {
    el("h1", "Прогноз обслуживания");
    el(
      "p",
      join(
        d.odometerUpdatedAt ? km(d.odometerKm) : "Пробег не указан",
        d.asOf && "на " + date(d.asOf),
        d.currency,
      ),
    );
    summaryRows(el("div", "", root, "card"), [
      { label: "Просрочено", value: String(summaryValue(d, "overdueCount")) },
      { label: "Скоро", value: String(summaryValue(d, "dueSoonCount")) },
      { label: "По плану", value: String(summaryValue(d, "okCount")) },
    ]);
    tabs(
      ["План ТО", "Прогноз"],
      (key, box) => {
        if (key === "План ТО") {
          const items = d.items?.items || [];
          if (!items.length) el("p", "В плане нет работ.", box, "muted");
          for (const item of items) maintenanceItemRow(item, box);
          if (d.items?.hasMore)
            el("p", "Показана часть плана. Уточните запрос.", box, "muted");
        } else {
          forecastBox(box, d.forecast, true);
        }
      },
      root,
    );
  }

  function renderHealth(d: HealthPayload) {
    const car = d.car || {};
    el("h1", car.name || "Состояние автомобиля");
    el(
      "p",
      join(
        car.spec,
        car.odometerUpdatedAt ? km(car.odometerKm) : "Пробег не указан",
        car.archivedAt && "в архиве",
      ),
    );
    const box = el("div", "", root, "card");
    summaryRows(box, [
      {
        label: "Просрочено ТО",
        value: String(summaryValue(d, "overdueCount")),
      },
      { label: "Скоро", value: String(summaryValue(d, "dueSoonCount")) },
      { label: "По плану", value: String(summaryValue(d, "okCount")) },
      {
        label: "Открытые проблемы",
        value:
          String(summaryValue(d, "openIssueCount")) +
          (summaryValue(d, "highSeverityOpenCount")
            ? " · высоких: " + summaryValue(d, "highSeverityOpenCount")
            : ""),
      },
      {
        label: "Решённые проблемы",
        value: String(summaryValue(d, "resolvedIssueCount")),
      },
      {
        label: "Активные гарантии",
        value: String(summaryValue(d, "activeWarranties")),
      },
      {
        label: "Истёкшие гарантии",
        value: String(summaryValue(d, "expiredWarranties")),
      },
    ]);
    tabs(
      ["План ТО", "Проблемы"],
      (key, content) => {
        if (key === "План ТО") {
          const items = d.maintenance?.items || [];
          if (!items.length) el("p", "В плане нет работ.", content, "muted");
          for (const item of items)
            maintenanceItemRow(item, content, d.car?.currency);
          if (d.maintenance?.hasMore)
            el("p", "Показана часть плана. Уточните запрос.", content, "muted");
        } else {
          const issues = d.openIssues?.items || [];
          if (!issues.length)
            el("p", "Открытых проблем нет.", content, "muted");
          for (const issue of issues) issueRow(issue, content);
          if (d.openIssues?.hasMore)
            el(
              "p",
              "Показана часть проблем. Уточните запрос.",
              content,
              "muted",
            );
        }
      },
      root,
    );
  }

  function renderReport(d: ReportPayload) {
    const car = d.car || {};
    el("h1", "Отчёт к продаже");
    el(
      "p",
      join(
        car.name,
        car.spec,
        car.odometerUpdatedAt ? km(car.odometerKm) : "",
        d.asOf && "на " + date(d.asOf),
        d.currency,
      ),
    );
    periodNav(root, "get_ownership_report", d.period || "all");
    tabs(
      ["Обзор", "Расходы", "Обслуживание", "Рынок"],
      (key, box) => {
        if (key === "Обзор") {
          const card = el("div", "", box, "card");
          summaryRows(card, [
            {
              label: "Фактические расходы",
              value: money(d.cash?.totalKopecks) || "—",
            },
            {
              label: "Стоимость владения",
              value: d.ownershipCost
                ? money(d.ownershipCost.totalKopecks) || "—"
                : "—",
            },
            {
              label: "Стоимость км",
              value:
                d.ownershipCost?.costPerKmKopecks != null
                  ? money(d.ownershipCost.costPerKmKopecks) + "/км"
                  : "нет данных",
            },
            {
              label: "Пробег",
              value:
                km(d.ownershipCost?.distanceKm ?? d.cash?.distanceKm) || "—",
            },
            {
              label: "Обслуживание",
              value:
                "просрочено " +
                summaryValue(d, "overdueCount") +
                " · скоро " +
                summaryValue(d, "dueSoonCount"),
            },
            {
              label: "Проблемы",
              value: "открыто " + summaryValue(d, "openIssueCount"),
            },
            {
              label: "Гарантии",
              value:
                "активных " +
                summaryValue(d, "activeWarranties") +
                " · истёкших " +
                summaryValue(d, "expiredWarranties"),
            },
          ]);
          if (ctx.carId) {
            const actions = el("div", "", box, "actions");
            button(
              "Открыть хронологию",
              actions,
              (trigger) => {
                ctx.openTool(
                  "get_car_timeline",
                  { carId: ctx.carId },
                  actionTrigger(trigger),
                );
              },
              "ghost",
            );
          }
        } else if (key === "Расходы") {
          const card = el("div", "", box, "card");
          el("h3", "Фактические расходы", card);
          summaryRows(card, [
            { label: "Сумма", value: money(d.cash?.totalKopecks) || "—" },
            {
              label: "Записей",
              value: String(summaryValue(d.cash, "entryCount")),
            },
            {
              label: "Заправок",
              value: String(summaryValue(d.cash, "fuelCount")),
            },
            {
              label: "Визитов в сервис",
              value: String(summaryValue(d.cash, "serviceVisitCount")),
            },
            {
              label: "Литров топлива",
              value:
                d.cash?.totalLiters != null ? d.cash.totalLiters + " л" : "—",
            },
            {
              label: "Стоимость дня",
              value:
                d.cash?.costPerDayKopecks != null
                  ? money(d.cash.costPerDayKopecks) + "/день"
                  : "—",
            },
          ]);
          renderOwnershipSummary(box, d.ownershipCost);
          if (d.marketIncluded && d.depreciation)
            marketChangeCard(box, d.depreciation, true);
        } else if (key === "Обслуживание") {
          el("h3", "Ближайшие работы", box);
          const maintenance = d.maintenance?.items || [];
          if (!maintenance.length) el("p", "В плане нет работ.", box, "muted");
          for (const item of maintenance) maintenanceItemRow(item, box);
          if (d.maintenance?.hasMore)
            el("p", "Показана часть плана.", box, "muted");
          el("h3", "Открытые проблемы", box);
          const issues = d.openIssues?.items || [];
          if (!issues.length) el("p", "Открытых проблем нет.", box, "muted");
          for (const issue of issues) issueRow(issue, box);
          if (d.openIssues?.hasMore)
            el("p", "Показана часть проблем.", box, "muted");
          el("h3", "Последние работы", box);
          const works = d.recentWorks?.items || [];
          if (!works.length) el("p", "Работ пока нет.", box, "muted");
          for (const work of works) {
            const item = row(
              work.title,
              join(
                date(work.doneDate),
                km(work.odometerKm),
                money(work.amountKopecks),
              ),
              work.comment || "Без комментария",
              box,
            );
            if (ctx.carId && Number(work.id) > 0) {
              const actions = el("div", "", item.bodyHost, "actions");
              button(
                "Вложения",
                actions,
                (trigger) => {
                  ctx.openTool(
                    "get_attachments",
                    { carId: ctx.carId, serviceLogId: Number(work.id) },
                    actionTrigger(trigger),
                  );
                },
                "ghost",
              );
            }
          }
          if (d.recentWorks?.hasMore)
            el("p", "Показана часть работ.", box, "muted");
        } else {
          if (d.depreciation) {
            marketChangeCard(box, d.depreciation, Boolean(d.marketIncluded));
          } else {
            el(
              "p",
              depreciationReasonText(d.depreciationReason) ||
                "Рыночная оценка недоступна.",
              box,
              "muted",
            );
          }
          marketWatchBox(box, d.market);
        }
      },
      root,
    );
  }

  function renderCompare(d: Page<ComparedCar> & Period) {
    el("h1", "Сравнение стоимости владения");
    el("p", join(periodText(d), d.currency));
    const items = Array.isArray(d.items) ? d.items : [];
    if (!items.length) {
      el("p", "Нет доступных автомобилей для сравнения.", root, "muted");
      return;
    }
    bars(
      root,
      items.map((item) => ({
        label: item.car?.name || "Автомобиль",
        text: money(item.ownershipCost?.totalKopecks) || "нет данных",
        value: Number(item.ownershipCost?.totalKopecks) || 0,
      })),
    );
    for (const item of items) {
      const car = item.car || {};
      const cost = item.ownershipCost;
      const box = el("div", "", root, "card");
      const title = el("strong", car.name || "Автомобиль", box);
      title.style.color = "var(--ink)";
      el(
        "p",
        join(
          car.spec,
          car.odometerKm != null && km(car.odometerKm),
          car.archivedAt && "в архиве",
        ),
        box,
      );
      if (cost) {
        summaryRows(box, [
          {
            label: "Стоимость владения",
            value: money(cost.totalKopecks) || "—",
          },
          {
            label: "Стоимость км",
            value:
              cost.costPerKmKopecks != null
                ? money(cost.costPerKmKopecks) + "/км"
                : "нет данных",
          },
          {
            label: "Текущие расходы",
            value: money(cost.runningKopecks) || "—",
          },
          {
            label: "Начислено за период",
            value: money(cost.maintenanceKopecks) || "—",
          },
        ]);
      } else {
        el("p", "Недостаточно данных о пробеге и периоде.", box, "muted");
      }
      if (item.marketChange)
        marketChangeCard(box, item.marketChange, Boolean(item.marketIncluded));
    }
    if (d.hasMore)
      el("p", "Показана часть автомобилей. Уточните запрос.", root, "muted");
  }

  function renderDepreciation(d: DepreciationPayload) {
    el("h1", "Амортизация");
    el(
      "p",
      join(
        periodText(d),
        date(d.from) && date(d.from) + " — " + date(d.through),
        d.days ? d.days + " дн." : "",
        d.distanceKm != null && km(d.distanceKm),
        d.currency,
      ),
    );
    if (d.depreciation) marketChangeCard(root, d.depreciation, false);
    else
      el(
        "p",
        depreciationReasonText(d.reason) || "Рыночная оценка недоступна.",
        root,
        "muted",
      );
    marketWatchBox(root, d.market);
    periodNav(root, "get_depreciation", d.period || "all");
  }

  return {
    renderAnalytics,
    renderTimeline,
    renderOwnershipCost,
    renderCostPerKm,
    renderExpenseForecast,
    renderMaintenanceForecast,
    renderHealth,
    renderReport,
    renderCompare,
    renderDepreciation,
  };
}
