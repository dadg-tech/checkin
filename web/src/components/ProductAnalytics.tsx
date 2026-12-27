import { language, locale, t } from '../lib/i18n.ts';
import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import { useQuery } from "@tanstack/react-query";
import type { AIModelMetricRow, ProductAnalyticsFilters, ProductAnalyticsResponse, ProductAnalyticsSegment, ProductAnalyticsSource } from "@shared/types";
import { api, getErrorMessage } from "../lib/api.ts";
import { daysBetweenIsoDates, formatDateRu } from "../lib/date.ts";
import { queryKeys } from "../lib/queries.ts";
import { ChevronRightIcon } from "./Icons.tsx";
import "./ProductAnalytics.css";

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
const rubles = new Intl.NumberFormat(locale, { style: "currency", currency: "RUB" });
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
    const period = range(days);
    setDraft({ ...draft, ...period });
    setFilters({ ...filters, ...period });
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
    <section className="product-analytics" aria-label={t("ProductAnalytics.productAnalytics")}>
      <form className="analytics-filters" onSubmit={apply} aria-label={t("ProductAnalytics.analyticsFilters")}>
        <div className="analytics-presets" role="group" aria-label={t("ProductAnalytics.dateRangePresets")}>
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
          className="analytics-filters-toggle analytics-wide"
          aria-expanded={filtersOpen}
          aria-controls={filtersPanelId}
          onClick={() => setFiltersOpen((open) => !open)}
        >
          <span>{t("ProductAnalytics.filters")}</span>
          {filterSummary && <span className="analytics-filters-summary">{filterSummary}</span>}
          <span className="analytics-chevron" aria-hidden="true"><ChevronRightIcon /></span>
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
          <p id={helpId} className="analytics-note analytics-wide">{t("ProductAnalytics.upTo90DaysAllDatesAreIn")}</p>
          {validation && <p className="sheet-error-box analytics-wide" role="alert">{validation}</p>}
          <button type="submit" className="admin-action analytics-wide" disabled={!enabled || query.isFetching} aria-describedby={helpId}>
            {query.isFetching ? t("ProductAnalytics.loading") : t("ProductAnalytics.apply")}
          </button>
          {dirty && <p className="analytics-note analytics-wide" role="status">{t("ProductAnalytics.filtersChangedSelectApply")}</p>}
        </div>
      </form>
      {query.error && enabled && (
        <div className="sheet-error-box" role="alert">
          <span>{getErrorMessage(query.error)}{report && t("ProductAnalytics.showingThePreviousReport")}</span>
          <button type="button" className="sheet-retry-btn" disabled={query.isFetching} onClick={() => void query.refetch()}>{t("ProductAnalytics.retry")}</button>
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
  return <div className="analytics-metric">
    <dt>{label}</dt>
    <dd>
      <strong className="analytics-metric-value tnum">{format(current)}</strong>
      <p className="analytics-note">{t("ProductAnalytics.previous")} {format(previous)}{delta !== null && <> · {delta > 0 ? "+" : ""}{decimal.format(delta)}{rate ? t("ProductAnalytics.pp") : ""}</>}</p>
      {note && <p className="analytics-note">{note}</p>}
    </dd>
  </div>;
}

function AnalyticsReport({ data, fetching }: { data: ProductAnalyticsResponse; fetching: boolean }) {
  const start = new Date(data.coverageStartedAt).toISOString().slice(0, 10);
  const incomplete = Date.parse(data.coverageStartedAt) > Date.parse(data.previousFrom);
  const todayIncluded = data.to === utcToday();
  const comparable = !incomplete && !todayIncluded;
  const titleId = useId();
  return <div className="analytics-report" aria-labelledby={titleId} aria-busy={fetching || undefined} data-fetching={fetching || undefined}>
    <div className="analytics-report-heading">
      <h3 id={titleId}>{date(data.from)} — {date(data.to)}</h3>
      <p className="analytics-note">{t("ProductAnalytics.comparison")} {date(data.previousFrom)} — {date(data.previousTo)}</p>
      <p className="analytics-note">{channels.find(([key]) => key === data.source)?.[1]} · {segments.find(([key]) => key === data.segment)?.[1]}</p>
    </div>
    <p className="analytics-notice">
      {t("ProductAnalytics.activityTrackingStartedOn")} {date(start)} {t("ProductAnalytics.utc")}
      {incomplete && t("ProductAnalytics.onlyRegistrationsAreAvailableForEarlierDates")}
      {todayIncluded && t("ProductAnalytics.todayIsStillInProgress")}
      {!comparable && t("ProductAnalytics.changesFromThePreviousPeriodAreHiddenBecause")}
    </p>
    {data.current.activeUsers === 0 && <p className="analytics-note" role="status">{t("ProductAnalytics.noActivityWasRecordedForThisGroupAnd")}</p>}
    <dl className="analytics-metrics">
      <Metric label={t("ProductAnalytics.activeUsers")} current={data.current.activeUsers} previous={data.previous.activeUsers} comparable={comparable} />
      <Metric label={t("ProductAnalytics.newUsers")} current={data.current.newUsers} previous={data.previous.newUsers} comparable={comparable} />
      <Metric label={t("ProductAnalytics.meaningfulActions")} current={data.current.actions} previous={data.previous.actions} comparable={comparable}
        note={t("ProductAnalytics.usersWhoLoggedARecordValue", { value: number.format(data.current.contributingUsers) })} />
      <Metric label={t("ProductAnalytics.conversionToAMeaningfulAction")} current={data.current.activationRate} previous={data.previous.activationRate} rate comparable={comparable} />
    </dl>
    {data.aiModels && data.aiModels.length > 0 && <AIModelMetrics rows={data.aiModels} />}
    <section className="analytics-section" aria-label={t("ProductAnalytics.dailyActivity")}>
      <h3>{t("ProductAnalytics.dailyActivity")}</h3>
      <DailyActivity key={`${data.from}:${data.to}:${data.source}:${data.segment}`} days={data.daily} />
    </section>
    <section className="analytics-section" aria-label={t("ProductAnalytics.usageFunnel")}>
      <h3>{t("ProductAnalytics.usageFunnel")}</h3>
      {data.activationWithinFiveMinutes && data.segment !== "returning" && (
        <p className="analytics-note">
          {t("ProductAnalytics.meaningfulActionWithin5MinutesOfAccountCreation")} <strong>{percent(data.activationWithinFiveMinutes.rate)}</strong>
          {" · "}{number.format(data.activationWithinFiveMinutes.activatedUsers)} {t("ProductAnalytics.of")} {number.format(data.activationWithinFiveMinutes.eligibleUsers)} {t("ProductAnalytics.newUsersWithFiveFullMinutesOfObservation")}
        </p>
      )}
      <p className="analytics-note">{t("ProductAnalytics.usersInTheSelectedGroupMeaningfulActionAction")}</p>
      <ol className="analytics-funnel">
        {data.funnel.map((step, index) => {
          const first = data.funnel[0]?.users ?? 0;
          const previous = data.funnel[index - 1]?.users;
          return <li key={step.key}>
            <div className="analytics-funnel-label"><span>{funnelLabels[step.key] ?? step.label}</span><strong className="tnum">{number.format(step.users)}</strong></div>
            <div className="analytics-track" aria-hidden="true"><span style={{ width: `${first ? step.users / first * 100 : 0}%` }} /></div>
            {index > 0 && <p className="analytics-note">{percent(step.conversionRate)} {t("ProductAnalytics.ofThePreviousStep")}{previous !== undefined && t("ProductAnalytics.didNotContinueValue", { value: number.format(previous - step.users) })}</p>}
          </li>;
        })}
      </ol>
    </section>
    {(data.onboardingFunnel || data.ahaPaths || data.interfaceTour) && (
      <section className="analytics-section" aria-label={t("ProductAnalytics.firstSignInStepsAndDropOff")}>
        <h3>{t("ProductAnalytics.firstSignInStepsAndDropOff")}</h3>
        <p className="analytics-note">{t("ProductAnalytics.seeHowManyUsersReachedCompletedOrSkipped")}</p>
        {data.onboardingFunnel && data.onboardingFunnel.length > 0 ? (
          <ol className="analytics-funnel">
            {data.onboardingFunnel.map((step) => {
              const first = data.onboardingFunnel[0]?.users ?? 0;
              return <li key={step.step}>
                <div className="analytics-funnel-label">
                  <span>{onboardingLabels[step.step] ?? step.label}</span>
                  <strong className="tnum">{number.format(step.users)}</strong>
                </div>
                <div className="analytics-track" aria-hidden="true">
                  <span style={{ width: `${first ? Math.min(100, step.users / first * 100) : 0}%` }} />
                </div>
                <p className="analytics-note tnum">
                  {t("ProductAnalytics.conversion")} {percent(step.conversionRate)} {t("ProductAnalytics.skipped")} {number.format(step.skippedUsers)} {t("ProductAnalytics.left")} {number.format(step.abandonedUsers)} {t("ProductAnalytics.dropOff")} {percent(step.dropoffRate)}
                </p>
              </li>;
            })}
          </ol>
        ) : (
          <p className="analytics-note">{t("ProductAnalytics.noFirstSignInEventsForThisPeriod")}</p>
        )}

        {data.ahaPaths && (
          <div className="analytics-subsection">
            <h4>{t("ProductAnalytics.firstStepSelected")}</h4>
            {data.ahaPaths.length > 0 ? (
              (() => {
                const maxPathUsers = Math.max(0, ...data.ahaPaths.map((path) => path.users));
                return (
                  <ol className="analytics-funnel analytics-aha-paths">
                    {data.ahaPaths.map((path) => (
                      <li key={path.key}>
                        <div className="analytics-funnel-label">
                          <span>{firstStepLabels[path.key] ?? path.label}</span>
                          <strong className="tnum">{number.format(path.users)}</strong>
                        </div>
                        <div className="analytics-track" aria-hidden="true">
                          <span style={{ width: `${maxPathUsers ? path.users / maxPathUsers * 100 : 0}%` }} />
                        </div>
                      </li>
                    ))}
                  </ol>
                );
              })()
            ) : (
              <p className="analytics-note">{t("ProductAnalytics.noOneSelectedAFirstStepDuringThis")}</p>
            )}
          </div>
        )}

        {data.interfaceTour && (
          <div className="analytics-subsection">
            <h4>{t("ProductAnalytics.interfaceTour")}</h4>
            <dl className="analytics-retention analytics-tour-stats">
              <div>
                <dt>{t("ProductAnalytics.viewed")}</dt>
                <dd><strong className="analytics-retention-value tnum">{number.format(data.interfaceTour.viewedUsers)}</strong></dd>
              </div>
              <div>
                <dt>{t("ProductAnalytics.completed")}</dt>
                <dd><strong className="analytics-retention-value tnum">{number.format(data.interfaceTour.completedUsers)}</strong></dd>
              </div>
              <div>
                <dt>{t("ProductAnalytics.closed")}</dt>
                <dd><strong className="analytics-retention-value tnum">{number.format(data.interfaceTour.dismissedUsers)}</strong></dd>
              </div>
            </dl>
          </div>
        )}
      </section>
    )}
    <section className="analytics-section" aria-label={t("ProductAnalytics.userRetention")}>
      <h3>{t("ProductAnalytics.d1D7D30Retention")}</h3>
      <p className="analytics-note">{t("ProductAnalytics.percentageOfNewUsersActiveExactly17")}</p>
      <dl className="analytics-retention">
        {data.retention.map((item) => <div key={item.day}>
          <dt>D{item.day}</dt><dd><strong className="analytics-retention-value tnum">{percent(item.rate)}</strong>
            <p className="analytics-note">{item.eligibleUsers ? t("ProductAnalytics.valueOfValue2", { value: number.format(item.returnedUsers), value2: number.format(item.eligibleUsers) }) : t("ProductAnalytics.noDataYet")}</p>
          </dd>
        </div>)}
      </dl>
      {data.cohorts.length > 0 ? <details className="analytics-details">
        <summary>{t("ProductAnalytics.cohortsByRegistrationDate")}</summary>
        <div className="analytics-table-scroll" role="region" aria-label={t("ProductAnalytics.cohortRetentionTable")} tabIndex={0}>
          <table className="analytics-table tnum">
            <caption className="sr-only">{t("ProductAnalytics.retentionByRegistrationDateADashMeansThe")}</caption>
            <thead><tr><th scope="col">{t("ProductAnalytics.date")}</th><th scope="col">{t("ProductAnalytics.people")}</th><th scope="col">D1</th><th scope="col">D7</th><th scope="col">D30</th></tr></thead>
            <tbody>{data.cohorts.map((cohort) => <tr key={cohort.date}>
              <th scope="row"><time dateTime={cohort.date} title={date(cohort.date)}>{formatDateRu(cohort.date)}</time></th>
              <td>{number.format(cohort.users)}</td><td>{percent(cohort.d1)}</td><td>{percent(cohort.d7)}</td><td>{percent(cohort.d30)}</td>
            </tr>)}</tbody>
          </table>
        </div>
      </details> : (
        <p className="analytics-note">
          {data.segment === "returning"
            ? t("ProductAnalytics.registrationDateCohortsAreUnavailableForTheRegistered")
            : t("ProductAnalytics.noEligibleRegistrationsYetRetentionWillAppearAs")}
        </p>
      )}
      <p className="analytics-note">{t("ProductAnalytics.aDashMeansThereIsInsufficientDataTo")}</p>
    </section>
    <section className="analytics-section" aria-label={t("ProductAnalytics.meaningfulActionRetention")}>
      <h3>{t("ProductAnalytics.meaningfulActionRetention")}</h3>
      <p className="analytics-note">{t("ProductAnalytics.percentageOfPeopleWhoTookAMeaningfulAction")}</p>
      <dl className="analytics-retention analytics-retention-pair">
        {data.usefulRetention.map((item) => <div key={item.day}>
          <dt>D{item.day}</dt><dd><strong className="analytics-retention-value tnum">{percent(item.rate)}</strong>
            <p className="analytics-note">{item.eligibleUsers ? t("ProductAnalytics.valueOfValue2", { value: number.format(item.returnedUsers), value2: number.format(item.eligibleUsers) }) : t("ProductAnalytics.noDataYet")}</p>
          </dd>
        </div>)}
      </dl>
    </section>
    <section className="analytics-section" aria-label={t("ProductAnalytics.activationByFirstChannel")}>
      <h3>{t("ProductAnalytics.activationByFirstChannel")}</h3>
      <p className="analytics-note">{t("ProductAnalytics.basedOnTheFirstObservedVisitTheBot")}</p>
      <ol className="analytics-funnel">
        {data.channelActivation.map((item) => <li key={item.key}>
          <div className="analytics-funnel-label">
            <span>{firstChannelLabels[item.key] ?? item.label}</span>
            <strong className="tnum">{percent(item.activationRate)}</strong>
          </div>
          <p className="analytics-note tnum">{item.users ? t("ProductAnalytics.valueOfValue2TookAMeaningfulAction", { value: number.format(item.activatedUsers), value2: number.format(item.users) }) : t("ProductAnalytics.noFirstVisitObservedYet")}</p>
        </li>)}
      </ol>
    </section>
    <section className="analytics-section" aria-label={t("ProductAnalytics.estimateReviews")}>
      <h3>{t("ProductAnalytics.estimateReviews")}</h3>
      <p className="analytics-note">{t("ProductAnalytics.repeatingTheSameReviewSessionCountsOnceA")}</p>
      {data.estimateReviews.started > 0 && <p className="analytics-note">{t("ProductAnalytics.estimateFunnel", {
        started: number.format(data.estimateReviews.started),
        checked: number.format(data.estimateReviews.checked),
        shown: number.format(data.estimateReviews.reportsShown),
        saved: number.format(data.estimateReviews.savesConfirmed),
      })}</p>}
      {(data.estimateReviews.checkoutStarts > 0 || data.estimateReviews.purchaseConfirmations > 0 || data.estimateReviews.paidReportsShown > 0) &&
        <p className="analytics-note">{t("ProductAnalytics.purchaseSessions", {
          started: number.format(data.estimateReviews.checkoutStarts),
          confirmed: number.format(data.estimateReviews.purchaseConfirmations),
          shown: number.format(data.estimateReviews.paidReportsShown),
        })}</p>}
      <dl className="analytics-retention">
        <div>
          <dt>{t("ProductAnalytics.reviews")}</dt>
          <dd><strong className="analytics-retention-value tnum">{number.format(data.estimateReviews.reviews)}</strong></dd>
        </div>
        <div>
          <dt>{t("ProductAnalytics.people")}</dt>
          <dd><strong className="analytics-retention-value tnum">{number.format(data.estimateReviews.reviewers)}</strong></dd>
        </div>
        <div>
          <dt>{t("ProductAnalytics.returnedToReviewAgain")}</dt>
          <dd><strong className="analytics-retention-value tnum">{percent(data.estimateReviews.repeatRate)}</strong>
            <p className="analytics-note">{data.estimateReviews.reviewers ? t("ProductAnalytics.valueOfValue2", { value: number.format(data.estimateReviews.repeatReviewers), value2: number.format(data.estimateReviews.reviewers) }) : t("ProductAnalytics.noDataYet")}</p>
          </dd>
        </div>
      </dl>
    </section>
    {data.reviewOrders?.created > 0 && <section className="analytics-section" aria-label={t("ProductAnalytics.reviewOrders")}>
      <h3>{t("ProductAnalytics.reviewOrders")}</h3>
      <p className="analytics-note">{t("ProductAnalytics.orderScope", { from: date(data.from), to: date(data.to) })}</p>
      <p className="analytics-note">{t("ProductAnalytics.orderCounts", {
        created: number.format(data.reviewOrders.created), paid: number.format(data.reviewOrders.paid), buyers: number.format(data.reviewOrders.buyers),
      })}</p>
      <p className="analytics-note">{t("ProductAnalytics.orderDelivery", {
        ready: number.format(data.reviewOrders.ready), awaiting: number.format(data.reviewOrders.awaitingReport), refunded: number.format(data.reviewOrders.fullyRefunded),
      })}</p>
      <dl className="analytics-retention">
        <div><dt>{t("ProductAnalytics.gross")}</dt><dd className="analytics-retention-value tnum">{rubles.format(data.reviewOrders.grossKopecks / 100)}</dd></div>
        <div><dt>{t("ProductAnalytics.refunds")}</dt><dd className="analytics-retention-value tnum">{rubles.format(data.reviewOrders.refundedKopecks / 100)}</dd></div>
        <div><dt>{t("ProductAnalytics.afterRefunds")}</dt><dd className="analytics-retention-value tnum">{rubles.format(data.reviewOrders.netKopecks / 100)}</dd></div>
      </dl>
    </section>}
    <details className="analytics-details analytics-method">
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
  return <section className="analytics-section" aria-label={t("ProductAnalytics.aiModels")}>
    <h3>{t("ProductAnalytics.aiModels")}</h3>
    <p className="analytics-note">{t("ProductAnalytics.allChannelsAndGroupsForTheSelectedPeriod")}</p>
    <div className="analytics-table-scroll" role="region" aria-label={t("ProductAnalytics.aiModelMetrics")} tabIndex={0}>
      <table className="analytics-table tnum">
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
  const dragging = useRef(false);
  const point = days.find((day) => day.date === selected) ?? days.at(-1);
  const maximum = Math.max(1, ...days.map((day) => day[metric]));
  const x = (index: number) => days.length < 2 ? 150 : 8 + index / (days.length - 1) * 284;
  const y = (value: number) => 112 - value / maximum * 96;
  const points = days.map((day, index) => `${x(index)},${y(day[metric])}`).join(" ");
  const selectedIndex = days.findIndex((day) => day.date === point?.date);
  if (!point) return <p className="analytics-note">{t("ProductAnalytics.noDataForThisPeriod")}</p>;
  const leftPercent = (x(selectedIndex) / 300) * 100;
  const topPercent = (y(point[metric]) / 120) * 100;

  function pickDay(el: HTMLDivElement, clientX: number) {
    if (days.length <= 1) return;
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0) return;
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
    <div className="analytics-chart" aria-hidden="true">
      <span className="analytics-chart-scale tnum">{number.format(maximum)} {metric === "actions" ? t("действ.", maximum === 1 ? "action" : "actions") : t("чел.", maximum === 1 ? "person" : "people")}</span>
      <div
        className="analytics-chart-canvas"
        onPointerDown={(event) => {
          dragging.current = true;
          event.currentTarget.setPointerCapture?.(event.pointerId);
          pickDay(event.currentTarget, event.clientX);
        }}
        onPointerMove={(event) => {
          if (dragging.current || event.currentTarget.hasPointerCapture?.(event.pointerId)) {
            pickDay(event.currentTarget, event.clientX);
          }
        }}
        onPointerUp={() => { dragging.current = false; }}
        onPointerCancel={() => { dragging.current = false; }}
      >
        <svg viewBox="0 0 300 120" preserveAspectRatio="none" focusable="false">
          <line x1="8" x2="292" y1="112" y2="112" className="analytics-chart-axis" />
          <polyline points={points} fill="none" className="analytics-chart-line" strokeWidth="2.5" vectorEffect="non-scaling-stroke" />
        </svg>
        <div className="analytics-chart-vline" style={{ left: `${leftPercent}%` }} />
        <div className="analytics-chart-dot-html" style={{ left: `${leftPercent}%`, top: `${topPercent}%` }} />
      </div>
      <div className="analytics-chart-dates"><span>{formatDateRu(days[0]!.date)}</span><span>{formatDateRu(days.at(-1)!.date)}</span></div>
    </div>
    <label className="analytics-day-picker">{t("ProductAnalytics.chartDate")}
      <select aria-label={t("ProductAnalytics.chartDate")} value={point.date} onChange={(event) => setSelected(event.target.value)}>
        {days.map((day) => <option key={day.date} value={day.date}>{date(day.date)}</option>)}
      </select>
    </label>
    <p className="analytics-reading tnum" aria-live="polite">{t("ProductAnalytics.active2")} <strong>{number.format(point.activeUsers)}</strong> {t("ProductAnalytics.new2")} <strong>{number.format(point.newUsers)}</strong> {t("ProductAnalytics.actions2")} <strong>{number.format(point.actions)}</strong></p>
  </>;
}
