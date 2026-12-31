import { language, locale, t } from '../lib/i18n.ts';
import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import { useQuery } from "@tanstack/react-query";
import type { AIModelMetricRow, ProductAnalyticsFilters, ProductAnalyticsResponse, ProductAnalyticsSegment, ProductAnalyticsSource } from "@shared/types";
import { api, getErrorMessage } from "../lib/api.ts";
import { daysBetweenIsoDates, formatDateRu } from "../lib/date.ts";
import { queryKeys } from "../lib/queries.ts";
import { Icon } from "../ui/Icon.tsx";
import "./ProductAnalytics.css";

const noteClass = "analytics-note wrap-anywhere text-secondary text-[length:var(--text-meta)] leading-[1.5]";
const sectionClass = "analytics-section grid min-w-0 gap-3";
const funnelClass = "analytics-funnel m-0 grid list-none gap-4 p-0";
const funnelLabel = "analytics-funnel-label flex items-baseline justify-between gap-3 text-[length:var(--text-label)]";
const trackClass = "analytics-track h-2 overflow-hidden rounded-[3px] bg-group";
const retentionClass = "analytics-retention grid grid-cols-3 text-center";
const retentionValue = "analytics-retention-value block py-[6px] wrap-anywhere text-title font-[number:var(--weight-bold)] tracking-[-.03em]";
const detailsClass = "analytics-details min-w-0 text-secondary text-[length:var(--text-meta)]";
const scrollClass = "analytics-table-scroll max-h-[380px] overflow-auto [border:1px_solid_var(--line-strong)] rounded-(--radius-xs)";
const tableClass = "analytics-table w-full border-collapse whitespace-nowrap text-[length:var(--text-caption)]";

const DAY = 86_400_000;
const funnelLabels: Record<string, string> = {
  registered: t("ProductAnalytics.accountsInTheSelectedGroup"),
  first_action: t("ProductAnalytics.meaningfulAction"),
  repeat_action: t("ProductAnalytics.repeatActionOnAnotherDay"),
};
const onboardingLabels: Record<string, string> = {
  welcome: t("ProductAnalytics.welcome"),
  car_profile: t("ProductAnalytics.carProfile"),
  aha_prompt: t("ProductAnalytics.chooseAFirstStep"),
  first_action: t("ProductAnalytics.firstAction"),
};
const firstStepLabels: Record<string, string> = {
  receipt: t("ProductAnalytics.receiptPhoto"),
  last_order: t("ProductAnalytics.workOrder"),
  bank: t("ProductAnalytics.bankStatement"),
  manual: t("ProductAnalytics.manualEntry"),
};
const firstChannelLabels: Record<string, string> = {
  telegram_first: t("ProductAnalytics.firstSignedInThroughTelegram"),
  web_first: t("ProductAnalytics.firstSignedInOnTheWebsite"),
  other_first: t("ProductAnalytics.otherFirstChannel"),
};
const number = new Intl.NumberFormat(locale);
const decimal = new Intl.NumberFormat(locale, { maximumFractionDigits: 1 });
const channels: [ProductAnalyticsSource, string][] = [
  ["all", t("ProductAnalytics.allChannels")], ["web", t("ProductAnalytics.website")], ["miniapp", "Telegram Mini App"], ["telegram", t("ProductAnalytics.telegramBot")],
  ["mcp", "MCP"], ["automation", t("ProductAnalytics.automations")], ["unknown", t("ProductAnalytics.unknown")],
];
const segments: [ProductAnalyticsSegment, string][] = [
  ["all", t("ProductAnalytics.allUsers")], ["new", t("ProductAnalytics.newDuringThePeriod")], ["returning", t("ProductAnalytics.registeredEarlier")],
];
type ChartMetric = "activeUsers" | "newUsers" | "actions";
const chartMetrics: [ChartMetric, string][] = [
  ["activeUsers", t("ProductAnalytics.active")],
  ["newUsers", t("ProductAnalytics.new")],
  ["actions", t("ProductAnalytics.actions")],
];

function utcToday() { return new Date().toISOString().slice(0, 10); }
function range(days: number) {
  const to = utcToday();
  return { from: new Date(Date.parse(to) - (days - 1) * DAY).toISOString().slice(0, 10), to };
}
function defaultProductAnalyticsFilters(): ProductAnalyticsFilters {
  return { ...range(30), source: "all", segment: "all" };
}
const reportDate = new Intl.DateTimeFormat(locale, { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });

