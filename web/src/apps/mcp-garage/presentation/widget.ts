import { ViewRegistry, view } from "../application/view-registry";
import { t } from "../domain/locale";
import type {
  ViewActions,
  ViewContext,
  WidgetSurface,
} from "../domain/ports";
import { isRecord } from "../domain/types";
import type { PassportPayload } from "../domain/types";
import { button, clear, el } from "../infrastructure/dom";
import { createAnalyticsAndOwnershipViews } from "./views/analytics-and-ownership";
import { createCarAndPassportViews } from "./views/car-and-passport";
import { createExpenseAndServiceViews } from "./views/expenses-and-service";
import { createGenericViews } from "./views/generic";
import { createImportViews } from "./views/import";
import { createOdometerViews } from "./views/odometer";

export function createWidgetSurface(
  root: HTMLElement,
  toast: HTMLElement,
  carChip: HTMLElement,
): WidgetSurface {
  return {
    isEditing: () => Boolean(root.querySelector("form, .confirm, input:checked")),
    setLanguage(language) {
      document.documentElement.lang = language;
      if (!root.childElementCount) root.textContent = t("Загружаем данные…", "Loading…");
    },
    setTheme(mode) {
      document.documentElement.style.colorScheme = mode;
    },
    setCar(carId) {
      carChip.hidden = !carId;
      carChip.textContent = carId ? t("Машина #", "Car #") + carId : "";
    },
    setToast(text, kind) {
      clear(toast);
      if (text) el("p", text, toast, kind || "muted");
    },
    clearView() {
      clear(root);
    },
    focusHeading() {
      const heading = root.querySelector<HTMLElement>("h1, h2") ?? root;
      heading.tabIndex = -1;
      heading.focus();
    },
    rememberView() {
      const language = document.documentElement.lang;
      const content = Array.from(root.childNodes);
      return () => {
        if (language !== document.documentElement.lang) return false;
        root.replaceChildren(...content);
        return true;
      };
    },
    showBack(onBack) {
      const bar = el("div", "", root, "back");
      button(t("← Назад", "← Back"), bar, onBack, "ghost");
    },
  };
}

export function createWidgetViews(root: HTMLElement, actions: ViewActions) {
  const ctx: ViewContext<HTMLElement> = {
    ...actions,
    root,
    get carId() {
      return actions.carId;
    },
    get toolName() {
      return actions.toolName;
    },
  };
  const generic = createGenericViews(ctx);
  const odometer = createOdometerViews(ctx);
  const cars = createCarAndPassportViews(
    ctx,
    odometer.mountOdometerAction,
    generic.renderGenericExtras,
  );
  const service = createExpenseAndServiceViews(
    ctx,
    cars.renderAttachments,
    odometer.renderOdometerHistory,
  );
  const analytics = createAnalyticsAndOwnershipViews(ctx);
  const imports = createImportViews(ctx);

  return new ViewRegistry(
    [
      view((d) => Boolean(d.byCategory), analytics.renderAnalytics),
      view(
        (d) =>
          Boolean(
            d.car &&
              ("openIssueCount" in d || "activeWarranties" in d) &&
              !d.recentWorks &&
              !("cash" in d),
          ),
        analytics.renderHealth,
      ),
      view(
        (d) =>
          Boolean(
            d.maintenance && d.openIssues && !("car" in d) && !("cash" in d),
          ),
        service.renderServiceVisit,
      ),
      view(
        (d) => Boolean(d.passport),
        ({ passport }: { passport: PassportPayload }) =>
          cars.renderPassport(passport),
      ),
      view(
        (d) =>
          (typeof d.vin === "string" ||
            (Array.isArray(d.items) &&
              d.items.some(
                (item: unknown) =>
                  isRecord(item) && "key" in item && "value" in item,
              ))) &&
          !d.byCategory &&
          !d.maintenance,
        cars.renderPassport,
      ),
      view(
        (d) =>
          Array.isArray(d.rows) &&
          ("importId" in d || "status" in d || "total" in d),
        imports.renderImport,
      ),
      view(
        (d, tool) =>
          (Array.isArray(d.items) &&
            d.items.some(
              (item: unknown) =>
                isRecord(item) &&
                ("originalName" in item ||
                  ("contentType" in item && "sizeBytes" in item)),
            )) ||
          (tool === "get_attachments" &&
            (Array.isArray(d.items) || Array.isArray(d.attachments))),
        cars.renderAttachments,
      ),
      view(
        (d) => Boolean(d.recordType) && Array.isArray(d.items),
        cars.renderRecordHistory,
      ),
      view(
        (d) => Boolean(d.recentWorks && d.cash && "ownershipCost" in d),
        analytics.renderReport,
      ),
      view(
        (d) =>
          Array.isArray(d.items) &&
          Boolean(
            "hasMore" in d &&
              d.period &&
              !d.cash &&
              !d.year &&
              !("odometerKm" in d),
          ),
        analytics.renderCompare,
      ),
      view(
        (d) =>
          Array.isArray(d.items) &&
          ("availableYears" in d ||
            ("year" in d && "offset" in d && "total" in d && "hasMore" in d)),
        analytics.renderTimeline,
      ),
      view(
        (d) => "depreciation" in d && !d.recentWorks,
        analytics.renderDepreciation,
      ),
      view(
        (d) => Boolean(d.cash && d.ownershipCost && "costPerKmKopecks" in d),
        analytics.renderCostPerKm,
      ),
      view(
        (d) => Boolean(d.forecast) && Array.isArray(d.months),
        analytics.renderExpenseForecast,
      ),
      view(
        (d) => Boolean(d.forecast && d.items && "overdueCount" in d),
        analytics.renderMaintenanceForecast,
      ),
      view(
        (d) =>
          Boolean(
            (d.ownershipCost || "cashTotalKopecks" in d) &&
              !d.byCategory &&
              !d.name,
          ),
        analytics.renderOwnershipCost,
      ),
      view(
        (d) =>
          Array.isArray(d.items) &&
          d.items.length > 0 &&
          d.items.every(
            (item: unknown) =>
              isRecord(item) &&
              "recordedDate" in item &&
              "odometerKm" in item &&
              !("title" in item),
          ),
        odometer.renderOdometerHistory,
      ),
      view((d) => Array.isArray(d.items), service.renderItems),
      view((d) => Boolean(d.name), cars.renderCar),
    ],
    generic.renderGeneric,
    generic.renderUnavailable,
    generic.renderHostError,
  );
}
