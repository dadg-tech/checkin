import {
  expenseDate,
  fmt,
  refundLabel,
  km,
  date,
  join,
  money,
  summaryValue,
  errorMessage,
} from "../../domain/format";
import { t } from "../../domain/locale";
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

  function renderCategories(
    parent: HTMLElement,
    d: AnalyticsPayload,
    comparison = false,
  ) {
    const items = d.byCategory ?? [];
    if (!items.length) {
      el(
        "p",
        comparison
          ? t("Нет категорий для сравнения.", "No categories to compare.")
          : t("Расходов за период нет", "No expenses for this period"),
        parent,
      );
      return;
    }
    const amounts = items.map((item) => item.currentKopecks ?? item.totalKopecks);
    const total = Number(
      d.current?.totalKopecks ?? d.totalKopecks ??
        amounts.reduce<number>((sum, amount) => sum + Number(amount ?? 0), 0),
    );
    bars(
      parent,
      items.map((item, index) => {
        const amount = amounts[index];
        const share = item.sharePercent ??
          (total > 0 ? (Number(amount) / total) * 100 : 0);
        const percent = Number.isFinite(share) ? Math.max(0, Math.min(share, 100)) : 0;
        return {
          label: categoryLabel(item.category),
          text: join(
            money(amount, d.currency),
            fmt(Math.round(percent * 10) / 10) + "%",
            item.previousKopecks != null &&
              t("ранее ", "previously ") + money(item.previousKopecks, d.currency),
            comparison && item.deltaPercent != null &&
              t("изменение ", "change ") + fmt(item.deltaPercent) + "%",
          ),
          value: percent,
        };
      }),
      100,
    );
  }

  function renderAnalytics(d: AnalyticsPayload) {
    const isPeriod = "months" in d || ("current" in d && "previous" in d);
    const categories = t("Категории", "Categories");
    const months = t("12 месяцев", "12 months");
    const comparison = t("Сравнение", "Comparison");
    el("h1", money(d.current?.totalKopecks ?? d.totalKopecks, d.currency));
    el(
      "p",
      d.current
        ? join(
            date(d.current.from),
            date(d.current.to),
            d.deltaKopecks != null && t("Изменение ", "Change ") + money(d.deltaKopecks, d.currency),
          )
        : join(
            d.period === "all"
              ? t("За всё время", "All time")
              : d.period === "year"
                ? d.month?.slice(0, 4)
                : date(d.month),
            d.entryCount != null && t("Записей ", "Entries ") + fmt(d.entryCount),
          ),
    );
    tabs(
      d.months?.length
        ? [categories, months, comparison]
        : [categories, t("Показатели", "Metrics")],
      (key, box) => {
        if (key === categories) {
          renderCategories(box, d);
          return;
        }
        if (key === months) {
          bars(
            box,
            (d.months ?? []).map((month) => ({
              label: date(month.month),
              text: money(month.totalKopecks, d.currency),
              value: Number(month.totalKopecks) || 0,
            })),
          );
          return;
        }
        if (key === comparison) {
          const cur = d.current || {};
          const prev = d.previous || {};
          summaryRows(box, [
            {
              label: t("Текущий период", "Current period"),
              value: join(date(cur.from), date(cur.to), money(cur.totalKopecks, d.currency)),
            },
            {
              label: t("Предыдущий период", "Previous period"),
              value: join(date(prev.from), date(prev.to), money(prev.totalKopecks, d.currency)),
            },
            {
              label: t("Разница", "Difference"),
              value: join(
                money(d.deltaKopecks, d.currency),
                d.deltaPercent != null ? fmt(d.deltaPercent) + "%" : "",
              ),
            },
          ]);
          renderCategories(box, d, true);
          return;
        }
        summaryRows(box, [
          { label: t("Пробег", "Distance"), value: km(d.distanceKm) || "—" },
          {
            label: t("Стоимость км", "Cost per km"),
            value: d.costPerKmKopecks != null
              ? money(d.costPerKmKopecks, d.currency) + t("/км", "/km")
              : "—",
          },
          {
            label: t("Топливо", "Fuel"),
            value: d.totalLiters != null ? fmt(d.totalLiters) + t(" л", " L") : "—",
          },
          {
            label: t("Резерв на ТО", "Maintenance reserve"),
            value: money(d.monthlyReserveKopecks, d.currency) || "—",
          },
          {
            label: t("Норма месяца", "Monthly baseline"),
            value: money(d.monthlyNormKopecks, d.currency) || "—",
          },
        ]);
        if (d.ownershipCost && !isPeriod) renderOwnershipDetails(box, d.ownershipCost, d.currency);
      },
      root,
    );
    if (d.ownershipCost && isPeriod)
      renderOwnershipDetails(root, d.ownershipCost, d.currency);
  }

  function dayCount(days: number) {
    return fmt(days) + t(" дн.", days === 1 ? " day" : " days");
  }

  function renderOwnershipDetails(parent: HTMLElement, cost: OwnershipCost, currency?: string) {
    const box = el("details", "", parent);
    const summary = el("summary", t("Стоимость владения", "Cost of ownership"), box);
    el(
      "span",
      join(date(cost.from), date(cost.through), cost.days != null && dayCount(cost.days)),
      summary,
    );
    const add = kvList(box);
    add(t("Топливо и мойка", "Fuel and car washes"), money(cost.fuelWashKopecks, currency));
    add(t("Парковки и дороги", "Parking and tolls"), money(cost.parkingKopecks, currency));
    add(t("Обслуживание", "Maintenance"), money(cost.serviceKopecks, currency));
    add(t("Страхование", "Insurance"), money(cost.insuranceKopecks, currency));
    add(
      t("Шины", "Tires"),
      join(
        money(cost.tiresKopecks, currency),
        cost.tireSets ? fmt(cost.tireSets) + t(" компл.", cost.tireSets === 1 ? " set" : " sets") : "",
      ),
    );
    add(t("Прочее", "Other"), money(cost.otherKopecks, currency));
    add(t("Пробег", "Distance"), km(cost.distanceKm));
    if (cost.tireMileageMissing)
      el("p", t("Для части шин не указан пробег.", "Mileage is missing for some tires."), box, "muted");
  }

  function periodText(d: Period) {
    if (d.period === "all") return t("За всё время", "All time");
    if (d.period === "year") return t("Год ", "Year ") + String(d.month || "").slice(0, 4);
    if (d.period === "month") return date(d.month);
    return "";
  }

  function depreciationReasonText(reason: unknown) {
    switch (reason) {
      case "no_tracking_data":
        return t("Недостаточно данных о пробеге и периоде владения.", "There is not enough mileage and ownership history.");
      case "no_saved_valuation":
        return t("Рыночная оценка не сохранена.", "No market valuation saved.");
      case "stale_valuation":
        return t("Сохранённая рыночная оценка устарела.", "The saved market valuation is out of date.");
      case "insufficient_quotes":
        return t("Недостаточно месячных котировок для расчёта.", "More monthly prices are needed for this calculation.");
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
    nav.setAttribute("aria-label", t("Период", "Period"));
    for (const [key, label] of [
      ["all", t("Всё время", "All time")],
      ["year", t("Год", "Year")],
      ["month", t("Месяц", "Month")],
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

  function ownershipBarItems(cost: OwnershipCost, currency?: string) {
    const fields = [
      ["fuelWashKopecks", t("Топливо и мойка", "Fuel and car washes")],
      ["parkingKopecks", t("Парковки и дороги", "Parking and tolls")],
      ["otherKopecks", t("Прочее", "Other")],
      ["runningKopecks", t("Текущие расходы", "Running costs")],
      ["serviceKopecks", t("Сервис", "Service")],
      ["insuranceKopecks", t("Страхование", "Insurance")],
      ["tiresKopecks", t("Шины", "Tires")],
      ["maintenanceKopecks", t("Обслуживание (начислено)", "Accrued maintenance")],
      ["marketChangeKopecks", t("Изменение рынка", "Market value change")],
    ] as const;
    return fields
      .map(([key, label]) => ({
        label,
        value: Number(cost[key]) || 0,
        text: money(cost[key], currency),
      }))
      .filter((x) => x.text);
  }

  function renderOwnershipSummary(
    parent: HTMLElement,
    cost?: OwnershipCost | null,
    currency?: string,
  ) {
    if (!cost) {
      el(
        "p",
        t("Недостаточно данных о пробеге и периоде владения.", "There is not enough mileage and ownership history."),
        parent,
        "muted",
      );
      return;
    }
    const box = el("div", "", parent, "card");
    const total = el("strong", money(cost.totalKopecks, currency), box);
    total.style.color = "var(--blue)";
    el(
      "p",
      join(
        date(cost.from),
        date(cost.through),
        cost.days ? dayCount(cost.days) : "",
        cost.distanceKm != null && km(cost.distanceKm),
      ),
      box,
    );
    summaryRows(box, [
      {
        label: t("Стоимость км", "Cost per km"),
        value:
          cost.costPerKmKopecks != null
            ? money(cost.costPerKmKopecks, currency) + t("/км", "/km")
            : t("нет данных", "no data"),
      },
      {
        label: t("Стоимость дня", "Cost per day"),
        value:
          cost.costPerDayKopecks != null
            ? money(cost.costPerDayKopecks, currency) + t("/день", "/day")
            : "—",
      },
      { label: t("Текущие расходы", "Running costs"), value: money(cost.runningKopecks, currency) || "—" },
      {
        label: t("Начислено за период", "Accrued this period"),
        value: money(cost.maintenanceKopecks, currency) || "—",
      },
    ]);
    const items = ownershipBarItems(cost, currency);
    if (items.length) bars(box, items);
    if (cost.tireMileageMissing)
      el("p", t("Для части шин не указан пробег.", "Mileage is missing for some tires."), box, "muted");
  }

  function marketChangeCard(
    parent: HTMLElement,
    change: MarketChange,
    included: boolean,
    currency?: string,
  ) {
    if (!change) return;
    const box = el("div", "", parent, "card");
    el(
      "h3",
      included ? t("Изменение рынка (учтено в стоимости)", "Market value change (included in cost)") : t("Изменение рынка", "Market value change"),
      box,
    );
    summaryRows(box, [
      {
        label: t("Начало", "Start"),
        value: join(date(change.fromMonth), money(change.startPriceKopecks, currency)),
      },
      {
        label: t("Конец", "End"),
        value: join(date(change.throughMonth), money(change.endPriceKopecks, currency)),
      },
      { label: t("Изменение", "Change"), value: money(change.amountKopecks, currency) },
    ]);
    if (change.projected)
      el("p", t("Последний месяц спрогнозирован по тренду.", "The last month is projected from the trend."), box, "muted");
  }

  function marketWatchBox(parent: HTMLElement, market?: MarketWatch | null, currency?: string) {
    if (!market) {
      el("p", t("Сохранённой рыночной оценки нет.", "No market valuation saved."), parent, "muted");
      return;
    }
    const box = el("div", "", parent, "card");
    el("h3", t("Рыночная оценка", "Market valuation"), box);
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
      market.updatedAt && t("обновлено ", "updated ") + date(market.updatedAt),
    );
    if (meta) el("p", meta, box);
    if (market.stale) el("p", t("Оценка устарела.", "This valuation is out of date."), box, "error");
    const months = Array.isArray(market.months) ? market.months : [];
    if (months.length) {
      const ordered = months
        .slice()
        .sort((a, b) =>
          String(a.month || "").localeCompare(String(b.month || "")),
        );
      el("h3", t("Цены по месяцам", "Monthly prices"), box);
      summaryRows(
        box,
        ordered.map((point) => ({
          label: date(point.month),
          value: money(point.priceKopecks, currency) || "—",
        })),
      );
    } else {
      el("p", t("Котировок пока нет.", "No prices yet."), box, "muted");
    }
  }

  function forecastBox(
    parent: HTMLElement,
    forecast?: Forecast | null,
    currency?: string,
    showEntries = true,
  ) {
    if (!forecast || typeof forecast !== "object") return;
    const box = el("div", "", parent, "card");
    summaryRows(box, [
      { label: t("Прогноз до", "Forecast through"), value: date(forecast.until) || "—" },
      { label: t("Сумма прогноза", "Forecast total"), value: money(forecast.totalKopecks, currency) || "—" },
      {
        label: t("Резерв в месяц", "Monthly reserve"),
        value: money(forecast.monthlyReserveKopecks, currency) || "—",
      },
      {
        label: t("Неизвестных сумм", "Unknown amounts"),
        value: fmt(summaryValue(forecast, "unknownCount")),
      },
    ]);
    if (forecast.incomplete)
      el(
        "p",
        t("Прогноз неполный: часть работ без сроков или сумм.", "The forecast is incomplete. Some tasks have no due date or cost."),
        box,
        "muted",
      );
    if (showEntries) {
      const entries = Array.isArray(forecast.entries) ? forecast.entries : [];
      if (entries.length) {
        el("h3", t("Ближайшие работы", "Upcoming work"), box);
        for (const entry of entries) {
          row(
            entry.title || t("Работа", "Task"),
            join(
              date(entry.date),
              entry.amountKopecks != null
                ? money(entry.amountKopecks, currency)
                : t("сумма неизвестна", "cost unknown"),
            ),
            join(
              entry.source && t("Источник: ", "Source · ") + entry.source,
              entry.reason && t("Основание: ", "Based on ") + entry.reason,
            ),
            box,
          );
        }
      }
    }
    for (const [key, label] of [
      ["missingTarget", t("Без срока или пробега", "No date or mileage target")],
      ["unscheduled", t("Без расписания", "Unscheduled")],
      ["calendarOnly", t("Только по календарю", "Calendar only")],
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
      join(statusLabel()[x.status ?? ""], date(x.dueDate), km(x.dueOdometerKm)),
      join(
        x.kmRemaining != null && t("Остаток ", "Remaining ") + km(x.kmRemaining),
        x.estimatedDueDate && t("Прогноз ", "Expected ") + date(x.estimatedDueDate),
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
    const currency = typeof d.currency === "string" ? d.currency : undefined;
    el("h1", t("Хронология событий", "Vehicle timeline"));
    el(
      "p",
      join(
        d.year ? String(d.year) + t(" год", "") : "",
        t("событий: ", "events · ") + fmt(d.total ?? initialItems.length),
        initialItems.length && d.offset
          ? t("показаны с ", "starting at ") + fmt(Number(d.offset) + 1)
          : "",
      ),
    );
    if (
      Array.isArray(d.availableYears) &&
      d.availableYears.length &&
      ctx.carId
    ) {
      const nav = el("nav", "", root);
      nav.setAttribute("aria-label", t("Год", "Year"));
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
        t("Выбор года и связи недоступны: в аргументах инструмента не передан carId.", "Year selection and links are unavailable because the request has no carId."),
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
    filterBar.setAttribute("aria-label", t("Тип событий", "Event type"));
    const listHost = el("div", "", root);
    const footer = el("div", "", root);
    const typeLabels: Readonly<Record<string, string>> = {
      event: t("Событие", "Event"),
      expense: t("Расход", "Expense"),
      service: t("Обслуживание", "Maintenance"),
      reading: t("Пробег", "Odometer"),
      issue: t("Неисправность", "Issue"),
      inspection: t("Осмотр", "Inspection"),
      tire_changeover: t("Шины", "Tires"),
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
      if (!shown.length) el("p", t("Событий нет.", "No events."), listHost, "muted");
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
                ? t("Зимние шины", "Winter tires")
                : t("Летние шины", "Summer tires")
              : typeLabels[type] || t("Событие", "Event")),
          box,
        );
        title.style.color = "var(--ink)";
        title.style.fontSize = "16px";
        title.style.margin = "6px 0";
        const meta = join(
          refundLabel(event),
          event.category && categoryLabel(event.category),
          event.amountKopecks != null && money(event.amountKopecks, currency),
          event.odometerKm != null && km(event.odometerKm),
          event.litersMl != null &&
            fmt(Number(event.litersMl) / 1000) + t(" л", " L"),
          event.status && t("статус: ", "status · ") + event.status,
          event.severity && t("важность: ", "severity · ") + event.severity,
          event.itemCount != null && t("пунктов: ", "items · ") + fmt(event.itemCount),
          event.failedCount != null && t("замечаний: ", "findings · ") + fmt(event.failedCount),
        );
        if (meta) el("div", meta, box, "row-meta");
        if (event.comment) el("p", event.comment, box);
        const actions = el("div", "", box, "actions");
        if (ctx.carId && (type === "expense" || type === "service")) {
          const targetId =
            type === "expense" ? (event.expenseId ?? event.id) : event.id;
          button(
            t("Вложения", "Attachments"),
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
            t("Вложения расхода", "Expense attachments"),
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
          t("Показать ещё", "Show more"),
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
                errorMessage(err, t("Не удалось загрузить продолжение.", "Could not load more events.")),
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
            t("Показано ", "Showing ") + fmt(allItems.length) + t(" из ", " of ") + fmt(d.total),
            footer,
            "muted",
          );
      } else if (hasMore) {
        el("p", t("Показана часть событий. Уточните запрос.", "Only some events are shown. Narrow your search."), footer, "muted");
      } else if (d.total != null && allItems.length) {
        el(
          "p",
          t("Показано ", "Showing ") + fmt(allItems.length) + t(" из ", " of ") + fmt(d.total),
          footer,
          "muted",
        );
      }
    }
    const filters = [
      ["all", t("Все", "All")],
      ["expense", t("Расходы", "Expenses")],
      ["service", t("Обслуживание", "Maintenance")],
      ["reading", t("Пробег", "Odometer")],
      ["issue", t("Проблемы", "Issues")],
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
    el("h1", t("Стоимость владения", "Cost of ownership"));
    el(
      "p",
      join(
        periodText(d),
        d.currency,
        d.trackingStartedOn && t("учёт с ", "tracking since ") + date(d.trackingStartedOn),
      ),
    );
    if (d.ownershipCost) {
      renderOwnershipSummary(root, d.ownershipCost, d.currency);
    } else {
      el(
        "p",
        t("Недостаточно данных о пробеге и периоде владения.", "There is not enough mileage and ownership history."),
        root,
        "muted",
      );
    }
    if (d.cashTotalKopecks != null) {
      const box = el("div", "", root, "card");
      el("h3", t("Фактические расходы", "Actual expenses"), box);
      summaryRows(box, [
        { label: t("Сумма", "Total"), value: money(d.cashTotalKopecks, d.currency) || "—" },
        { label: t("Записей", "Entries"), value: fmt(summaryValue(d, "entryCount")) },
      ]);
    }
    if (d.marketChange)
      marketChangeCard(root, d.marketChange, Boolean(d.marketIncluded), d.currency);
    else if ("marketIncluded" in d)
      el("p", t("Рыночная оценка не включена в итог.", "The market valuation is excluded from the total."), root, "muted");
    periodNav(root, "get_ownership_cost", d.period || "all");
  }

  function renderCostPerKm(d: OwnershipPayload) {
    el(
      "h1",
      d.costPerKmKopecks != null
        ? money(d.costPerKmKopecks, d.currency) + t("/км", "/km")
        : t("Стоимость километра", "Cost per kilometer"),
    );
    el(
      "p",
      join(
        periodText(d),
        date(d.from) && date(d.from) + " — " + date(d.through),
        d.days ? dayCount(d.days) : "",
        d.distanceKm != null && km(d.distanceKm),
        d.currency,
      ),
    );
    if (d.costPerKmKopecks == null)
      el(
        "p",
        t("Нужны два показания пробега, чтобы посчитать стоимость километра.", "Two odometer readings are needed to calculate the cost per kilometer."),
        root,
        "muted",
      );
    const box = el("div", "", root, "card");
    summaryRows(box, [
      {
        label: t("Стоимость км", "Cost per km"),
        value:
          d.costPerKmKopecks != null
            ? money(d.costPerKmKopecks, d.currency) + t("/км", "/km")
            : t("нет данных", "no data"),
      },
      {
        label: t("Стоимость дня", "Cost per day"),
        value:
          d.costPerDayKopecks != null
            ? money(d.costPerDayKopecks, d.currency) + t("/день", "/day")
            : "—",
      },
      {
        label: t("Фактические расходы", "Actual expenses"),
        value: money(d.cash?.totalKopecks, d.currency) || "—",
      },
      { label: t("Записей", "Entries"), value: fmt(summaryValue(d.cash, "entryCount")) },
      { label: t("Заправок", "Fill-ups"), value: fmt(summaryValue(d.cash, "fuelCount")) },
      {
        label: t("Литров топлива", "Fuel in liters"),
        value: d.cash?.totalLiters != null ? fmt(d.cash.totalLiters) + t(" л", " L") : "—",
      },
    ]);
    if (d.ownershipCost) renderOwnershipSummary(root, d.ownershipCost, d.currency);
    if (d.marketChange)
      marketChangeCard(root, d.marketChange, Boolean(d.marketIncluded), d.currency);
    periodNav(root, "get_cost_per_km", d.period || "all");
  }

  function renderExpenseForecast(d: ExpenseForecast) {
    el("h1", t("Прогноз расходов", "Expense forecast"));
    el("p", join(date(d.month), d.currency));
    tabs(
      [t("Норма месяца", "Monthly baseline"), t("3 месяца", "3 months"), t("Работы", "Tasks")],
      (key, box) => {
        if (key === t("Норма месяца", "Monthly baseline")) {
          if (!d.monthlyNorm) {
            el(
              "p",
              t("Норма пока не рассчитана: нужно больше завершённых месяцев.", "The baseline needs more complete months of expense history."),
              box,
              "muted",
            );
            return;
          }
          const card = el("div", "", box, "card");
          const total = el("strong", money(d.monthlyNorm.totalKopecks, d.currency), card);
          total.style.color = "var(--blue)";
          summaryRows(card, [
            {
              label: t("Регулярные траты", "Recurring expenses"),
              value: money(d.monthlyNorm.regularKopecks, d.currency) || "—",
            },
            {
              label: t("Резерв", "Reserve"),
              value: money(d.monthlyNorm.reserveKopecks, d.currency) || "—",
            },
            {
              label: t("Разовые траты", "One-off expenses"),
              value: money(d.monthlyNorm.oneOffKopecks, d.currency) || "—",
            },
            {
              label: t("Учтено месяцев", "Months included"),
              value: fmt(summaryValue(d.monthlyNorm, "historyMonths")),
            },
          ]);
          if (d.monthlyNorm.reason)
            el(
              "p",
              t("Причина: ", "Based on ") +
                categoryLabel(d.monthlyNorm.reason.category) +
                " · " +
                money(d.monthlyNorm.reason.totalKopecks, d.currency),
              card,
              "muted",
            );
        } else if (key === t("3 месяца", "3 months")) {
          const months = Array.isArray(d.months) ? d.months : [];
          if (months.length) {
            el("h3", t("Помесячный прогноз", "Monthly forecast"), box);
            bars(
              box,
              months.map((m) => ({
                label: date(m.month),
                text: join(
                  money(m.totalKopecks, d.currency),
                  m.unknownCount ? t("неизвестно: ", "unknown amounts · ") + fmt(m.unknownCount) : "",
                ),
                value: Number(m.totalKopecks) || 0,
              })),
            );
            summaryRows(
              box,
              months.map((m) => ({
                label: date(m.month),
                value: join(
                  t("база ", "baseline ") + (money(m.recurringBaseKopecks, d.currency) || "—"),
                  t("план ", "planned ") + (money(m.plannedKopecks, d.currency) || "—"),
                  t("итого ", "total ") + (money(m.totalKopecks, d.currency) || "—"),
                ),
              })),
            );
          } else {
            el("p", t("Помесячный прогноз недоступен.", "Monthly forecast unavailable."), box, "muted");
          }
          forecastBox(box, d.forecast, d.currency, false);
        } else {
          forecastBox(box, d.forecast, d.currency);
        }
      },
      root,
    );
    if (!d.monthlyNorm && !(d.months || []).length)
      forecastBox(root, d.forecast, d.currency);
  }

  function renderMaintenanceForecast(d: MaintenanceForecast) {
    el("h1", t("Прогноз обслуживания", "Maintenance forecast"));
    el(
      "p",
      join(
        d.odometerUpdatedAt ? km(d.odometerKm) : t("Пробег не указан", "Mileage not recorded"),
        d.asOf && t("на ", "as of ") + date(d.asOf),
        d.currency,
      ),
    );
    summaryRows(el("div", "", root, "card"), [
      { label: t("Просрочено", "Overdue"), value: fmt(summaryValue(d, "overdueCount")) },
      { label: t("Скоро", "Due soon"), value: fmt(summaryValue(d, "dueSoonCount")) },
      { label: t("По плану", "On schedule"), value: fmt(summaryValue(d, "okCount")) },
    ]);
    tabs(
      [t("План ТО", "Maintenance plan"), t("Прогноз", "Forecast")],
      (key, box) => {
        if (key === t("План ТО", "Maintenance plan")) {
          const items = d.items?.items || [];
          if (!items.length) el("p", t("В плане нет работ.", "No tasks in the plan."), box, "muted");
          for (const item of items) maintenanceItemRow(item, box, d.currency);
          if (d.items?.hasMore)
            el("p", t("Показана часть плана. Уточните запрос.", "Only part of the plan is shown. Narrow your search."), box, "muted");
        } else {
          forecastBox(box, d.forecast, d.currency);
        }
      },
      root,
    );
  }

  function renderHealth(d: HealthPayload) {
    const car = d.car || {};
    el("h1", car.name || t("Состояние автомобиля", "Vehicle health"));
    el(
      "p",
      join(
        car.spec,
        car.odometerUpdatedAt ? km(car.odometerKm) : t("Пробег не указан", "Mileage not recorded"),
        car.archivedAt && t("в архиве", "archived"),
      ),
    );
    const box = el("div", "", root, "card");
    summaryRows(box, [
      {
        label: t("Просрочено ТО", "Overdue maintenance"),
        value: fmt(summaryValue(d, "overdueCount")),
      },
      { label: t("Скоро", "Due soon"), value: fmt(summaryValue(d, "dueSoonCount")) },
      { label: t("По плану", "On schedule"), value: fmt(summaryValue(d, "okCount")) },
      {
        label: t("Открытые проблемы", "Open issues"),
        value:
          fmt(summaryValue(d, "openIssueCount")) +
          (summaryValue(d, "highSeverityOpenCount")
            ? t(" · высоких: ", " · high severity · ") + fmt(summaryValue(d, "highSeverityOpenCount"))
            : ""),
      },
      {
        label: t("Решённые проблемы", "Resolved issues"),
        value: fmt(summaryValue(d, "resolvedIssueCount")),
      },
      {
        label: t("Активные гарантии", "Active warranties"),
        value: fmt(summaryValue(d, "activeWarranties")),
      },
      {
        label: t("Истёкшие гарантии", "Expired warranties"),
        value: fmt(summaryValue(d, "expiredWarranties")),
      },
    ]);
    tabs(
      [t("План ТО", "Maintenance plan"), t("Проблемы", "Issues")],
      (key, content) => {
        if (key === t("План ТО", "Maintenance plan")) {
          const items = d.maintenance?.items || [];
          if (!items.length) el("p", t("В плане нет работ.", "No tasks in the plan."), content, "muted");
          for (const item of items)
            maintenanceItemRow(item, content, d.car?.currency);
          if (d.maintenance?.hasMore)
            el("p", t("Показана часть плана. Уточните запрос.", "Only part of the plan is shown. Narrow your search."), content, "muted");
        } else {
          const issues = d.openIssues?.items || [];
          if (!issues.length)
            el("p", t("Открытых проблем нет.", "No open issues."), content, "muted");
          for (const issue of issues) issueRow(issue, content);
          if (d.openIssues?.hasMore)
            el(
              "p",
              t("Показана часть проблем. Уточните запрос.", "Only some issues are shown. Narrow your search."),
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
    el("h1", t("Отчёт к продаже", "Vehicle sale report"));
    el(
      "p",
      join(
        car.name,
        car.spec,
        car.odometerUpdatedAt ? km(car.odometerKm) : "",
        d.asOf && t("на ", "as of ") + date(d.asOf),
        d.currency,
      ),
    );
    periodNav(root, "get_ownership_report", d.period || "all");
    tabs(
      [t("Обзор", "Overview"), t("Расходы", "Expenses"), t("Обслуживание", "Maintenance"), t("Рынок", "Market")],
      (key, box) => {
        if (key === t("Обзор", "Overview")) {
          const card = el("div", "", box, "card");
          summaryRows(card, [
            {
              label: t("Фактические расходы", "Actual expenses"),
              value: money(d.cash?.totalKopecks, d.currency) || "—",
            },
            {
              label: t("Стоимость владения", "Cost of ownership"),
              value: d.ownershipCost
                ? money(d.ownershipCost.totalKopecks, d.currency) || "—"
                : "—",
            },
            {
              label: t("Стоимость км", "Cost per km"),
              value:
                d.ownershipCost?.costPerKmKopecks != null
                  ? money(d.ownershipCost.costPerKmKopecks, d.currency) + t("/км", "/km")
                  : t("нет данных", "no data"),
            },
            {
              label: t("Пробег", "Distance"),
              value:
                km(d.ownershipCost?.distanceKm ?? d.cash?.distanceKm) || "—",
            },
            {
              label: t("Обслуживание", "Maintenance"),
              value:
                t("просрочено ", "overdue ") +
                fmt(summaryValue(d, "overdueCount")) +
                t(" · скоро ", " · due soon ") +
                fmt(summaryValue(d, "dueSoonCount")),
            },
            {
              label: t("Проблемы", "Issues"),
              value: t("открыто ", "open ") + fmt(summaryValue(d, "openIssueCount")),
            },
            {
              label: t("Гарантии", "Warranties"),
              value:
                t("активных ", "active ") +
                fmt(summaryValue(d, "activeWarranties")) +
                t(" · истёкших ", " · expired ") +
                fmt(summaryValue(d, "expiredWarranties")),
            },
          ]);
          if (ctx.carId) {
            const actions = el("div", "", box, "actions");
            button(
              t("Открыть хронологию", "Open timeline"),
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
        } else if (key === t("Расходы", "Expenses")) {
          const card = el("div", "", box, "card");
          el("h3", t("Фактические расходы", "Actual expenses"), card);
          summaryRows(card, [
            { label: t("Сумма", "Total"), value: money(d.cash?.totalKopecks, d.currency) || "—" },
            {
              label: t("Записей", "Entries"),
              value: fmt(summaryValue(d.cash, "entryCount")),
            },
            {
              label: t("Заправок", "Fill-ups"),
              value: fmt(summaryValue(d.cash, "fuelCount")),
            },
            {
              label: t("Визитов в сервис", "Service visits"),
              value: fmt(summaryValue(d.cash, "serviceVisitCount")),
            },
            {
              label: t("Литров топлива", "Fuel in liters"),
              value:
                d.cash?.totalLiters != null ? fmt(d.cash.totalLiters) + t(" л", " L") : "—",
            },
            {
              label: t("Стоимость дня", "Cost per day"),
              value:
                d.cash?.costPerDayKopecks != null
                  ? money(d.cash.costPerDayKopecks, d.currency) + t("/день", "/day")
                  : "—",
            },
          ]);
          renderOwnershipSummary(box, d.ownershipCost, d.currency);
          if (d.marketIncluded && d.depreciation)
            marketChangeCard(box, d.depreciation, true, d.currency);
        } else if (key === t("Обслуживание", "Maintenance")) {
          el("h3", t("Ближайшие работы", "Upcoming work"), box);
          const maintenance = d.maintenance?.items || [];
          if (!maintenance.length) el("p", t("В плане нет работ.", "No tasks in the plan."), box, "muted");
          for (const item of maintenance) maintenanceItemRow(item, box, d.currency);
          if (d.maintenance?.hasMore)
            el("p", t("Показана часть плана.", "Only part of the plan is shown."), box, "muted");
          el("h3", t("Открытые проблемы", "Open issues"), box);
          const issues = d.openIssues?.items || [];
          if (!issues.length) el("p", t("Открытых проблем нет.", "No open issues."), box, "muted");
          for (const issue of issues) issueRow(issue, box);
          if (d.openIssues?.hasMore)
            el("p", t("Показана часть проблем.", "Only some issues are shown."), box, "muted");
          el("h3", t("Последние работы", "Recent work"), box);
          const works = d.recentWorks?.items || [];
          if (!works.length) el("p", t("Работ пока нет.", "No work recorded yet."), box, "muted");
          for (const work of works) {
            const item = row(
              work.title,
              join(
                date(work.doneDate),
                km(work.odometerKm),
                money(work.amountKopecks, d.currency),
              ),
              work.comment || t("Без комментария", "No comment"),
              box,
            );
            if (ctx.carId && Number(work.id) > 0) {
              const actions = el("div", "", item.bodyHost, "actions");
              button(
                t("Вложения", "Attachments"),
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
            el("p", t("Показана часть работ.", "Only some work is shown."), box, "muted");
        } else {
          if (d.depreciation) {
            marketChangeCard(box, d.depreciation, Boolean(d.marketIncluded), d.currency);
          } else {
            el(
              "p",
              depreciationReasonText(d.depreciationReason) ||
                t("Рыночная оценка недоступна.", "Market valuation unavailable."),
              box,
              "muted",
            );
          }
          marketWatchBox(box, d.market, d.currency);
        }
      },
      root,
    );
  }

  function renderCompare(d: Page<ComparedCar> & Period) {
    el("h1", t("Сравнение стоимости владения", "Compare ownership costs"));
    el("p", join(periodText(d), d.currency));
    const items = Array.isArray(d.items) ? d.items : [];
    if (!items.length) {
      el("p", t("Нет доступных автомобилей для сравнения.", "No vehicles available to compare."), root, "muted");
      return;
    }
    bars(
      root,
      items.map((item) => ({
        label: item.car?.name || t("Автомобиль", "Vehicle"),
        text: money(item.ownershipCost?.totalKopecks, item.car?.currency ?? d.currency) || t("нет данных", "no data"),
        value: Number(item.ownershipCost?.totalKopecks) || 0,
      })),
    );
    for (const item of items) {
      const car = item.car || {};
      const cost = item.ownershipCost;
      const box = el("div", "", root, "card");
      const title = el("strong", car.name || t("Автомобиль", "Vehicle"), box);
      title.style.color = "var(--ink)";
      el(
        "p",
        join(
          car.spec,
          car.odometerKm != null && km(car.odometerKm),
          car.archivedAt && t("в архиве", "archived"),
        ),
        box,
      );
      if (cost) {
        summaryRows(box, [
          {
            label: t("Стоимость владения", "Cost of ownership"),
            value: money(cost.totalKopecks, car.currency ?? d.currency) || "—",
          },
          {
            label: t("Стоимость км", "Cost per km"),
            value:
              cost.costPerKmKopecks != null
                ? money(cost.costPerKmKopecks, car.currency ?? d.currency) + t("/км", "/km")
                : t("нет данных", "no data"),
          },
          {
            label: t("Текущие расходы", "Running costs"),
            value: money(cost.runningKopecks, car.currency ?? d.currency) || "—",
          },
          {
            label: t("Начислено за период", "Accrued this period"),
            value: money(cost.maintenanceKopecks, car.currency ?? d.currency) || "—",
          },
        ]);
      } else {
        el("p", t("Недостаточно данных о пробеге и периоде.", "There is not enough mileage and date information."), box, "muted");
      }
      if (item.marketChange)
        marketChangeCard(box, item.marketChange, Boolean(item.marketIncluded), car.currency ?? d.currency);
    }
    if (d.hasMore)
      el("p", t("Показана часть автомобилей. Уточните запрос.", "Only some vehicles are shown. Narrow your search."), root, "muted");
  }

  function renderDepreciation(d: DepreciationPayload) {
    el("h1", t("Амортизация", "Depreciation"));
    el(
      "p",
      join(
        periodText(d),
        date(d.from) && date(d.from) + " — " + date(d.through),
        d.days ? dayCount(d.days) : "",
        d.distanceKm != null && km(d.distanceKm),
        d.currency,
      ),
    );
    if (d.depreciation) marketChangeCard(root, d.depreciation, false, d.currency);
    else
      el(
        "p",
        depreciationReasonText(d.reason) || t("Рыночная оценка недоступна.", "Market valuation unavailable."),
        root,
        "muted",
      );
    marketWatchBox(root, d.market, d.currency);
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