function date(value: string) {
  return language === "en" ? reportDate.format(new Date(value)) : formatDateRu(value, 0);
}
function percent(value: number | null) { return value === null ? "—" : `${decimal.format(value)}%`; }

export function ProductAnalytics({ userId, enabled }: { userId: number; enabled: boolean }) {
  const [filters, setFilters] = useState<ProductAnalyticsFilters>(defaultProductAnalyticsFilters);
  const [draft, setDraft] = useState(filters);
  const [lastReport, setLastReport] = useState<ProductAnalyticsResponse>();
  const [validation, setValidation] = useState("");
  const [filtersOpen, setFiltersOpen] = useState(() =>
    typeof window !== "undefined" && typeof window.matchMedia === "function"
      ? !window.matchMedia("(max-width: 600px)").matches
      : true,
  );
  const helpId = useId();
  const filtersPanelId = useId();
  const query = useQuery({
    queryKey: [...queryKeys.admin(userId), "analytics", filters],
    queryFn: ({ signal }) => api.productAnalytics(filters, signal),
    enabled,
    gcTime: 0,
    retry: false,
    networkMode: "always",
  });
  useEffect(() => {
    if (query.data) setLastReport(query.data);
  }, [query.data]);
  const report = query.data ?? lastReport;

  const dirty = Object.keys(filters).some((key) => draft[key as keyof ProductAnalyticsFilters] !== filters[key as keyof ProductAnalyticsFilters]);
  const activePreset = [7, 30, 90].find((days) => {
    const preset = range(days);
    return filters.from === preset.from && filters.to === preset.to;
  });

  const summaryParts: string[] = [];
  if (filters.source !== "all") summaryParts.push(channels.find(([key]) => key === filters.source)?.[1] ?? "");
  if (filters.segment !== "all") summaryParts.push(segments.find(([key]) => key === filters.segment)?.[1] ?? "");
  if (activePreset === undefined) summaryParts.push(`${formatDateRu(filters.from)} — ${formatDateRu(filters.to)}`);
  const filterSummary = summaryParts.filter(Boolean).join(" · ");

  function applyPreset(days: number) {
    const dates = range(days);
    setDraft(current => ({ ...current, ...dates }));
    setFilters(current => ({ ...current, ...dates }));
    setValidation("");
  }

  function apply(event: FormEvent) {
    event.preventDefault();
    if (!enabled || query.isFetching) return;
    const days = daysBetweenIsoDates(draft.from, draft.to);
    if (days === null || days < 0 || days > 89 || draft.from < "2000-01-01" || draft.to > utcToday()) {
      setFiltersOpen(true);
      setValidation(t("ProductAnalytics.selectAPeriodOf1To90Days"));
      return;
    }
    setValidation("");
    setFilters({ ...draft });
  }

  return (
    <section className="product-analytics @container grid grid-cols-1 min-w-0 gap-[18px]" aria-label={t("ProductAnalytics.productAnalytics")}>
      <form className="analytics-filters grid grid-cols-2 gap-[10px]" onSubmit={apply} aria-label={t("ProductAnalytics.analyticsFilters")}>
        <div className="analytics-presets flex gap-2" role="group" aria-label={t("ProductAnalytics.dateRangePresets")}>
          {[7, 30, 90].map((days) => (
            <button
              type="button"
              className="admin-action"
              key={days}
              disabled={!enabled}
              aria-pressed={activePreset === days}
              onClick={() => applyPreset(days)}
            >
              {days} {t("ProductAnalytics.days")}
            </button>
          ))}
        </div>
        <button
          type="button"
          className="analytics-filters-toggle analytics-wide flex appearance-none items-center justify-between gap-2 min-h-[44px] py-2 px-3 [border:1px_solid_var(--line-strong)] rounded-(--radius-xs) bg-panel text-content [font-family:inherit] leading-[inherit] text-[length:var(--text-label)] font-[number:var(--fw-semibold)] cursor-pointer text-left"
          aria-expanded={filtersOpen}
          aria-controls={filtersPanelId}
          onClick={() => setFiltersOpen((open) => !open)}
        >
          <span>{t("ProductAnalytics.filters")}</span>
          {filterSummary && <span className="analytics-filters-summary ml-auto truncate text-content text-[length:var(--text-meta)] font-[number:var(--fw-medium)]">{filterSummary}</span>}
          <span className="analytics-chevron" aria-hidden="true"><Icon name="next" size={12} weight="bold" /></span>
        </button>
        <div id={filtersPanelId} className="analytics-filters-panel analytics-wide" hidden={!filtersOpen}>
          <label>{t("ProductAnalytics.from")}<input type="date" required value={draft.from} min="2000-01-01" max={draft.to || utcToday()}
            onChange={(event) => setDraft({ ...draft, from: event.target.value })} /></label>
          <label>{t("ProductAnalytics.to")}<input type="date" required value={draft.to} min={draft.from || "2000-01-01"} max={utcToday()}
            onChange={(event) => setDraft({ ...draft, to: event.target.value })} /></label>
          <label>{t("ProductAnalytics.channel")}<select aria-label={t("ProductAnalytics.channel")} value={draft.source} onChange={(event) => setDraft({ ...draft, source: event.target.value as ProductAnalyticsSource })}>
            {channels.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
          </select></label>
          <label>{t("ProductAnalytics.users")}<select aria-label={t("ProductAnalytics.users")} value={draft.segment} onChange={(event) => setDraft({ ...draft, segment: event.target.value as ProductAnalyticsSegment })}>
            {segments.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
          </select></label>
          <p id={helpId} className={`${noteClass} analytics-wide`}>{t("ProductAnalytics.upTo90DaysAllDatesAreIn")}</p>
          {validation && <p className="sheet-error-box analytics-wide" role="alert">{validation}</p>}
          <button type="submit" className="admin-action analytics-wide" disabled={!enabled || query.isFetching} aria-describedby={helpId}>
            {query.isFetching ? t("ProductAnalytics.loading") : t("ProductAnalytics.apply")}
          </button>
          {dirty && <p className={`${noteClass} analytics-wide`} role="status">{t("ProductAnalytics.filtersChangedSelectApply")}</p>}
        </div>
      </form>
      {query.error && enabled && (
        <div className="sheet-error-box" role="alert">
          <span>{getErrorMessage(query.error)}{report && t("ProductAnalytics.showingThePreviousReport")}</span>
          <button type="button" className="sheet-retry-btn min-h-tap min-w-tap shrink-0" disabled={query.isFetching} onClick={() => void query.refetch()}>{t("ProductAnalytics.retry")}</button>
        </div>
      )}
      {query.isFetching && !query.data && <p className="admin-empty" role="status">{t("ProductAnalytics.loadingAnalytics")}</p>}
      {report && <AnalyticsReport data={report} fetching={query.isFetching} />}
    </section>
  );
}

function Metric({ label, current, previous, rate, note, comparable }: {
  label: string; current: number | null; previous: number | null; rate?: boolean; note?: string; comparable: boolean;
}) {
  const format = (value: number | null) => value === null ? "—" : rate ? percent(value) : number.format(value);
  const delta = current === null || previous === null || !comparable ? null : current - previous;
  return <div className="analytics-metric grid min-w-0 content-start gap-[5px] p-3 bg-panel">
    <dt className="min-h-[2.8em] text-secondary text-[length:var(--text-meta)] leading-[1.4]">{label}</dt>
    <dd className="grid content-start gap-[5px]">
      <strong className="analytics-metric-value tnum wrap-anywhere text-[length:var(--text-heading)] font-[number:var(--weight-bold)] leading-[1.2] tracking-[-.04em]">{format(current)}</strong>
      <p className={noteClass}>{t("ProductAnalytics.previous")} {format(previous)}{delta !== null && <> · {delta > 0 ? "+" : ""}{decimal.format(delta)}{rate ? t("ProductAnalytics.pp") : ""}</>}</p>
      {note && <p className={noteClass}>{note}</p>}
    </dd>
  </div>;
}

function AnalyticsReport({ data, fetching }: { data: ProductAnalyticsResponse; fetching: boolean }) {
  const start = new Date(data.coverageStartedAt).toISOString().slice(0, 10);
  const incomplete = Date.parse(data.coverageStartedAt) > Date.parse(data.previousFrom);
  const todayIncluded = data.to === utcToday();
  const comparable = !incomplete && !todayIncluded;
  const titleId = useId();
  return <div className="analytics-report grid grid-cols-1 min-w-0 gap-[18px] data-[fetching=true]:opacity-60" aria-labelledby={titleId} aria-busy={fetching || undefined} data-fetching={fetching || undefined}>
    <div className="analytics-report-heading grid gap-[5px]">
      <h3 id={titleId}>{date(data.from)} — {date(data.to)}</h3>
      <p className={noteClass}>{t("ProductAnalytics.comparison")} {date(data.previousFrom)} — {date(data.previousTo)}</p>
      <p className={noteClass}>{channels.find(([key]) => key === data.source)?.[1]} · {segments.find(([key]) => key === data.segment)?.[1]}</p>
    </div>
    <p className="analytics-notice p-3 bg-(--accent-soft) text-secondary rounded-(--radius-sm) text-[length:var(--text-meta)] leading-[1.5]">
      {t("ProductAnalytics.activityTrackingStartedOn")} {date(start)} {t("ProductAnalytics.utc")}
      {incomplete && t("ProductAnalytics.onlyRegistrationsAreAvailableForEarlierDates")}
      {todayIncluded && t("ProductAnalytics.todayIsStillInProgress")}
      {!comparable && t("ProductAnalytics.changesFromThePreviousPeriodAreHiddenBecause")}
    </p>
    {data.current.activeUsers === 0 && <p className={noteClass} role="status">{t("ProductAnalytics.noActivityWasRecordedForThisGroupAnd")}</p>}
    <dl className="analytics-metrics grid grid-cols-2 gap-px overflow-hidden [border:1px_solid_var(--line-strong)] rounded-(--control-radius) bg-(--line-strong)">
      <Metric label={t("ProductAnalytics.activeUsers")} current={data.current.activeUsers} previous={data.previous.activeUsers} comparable={comparable} />
      <Metric label={t("ProductAnalytics.newUsers")} current={data.current.newUsers} previous={data.previous.newUsers} comparable={comparable} />
      <Metric label={t("ProductAnalytics.meaningfulActions")} current={data.current.actions} previous={data.previous.actions} comparable={comparable}
        note={t("ProductAnalytics.usersWhoLoggedARecordValue", { value: number.format(data.current.contributingUsers) })} />
      <Metric label={t("ProductAnalytics.conversionToAMeaningfulAction")} current={data.current.activationRate} previous={data.previous.activationRate} rate comparable={comparable} />
    </dl>
    {data.aiModels && data.aiModels.length > 0 && <AIModelMetrics rows={data.aiModels} />}
    <section className={sectionClass} aria-label={t("ProductAnalytics.dailyActivity")}>
      <h3>{t("ProductAnalytics.dailyActivity")}</h3>
      <DailyActivity key={`${data.from}:${data.to}:${data.source}:${data.segment}`} days={data.daily} />
    </section>
    <section className={sectionClass} aria-label={t("ProductAnalytics.usageFunnel")}>
      <h3>{t("ProductAnalytics.usageFunnel")}</h3>
      {data.activationWithinFiveMinutes && data.segment !== "returning" && (
        <p className={noteClass}>
          {t("ProductAnalytics.meaningfulActionWithin5MinutesOfAccountCreation")} <strong>{percent(data.activationWithinFiveMinutes.rate)}</strong>
          {" · "}{number.format(data.activationWithinFiveMinutes.activatedUsers)} {t("ProductAnalytics.of")} {number.format(data.activationWithinFiveMinutes.eligibleUsers)} {t("ProductAnalytics.newUsersWithFiveFullMinutesOfObservation")}
        </p>
      )}
      <p className={noteClass}>{t("ProductAnalytics.usersInTheSelectedGroupMeaningfulActionAction")}</p>
      <ol className={funnelClass}>
        {data.funnel.map((step, index) => {
          const first = data.funnel[0]?.users ?? 0;
          const previous = data.funnel[index - 1]?.users;
          return <li key={step.key}>
            <div className={funnelLabel}><span>{funnelLabels[step.key] ?? step.label}</span><strong className="tnum">{number.format(step.users)}</strong></div>
            <div className={trackClass} aria-hidden="true"><span style={{ width: `${first ? step.users / first * 100 : 0}%` }} /></div>
            {index > 0 && <p className={noteClass}>{percent(step.conversionRate)} {t("ProductAnalytics.ofThePreviousStep")}{previous !== undefined && t("ProductAnalytics.didNotContinueValue", { value: number.format(previous - step.users) })}</p>}
          </li>;
        })}
      </ol>
    </section>
    {(data.onboardingFunnel || data.ahaPaths || data.interfaceTour) && (
      <section className={sectionClass} aria-label={t("ProductAnalytics.firstSignInStepsAndDropOff")}>
        <h3>{t("ProductAnalytics.firstSignInStepsAndDropOff")}</h3>
        <p className={noteClass}>{t("ProductAnalytics.seeHowManyUsersReachedCompletedOrSkipped")}</p>
        {data.onboardingFunnel && data.onboardingFunnel.length > 0 ? (
          <ol className={funnelClass}>
            {data.onboardingFunnel.map((step) => {
              const first = data.onboardingFunnel[0]?.users ?? 0;
              return <li key={step.step}>
                <div className={funnelLabel}>
                  <span>{onboardingLabels[step.step] ?? step.label}</span>
                  <strong className="tnum">{number.format(step.users)}</strong>
                </div>
                <div className={trackClass} aria-hidden="true">
                  <span style={{ width: `${first ? Math.min(100, step.users / first * 100) : 0}%` }} />
                </div>
                <p className={`${noteClass} tnum`}>
                  {t("ProductAnalytics.conversion")} {percent(step.conversionRate)} {t("ProductAnalytics.skipped")} {number.format(step.skippedUsers)} {t("ProductAnalytics.left")} {number.format(step.abandonedUsers)} {t("ProductAnalytics.dropOff")} {percent(step.dropoffRate)}
                </p>
              </li>;
            })}
          </ol>
        ) : (
          <p className={noteClass}>{t("ProductAnalytics.noFirstSignInEventsForThisPeriod")}</p>
        )}

        {data.ahaPaths && (
          <div className="analytics-subsection grid gap-[10px] pt-3 [border-top:1px_solid_var(--line-strong)]">
            <h4>{t("ProductAnalytics.firstStepSelected")}</h4>
            {data.ahaPaths.length > 0 ? (
              (() => {
                const maxPathUsers = Math.max(0, ...data.ahaPaths.map((path) => path.users));
                return (
                  <ol className={`${funnelClass} analytics-aha-paths`}>
                    {data.ahaPaths.map((path) => (
                      <li key={path.key}>
                        <div className={funnelLabel}>
                          <span>{firstStepLabels[path.key] ?? path.label}</span>
                          <strong className="tnum">{number.format(path.users)}</strong>
                        </div>
                        <div className={trackClass} aria-hidden="true">
                          <span style={{ width: `${maxPathUsers ? path.users / maxPathUsers * 100 : 0}%` }} />
                        </div>
                      </li>
                    ))}
                  </ol>
                );
              })()
            ) : (
              <p className={noteClass}>{t("ProductAnalytics.noOneSelectedAFirstStepDuringThis")}</p>
            )}
          </div>
        )}

        {data.interfaceTour && (
          <div className="analytics-subsection grid gap-[10px] pt-3 [border-top:1px_solid_var(--line-strong)]">
            <h4>{t("ProductAnalytics.interfaceTour")}</h4>
            <dl className={`${retentionClass} analytics-tour-stats`}>
              <div>
                <dt>{t("ProductAnalytics.viewed")}</dt>
                <dd><strong className={`${retentionValue} tnum`}>{number.format(data.interfaceTour.viewedUsers)}</strong></dd>
              </div>
              <div>
                <dt>{t("ProductAnalytics.completed")}</dt>
                <dd><strong className={`${retentionValue} tnum`}>{number.format(data.interfaceTour.completedUsers)}</strong></dd>
              </div>
              <div>
                <dt>{t("ProductAnalytics.closed")}</dt>
                <dd><strong className={`${retentionValue} tnum`}>{number.format(data.interfaceTour.dismissedUsers)}</strong></dd>
              </div>
            </dl>
          </div>
        )}
      </section>
    )}
    <section className={sectionClass} aria-label={t("ProductAnalytics.userRetention")}>
      <h3>{t("ProductAnalytics.d1D7D30Retention")}</h3>
      <p className={noteClass}>{t("ProductAnalytics.percentageOfNewUsersActiveExactly17")}</p>
      <dl className={retentionClass}>
        {data.retention.map((item) => <div key={item.day}>
          <dt>D{item.day}</dt><dd><strong className={`${retentionValue} tnum`}>{percent(item.rate)}</strong>
            <p className={noteClass}>{item.eligibleUsers ? t("ProductAnalytics.valueOfValue2", { value: number.format(item.returnedUsers), value2: number.format(item.eligibleUsers) }) : t("ProductAnalytics.noDataYet")}</p>
          </dd>
        </div>)}
      </dl>
      {data.cohorts.length > 0 ? <details className={detailsClass}>
        <summary>{t("ProductAnalytics.cohortsByRegistrationDate")}</summary>
        <div className={scrollClass} role="region" aria-label={t("ProductAnalytics.cohortRetentionTable")} tabIndex={0}>
          <table className={`${tableClass} tnum`}>
            <caption className="sr-only">{t("ProductAnalytics.retentionByRegistrationDateADashMeansThe")}</caption>
            <thead><tr><th scope="col">{t("ProductAnalytics.date")}</th><th scope="col">{t("ProductAnalytics.people")}</th><th scope="col">D1</th><th scope="col">D7</th><th scope="col">D30</th></tr></thead>
            <tbody>{data.cohorts.map((cohort) => <tr key={cohort.date}>
              <th scope="row"><time dateTime={cohort.date} title={date(cohort.date)}>{formatDateRu(cohort.date)}</time></th>
              <td>{number.format(cohort.users)}</td><td>{percent(cohort.d1)}</td><td>{percent(cohort.d7)}</td><td>{percent(cohort.d30)}</td>
            </tr>)}</tbody>
          </table>
        </div>
      </details> : (
        <p className={noteClass}>
          {data.segment === "returning"
            ? t("ProductAnalytics.registrationDateCohortsAreUnavailableForTheRegistered")
            : t("ProductAnalytics.noEligibleRegistrationsYetRetentionWillAppearAs")}
        </p>
      )}
      <p className={noteClass}>{t("ProductAnalytics.aDashMeansThereIsInsufficientDataTo")}</p>
    </section>
    <section className={sectionClass} aria-label={t("ProductAnalytics.meaningfulActionRetention")}>
      <h3>{t("ProductAnalytics.meaningfulActionRetention")}</h3>
      <p className={noteClass}>{t("ProductAnalytics.percentageOfPeopleWhoTookAMeaningfulAction")}</p>
      <dl className={`${retentionClass} analytics-retention-pair`}>
        {data.usefulRetention.map((item) => <div key={item.day}>
          <dt>D{item.day}</dt><dd><strong className={`${retentionValue} tnum`}>{percent(item.rate)}</strong>
            <p className={noteClass}>{item.eligibleUsers ? t("ProductAnalytics.valueOfValue2", { value: number.format(item.returnedUsers), value2: number.format(item.eligibleUsers) }) : t("ProductAnalytics.noDataYet")}</p>
          </dd>
        </div>)}
      </dl>
    </section>
    <section className={sectionClass} aria-label={t("ProductAnalytics.activationByFirstChannel")}>
      <h3>{t("ProductAnalytics.activationByFirstChannel")}</h3>
      <p className={noteClass}>{t("ProductAnalytics.basedOnTheFirstObservedVisitTheBot")}</p>
      <ol className={funnelClass}>
        {data.channelActivation.map((item) => <li key={item.key}>
          <div className={funnelLabel}>
            <span>{firstChannelLabels[item.key] ?? item.label}</span>
            <strong className="tnum">{percent(item.activationRate)}</strong>
          </div>
          <p className={`${noteClass} tnum`}>{item.users ? t("ProductAnalytics.valueOfValue2TookAMeaningfulAction", { value: number.format(item.activatedUsers), value2: number.format(item.users) }) : t("ProductAnalytics.noFirstVisitObservedYet")}</p>
        </li>)}
      </ol>
    </section>
    <section className={sectionClass} aria-label={t("ProductAnalytics.estimateReviews")}>
      <h3>{t("ProductAnalytics.estimateReviews")}</h3>
      <p className={noteClass}>{t("ProductAnalytics.repeatingTheSameReviewSessionCountsOnceA")}</p>
      {data.estimateReviews.started > 0 && <p className={noteClass}>{t("ProductAnalytics.estimateFunnel", {
        started: number.format(data.estimateReviews.started),
        checked: number.format(data.estimateReviews.checked),
        shown: number.format(data.estimateReviews.reportsShown),
        saved: number.format(data.estimateReviews.savesConfirmed),
      })}</p>}
      <dl className={retentionClass}>
        <div>
          <dt>{t("ProductAnalytics.reviews")}</dt>
          <dd><strong className={`${retentionValue} tnum`}>{number.format(data.estimateReviews.reviews)}</strong></dd>
        </div>
        <div>
          <dt>{t("ProductAnalytics.people")}</dt>
          <dd><strong className={`${retentionValue} tnum`}>{number.format(data.estimateReviews.reviewers)}</strong></dd>
        </div>
        <div>
          <dt>{t("ProductAnalytics.returnedToReviewAgain")}</dt>
          <dd><strong className={`${retentionValue} tnum`}>{percent(data.estimateReviews.repeatRate)}</strong>
            <p className={noteClass}>{data.estimateReviews.reviewers ? t("ProductAnalytics.valueOfValue2", { value: number.format(data.estimateReviews.repeatReviewers), value2: number.format(data.estimateReviews.reviewers) }) : t("ProductAnalytics.noDataYet")}</p>
          </dd>
        </div>
      </dl>
    </section>
    <details className={`${detailsClass} analytics-method`}>
      <summary>{t("ProductAnalytics.howMetricsAreCalculated")}</summary>
      <p>{t("ProductAnalytics.activityIsRecordedOnSignInSessionRefresh")}</p>
      <p>{t("ProductAnalytics.aMeaningfulActionIsASavedExpenseMaintenance")}</p>
      <p>{t("ProductAnalytics.conversionIsTheShareOfTheSelectedGroup")}</p>
      <p>{t("ProductAnalytics.channelFiltersIncludeUsersWhoWereActiveIn")}</p>
      <p>{t("ProductAnalytics.meaningfulActionRetentionCountsSavedActionsTheFirst")}</p>
      <p>{t("ProductAnalytics.analyticsDoesNotCalculateRevenueBecauseConfirmedSubscription")}</p>
    </details>
  </div>;
}

const aiFeatureLabels: Record<string, string> = {
  voice_transcribe: t("ProductAnalytics.speechTranscription"),
  repair_vs_sell: t("ProductAnalytics.repairOrSell"),
  parts_compare: t("ProductAnalytics.partsComparison"),
  digest_insight: t("ProductAnalytics.reportInsights"),
  estimate_parse: t("ProductAnalytics.workOrderParsing"),
  estimate_vision: t("ProductAnalytics.estimatePhotoVision"),
  odometer_vision: t("ProductAnalytics.odometerPhotoVision"),
  estimate_audit: t("ProductAnalytics.estimateAudit"),
  receipt_parse: t("ProductAnalytics.receiptParsing"),
  symptom_draft: t("ProductAnalytics.symptomClarification"),
  workshop_brief: t("ProductAnalytics.workshopBrief"),
  bank_categorize: t("ProductAnalytics.purchaseCategories"),
  sale_listing: t("ProductAnalytics.saleListing"),
  assistant: t("ProductAnalytics.assistant"),
  voice_expenses: t("ProductAnalytics.voiceExpenseLogging"),
  studio_cover: t("ProductAnalytics.studioCover"),
  studio_lights: t("ProductAnalytics.headlightDetection"),
};

function AIModelMetrics({ rows }: { rows: AIModelMetricRow[] }) {
  return <section className={sectionClass} aria-label={t("ProductAnalytics.aiModels")}>
    <h3>{t("ProductAnalytics.aiModels")}</h3>
    <p className={noteClass}>{t("ProductAnalytics.allChannelsAndGroupsForTheSelectedPeriod")}</p>
    <div className={scrollClass} role="region" aria-label={t("ProductAnalytics.aiModelMetrics")} tabIndex={0}>
      <table className={`${tableClass} tnum`}>
        <thead>
          <tr>
            <th scope="col">{t("ProductAnalytics.task")}</th><th scope="col">{t("ProductAnalytics.model")}</th><th scope="col">{t("ProductAnalytics.calls")}</th>
            <th scope="col">{t("ProductAnalytics.successful")}</th><th scope="col">{t("ProductAnalytics.errorsFallback")}</th><th scope="col">{t("ProductAnalytics.averageMs")}</th>
            <th scope="col">{t("ProductAnalytics.tokensInputOutput")}</th><th scope="col">{t("ProductAnalytics.confirmed")}</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => <tr key={JSON.stringify([row.feature, row.model])}>
            <th scope="row">{aiFeatureLabels[row.feature] ?? row.feature}</th>
            <td>{row.model}</td><td>{number.format(row.calls)}</td>
            <td>{percent(row.calls ? row.okCalls / row.calls * 100 : null)}</td>
            <td>{number.format(row.errorCalls)} / {number.format(row.fallbackCalls)}</td>
            <td>{number.format(Math.round(row.avgLatencyMs))}</td>
            <td>{number.format(row.promptTokens)} / {number.format(row.completionTokens)}</td>
            <td>{number.format(row.confirmedCount)}</td>
          </tr>)}
        </tbody>
      </table>
    </div>
  </section>;
}

function DailyActivity({ days }: { days: ProductAnalyticsResponse["daily"] }) {
  const [metric, setMetric] = useState<ChartMetric>("activeUsers");
  const [selected, setSelected] = useState(days.at(-1)?.date ?? "");
  const dragRect = useRef<DOMRect | null>(null);
  const point = days.find((day) => day.date === selected) ?? days.at(-1);
  const maximum = Math.max(1, ...days.map((day) => day[metric]));
  const x = (index: number) => days.length < 2 ? 150 : 8 + index / (days.length - 1) * 284;
  const y = (value: number) => 112 - value / maximum * 96;
  const points = days.map((day, index) => `${x(index)},${y(day[metric])}`).join(" ");
  const selectedIndex = days.findIndex((day) => day.date === point?.date);
  if (!point) return <p className={noteClass}>{t("ProductAnalytics.noDataForThisPeriod")}</p>;
  const leftPercent = (x(selectedIndex) / 300) * 100;
  const topPercent = (y(point[metric]) / 120) * 100;

  function pickDay(rect: DOMRect, clientX: number) {
    if (days.length <= 1 || rect.width <= 0) return;
    const leftPad = rect.width * (8 / 300);
    const plotWidth = rect.width * (284 / 300);
    const ratio = Math.max(0, Math.min(1, (clientX - rect.left - leftPad) / plotWidth));
    const target = days[Math.round(ratio * (days.length - 1))];
    if (target) setSelected(target.date);
  }

  return <>
    <div className="mini-seg analytics-metric-switch" role="group" aria-label={t("ProductAnalytics.chartMetric")}>
      {chartMetrics.map(([key, label]) => (
        <button key={key} type="button" aria-pressed={metric === key} onClick={() => setMetric(key)}>{label}</button>
      ))}
    </div>
    <div className="analytics-chart relative pt-1" aria-hidden="true">
      <span className="analytics-chart-scale tnum block mb-1 text-secondary text-[length:var(--text-caption)]">{number.format(maximum)} {metric === "actions" ? t("действ.", maximum === 1 ? "action" : "actions") : t("чел.", maximum === 1 ? "person" : "people")}</span>
      <div
        className="analytics-chart-canvas relative touch-pan-y cursor-crosshair select-none"
        onPointerDown={(event) => {
          const rect = event.currentTarget.getBoundingClientRect();
          dragRect.current = rect;
          event.currentTarget.setPointerCapture?.(event.pointerId);
          pickDay(rect, event.clientX);
        }}
        onPointerMove={(event) => {
          const rect = dragRect.current;
          if (rect) {
            pickDay(rect, event.clientX);
          }
        }}
        onPointerUp={() => { dragRect.current = null; }}
        onPointerCancel={() => { dragRect.current = null; }}
        onLostPointerCapture={() => { dragRect.current = null; }}
      >
        <svg viewBox="0 0 300 120" preserveAspectRatio="none" focusable="false">
          <line x1="8" x2="292" y1="112" y2="112" className="analytics-chart-axis" />
          <polyline points={points} fill="none" className="analytics-chart-line" strokeWidth="2.5" vectorEffect="non-scaling-stroke" />
        </svg>
        <div className="analytics-chart-vline pointer-events-none absolute inset-y-[6.667%] w-0 [border-left:1px_dashed_var(--ink-2)] opacity-45 -translate-x-[0.5px]" style={{ left: `${leftPercent}%` }} />
        <div className="analytics-chart-dot-html pointer-events-none absolute size-[10px] rounded-full bg-content [box-shadow:0_0_0_2px_var(--surface-sheet)] -translate-x-1/2 -translate-y-1/2" style={{ left: `${leftPercent}%`, top: `${topPercent}%` }} />
      </div>
      <div className="analytics-chart-dates flex justify-between text-secondary text-[length:var(--text-caption)]"><span>{formatDateRu(days[0]!.date)}</span><span>{formatDateRu(days.at(-1)!.date)}</span></div>
    </div>
    <label className="analytics-day-picker">{t("ProductAnalytics.chartDate")}
      <select aria-label={t("ProductAnalytics.chartDate")} value={point.date} onChange={(event) => setSelected(event.target.value)}>
        {days.map((day) => <option key={day.date} value={day.date}>{date(day.date)}</option>)}
      </select>
    </label>
    <p className="analytics-reading tnum text-secondary text-[length:var(--text-meta)] leading-[1.7]" aria-live="polite">{t("ProductAnalytics.active2")} <strong>{number.format(point.activeUsers)}</strong> {t("ProductAnalytics.new2")} <strong>{number.format(point.newUsers)}</strong> {t("ProductAnalytics.actions2")} <strong>{number.format(point.actions)}</strong></p>
  </>;
}
