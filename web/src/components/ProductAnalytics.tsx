import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import { useQuery } from "@tanstack/react-query";
import type { AIModelMetricRow, ProductAnalyticsFilters, ProductAnalyticsResponse, ProductAnalyticsSegment, ProductAnalyticsSource } from "@shared/types";
import { api, getErrorMessage } from "../lib/api.ts";
import { daysBetweenIsoDates, formatDateRu } from "../lib/date.ts";
import { queryKeys } from "../lib/queries.ts";
import { ChevronRightIcon } from "./Icons.tsx";
import "./ProductAnalytics.css";

const DAY = 86_400_000;
const number = new Intl.NumberFormat("ru-RU");
const decimal = new Intl.NumberFormat("ru-RU", { maximumFractionDigits: 1 });
const channels: [ProductAnalyticsSource, string][] = [
  ["all", "Все каналы"], ["web", "Сайт"], ["miniapp", "Telegram Mini App"], ["telegram", "Telegram-бот"],
  ["mcp", "MCP"], ["automation", "Автоматизации"], ["unknown", "Не определён"],
];
const segments: [ProductAnalyticsSegment, string][] = [
  ["all", "Все пользователи"], ["new", "Новые за период"], ["returning", "Зарегистрированы раньше"],
];
type ChartMetric = "activeUsers" | "newUsers" | "actions";
const chartMetrics: [ChartMetric, string][] = [
  ["activeUsers", "Активные"],
  ["newUsers", "Новые"],
  ["actions", "Действия"],
];

function utcToday() { return new Date().toISOString().slice(0, 10); }
function range(days: number) {
  const to = utcToday();
  return { from: new Date(Date.parse(to) - (days - 1) * DAY).toISOString().slice(0, 10), to };
}
function defaultProductAnalyticsFilters(): ProductAnalyticsFilters {
  return { ...range(30), source: "all", segment: "all" };
}
function date(value: string) { return formatDateRu(value, 0); }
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
      setValidation("Выберите от 1 до 90 дней начиная с 2000 года: начало не позже конца, конец не позже сегодняшнего дня.");
      return;
    }
    setValidation("");
    setFilters({ ...draft });
  }

  return (
    <section className="product-analytics" aria-label="Продуктовая аналитика">
      <form className="analytics-filters" onSubmit={apply} aria-label="Фильтры аналитики">
        <div className="analytics-presets" role="group" aria-label="Быстрый выбор периода">
          {[7, 30, 90].map((days) => (
            <button
              type="button"
              className="admin-action"
              key={days}
              disabled={!enabled}
              aria-pressed={activePreset === days}
              onClick={() => applyPreset(days)}
            >
              {days} дней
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
          <span>Фильтры</span>
          {filterSummary && <span className="analytics-filters-summary">{filterSummary}</span>}
          <span className="analytics-chevron" aria-hidden="true"><ChevronRightIcon /></span>
        </button>
        <div id={filtersPanelId} className="analytics-filters-panel analytics-wide" hidden={!filtersOpen}>
          <label>С<input type="date" required value={draft.from} min="2000-01-01" max={draft.to || utcToday()}
            onChange={(event) => setDraft({ ...draft, from: event.target.value })} /></label>
          <label>По<input type="date" required value={draft.to} min={draft.from || "2000-01-01"} max={utcToday()}
            onChange={(event) => setDraft({ ...draft, to: event.target.value })} /></label>
          <label>Канал<select aria-label="Канал" value={draft.source} onChange={(event) => setDraft({ ...draft, source: event.target.value as ProductAnalyticsSource })}>
            {channels.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
          </select></label>
          <label>Пользователи<select aria-label="Пользователи" value={draft.segment} onChange={(event) => setDraft({ ...draft, segment: event.target.value as ProductAnalyticsSegment })}>
            {segments.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
          </select></label>
          <p id={helpId} className="analytics-note analytics-wide">До 90 дней. Все даты — UTC. Сайт, Mini App, бот и MCP считаются отдельными каналами.</p>
          {validation && <p className="sheet-error-box analytics-wide" role="alert">{validation}</p>}
          <button type="submit" className="admin-action analytics-wide" disabled={!enabled || query.isFetching} aria-describedby={helpId}>
            {query.isFetching ? "Загружаем…" : "Применить"}
          </button>
          {dirty && <p className="analytics-note analytics-wide" role="status">Фильтры изменены. Нажмите «Применить».</p>}
        </div>
      </form>
      {query.error && enabled && (
        <div className="sheet-error-box" role="alert">
          <span>{getErrorMessage(query.error)}{report && " Показан предыдущий отчёт."}</span>
          <button type="button" className="sheet-retry-btn" disabled={query.isFetching} onClick={() => void query.refetch()}>Повторить</button>
        </div>
      )}
      {query.isFetching && !query.data && <p className="admin-empty" role="status">Загружаем аналитику…</p>}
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
      <p className="analytics-note">Ранее: {format(previous)}{delta !== null && <> · {delta > 0 ? "+" : ""}{decimal.format(delta)}{rate ? " п.п." : ""}</>}</p>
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
      <p className="analytics-note">Сравнение: {date(data.previousFrom)} — {date(data.previousTo)}</p>
      <p className="analytics-note">{channels.find(([key]) => key === data.source)?.[1]} · {segments.find(([key]) => key === data.segment)?.[1]}</p>
    </div>
    <p className="analytics-notice">
      Активность учитывается с {date(start)} по UTC.
      {incomplete && " За более ранние даты известны только регистрации."}
      {todayIncluded && " Сегодняшний день ещё не завершён."}
      {!comparable && " Дельты к прошлому периоду скрыты из-за неполных данных."}
    </p>
    {data.current.activeUsers === 0 && <p className="analytics-note" role="status">В выбранной группе за этот период активность не записана. Попробуйте другой период или канал.</p>}
    <dl className="analytics-metrics">
      <Metric label="Активные пользователи" current={data.current.activeUsers} previous={data.previous.activeUsers} comparable={comparable} />
      <Metric label="Новые пользователи" current={data.current.newUsers} previous={data.previous.newUsers} comparable={comparable} />
      <Metric label="Полезные действия" current={data.current.actions} previous={data.previous.actions} comparable={comparable}
        note={`Участников с записями: ${number.format(data.current.contributingUsers)}`} />
      <Metric label="Конверсия в действие" current={data.current.activationRate} previous={data.previous.activationRate} rate comparable={comparable} />
    </dl>
    {data.aiModels && data.aiModels.length > 0 && <AIModelMetrics rows={data.aiModels} />}
    <section className="analytics-section" aria-label="Активность по дням">
      <h3>Активность по дням</h3>
      <DailyActivity key={`${data.from}:${data.to}:${data.source}:${data.segment}`} days={data.daily} />
    </section>
    <section className="analytics-section" aria-label="Воронка использования">
      <h3>Воронка использования</h3>
      {data.activationWithinFiveMinutes && data.segment !== "returning" && (
        <p className="analytics-note">
          Полезное действие за первые 5 минут после создания аккаунта: <strong>{percent(data.activationWithinFiveMinutes.rate)}</strong>
          {" · "}{number.format(data.activationWithinFiveMinutes.activatedUsers)} из {number.format(data.activationWithinFiveMinutes.eligibleUsers)} новых участников с полными пятью минутами наблюдения. Для заранее созданных аккаунтов отсчёт начинается до первого входа.
        </p>
      )}
      <p className="analytics-note">Участники выбранной группы → полезное действие → действие в другой день. Действия считаются внутри периода.</p>
      <ol className="analytics-funnel">
        {data.funnel.map((step, index) => {
          const first = data.funnel[0]?.users ?? 0;
          const previous = data.funnel[index - 1]?.users;
          return <li key={step.key}>
            <div className="analytics-funnel-label"><span>{step.label}</span><strong className="tnum">{number.format(step.users)}</strong></div>
            <div className="analytics-track" aria-hidden="true"><span style={{ width: `${first ? step.users / first * 100 : 0}%` }} /></div>
            {index > 0 && <p className="analytics-note">{percent(step.conversionRate)} от предыдущего шага{previous !== undefined && ` · Не дошли: ${number.format(previous - step.users)}`}</p>}
          </li>;
        })}
      </ol>
    </section>
    {(data.onboardingFunnel || data.ahaPaths || data.interfaceTour) && (
      <section className="analytics-section" aria-label="Первый вход и отвал по шагам">
        <h3>Первый вход и отвал по шагам</h3>
        <p className="analytics-note">Сколько пользователей дошли до каждого шага первого входа, завершили его, пропустили или закрыли экран.</p>
        {data.onboardingFunnel && data.onboardingFunnel.length > 0 ? (
          <ol className="analytics-funnel">
            {data.onboardingFunnel.map((step) => {
              const first = data.onboardingFunnel[0]?.users ?? 0;
              return <li key={step.step}>
                <div className="analytics-funnel-label">
                  <span>{step.label}</span>
                  <strong className="tnum">{number.format(step.users)}</strong>
                </div>
                <div className="analytics-track" aria-hidden="true">
                  <span style={{ width: `${first ? Math.min(100, step.users / first * 100) : 0}%` }} />
                </div>
                <p className="analytics-note tnum">
                  Конверсия: {percent(step.conversionRate)} · Пропустили: {number.format(step.skippedUsers)} · Ушли: {number.format(step.abandonedUsers)} · Отвал: {percent(step.dropoffRate)}
                </p>
              </li>;
            })}
          </ol>
        ) : (
          <p className="analytics-note">За этот период событий первого входа пока нет.</p>
        )}

        {data.ahaPaths && (
          <div className="analytics-subsection">
            <h4>Выбранный первый шаг</h4>
            {data.ahaPaths.length > 0 ? (
              (() => {
                const maxPathUsers = Math.max(0, ...data.ahaPaths.map((path) => path.users));
                return (
                  <ol className="analytics-funnel analytics-aha-paths">
                    {data.ahaPaths.map((path) => (
                      <li key={path.key}>
                        <div className="analytics-funnel-label">
                          <span>{path.label}</span>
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
              <p className="analytics-note">Пока никто не выбрал первый шаг за этот период.</p>
            )}
          </div>
        )}

        {data.interfaceTour && (
          <div className="analytics-subsection">
            <h4>Знакомство с интерфейсом</h4>
            <dl className="analytics-retention analytics-tour-stats">
              <div>
                <dt>Посмотрели</dt>
                <dd><strong className="analytics-retention-value tnum">{number.format(data.interfaceTour.viewedUsers)}</strong></dd>
              </div>
              <div>
                <dt>Завершили</dt>
                <dd><strong className="analytics-retention-value tnum">{number.format(data.interfaceTour.completedUsers)}</strong></dd>
              </div>
              <div>
                <dt>Закрыли</dt>
                <dd><strong className="analytics-retention-value tnum">{number.format(data.interfaceTour.dismissedUsers)}</strong></dd>
              </div>
            </dl>
          </div>
        )}
      </section>
    )}
    <section className="analytics-section" aria-label="Удержание пользователей">
      <h3>Удержание D1 / D7 / D30</h3>
      <p className="analytics-note">Доля новых участников, активных ровно на 1-й, 7-й или 30-й день после регистрации. Учитываются только полностью завершённые дни и регистрации после начала сбора.</p>
      <dl className="analytics-retention">
        {data.retention.map((item) => <div key={item.day}>
          <dt>D{item.day}</dt><dd><strong className="analytics-retention-value tnum">{percent(item.rate)}</strong>
            <p className="analytics-note">{item.eligibleUsers ? `${number.format(item.returnedUsers)} из ${number.format(item.eligibleUsers)}` : "Ещё нет данных"}</p>
          </dd>
        </div>)}
      </dl>
      {data.cohorts.length > 0 ? <details className="analytics-details">
        <summary>Когорты по дате регистрации</summary>
        <div className="analytics-table-scroll" role="region" aria-label="Таблица удержания по когортам" tabIndex={0}>
          <table className="analytics-table tnum">
            <caption className="sr-only">Удержание по дате регистрации. Прочерк означает, что день ещё не завершён или данных недостаточно.</caption>
            <thead><tr><th scope="col">Дата</th><th scope="col">Люди</th><th scope="col">D1</th><th scope="col">D7</th><th scope="col">D30</th></tr></thead>
            <tbody>{data.cohorts.map((cohort) => <tr key={cohort.date}>
              <th scope="row"><time dateTime={cohort.date} title={date(cohort.date)}>{formatDateRu(cohort.date)}</time></th>
              <td>{number.format(cohort.users)}</td><td>{percent(cohort.d1)}</td><td>{percent(cohort.d7)}</td><td>{percent(cohort.d30)}</td>
            </tr>)}</tbody>
          </table>
        </div>
      </details> : (
        <p className="analytics-note">
          {data.segment === "returning"
            ? "Для группы «Зарегистрированы раньше» когорты по дате регистрации не строятся."
            : "Подходящих регистраций пока нет. Удержание появится по мере накопления данных."}
        </p>
      )}
      <p className="analytics-note">Прочерк означает, что данных для расчёта ещё нет. 0% означает, что никто из подходящих участников не вернулся.</p>
    </section>
    <section className="analytics-section" aria-label="Полезное удержание">
      <h3>Полезное удержание</h3>
      <p className="analytics-note">Доля людей с полезным действием в периоде, которые снова сделали полезное действие в другой день в течение 7, 14, 30 или 90 дней. Для D90 выберите период, который начался более 90 дней назад. Открытие без записи не считается. Окно берётся только после того, как оно завершилось.</p>
      <dl className="analytics-retention analytics-retention-pair">
        {data.usefulRetention.map((item) => <div key={item.day}>
          <dt>D{item.day}</dt><dd><strong className="analytics-retention-value tnum">{percent(item.rate)}</strong>
            <p className="analytics-note">{item.eligibleUsers ? `${number.format(item.returnedUsers)} из ${number.format(item.eligibleUsers)}` : "Ещё нет данных"}</p>
          </dd>
        </div>)}
      </dl>
    </section>
    <section className="analytics-section" aria-label="Активация по первому каналу">
      <h3>Активация по первому каналу</h3>
      <p className="analytics-note">Первый наблюдаемый визит. Бот и Mini App вместе — вход из Telegram. Активация — полезное действие в выбранном периоде.</p>
      <ol className="analytics-funnel">
        {data.channelActivation.map((item) => <li key={item.key}>
          <div className="analytics-funnel-label">
            <span>{item.label}</span>
            <strong className="tnum">{percent(item.activationRate)}</strong>
          </div>
          <p className="analytics-note tnum">{item.users ? `${number.format(item.activatedUsers)} из ${number.format(item.users)} с полезным действием` : "Пока нет наблюдаемого первого визита"}</p>
        </li>)}
      </ol>
    </section>
    <section className="analytics-section" aria-label="Проверки смет">
      <h3>Проверки смет</h3>
      <p className="analytics-note">Повтор того же сеанса проверки не считается второй проверкой. Повторная проверка — другой сеанс за период.</p>
      <dl className="analytics-retention">
        <div>
          <dt>Проверки</dt>
          <dd><strong className="analytics-retention-value tnum">{number.format(data.estimateReviews.reviews)}</strong></dd>
        </div>
        <div>
          <dt>Люди</dt>
          <dd><strong className="analytics-retention-value tnum">{number.format(data.estimateReviews.reviewers)}</strong></dd>
        </div>
        <div>
          <dt>Проверяли ещё раз</dt>
          <dd><strong className="analytics-retention-value tnum">{percent(data.estimateReviews.repeatRate)}</strong>
            <p className="analytics-note">{data.estimateReviews.reviewers ? `${number.format(data.estimateReviews.repeatReviewers)} из ${number.format(data.estimateReviews.reviewers)}` : "Ещё нет данных"}</p>
          </dd>
        </div>
      </dl>
    </section>
    <details className="analytics-details analytics-method">
      <summary>Как считаются показатели</summary>
      <p>Активность учитывается при входе и обновлении сессии, при обращении к боту или MCP и при записи полезного действия. За период каждый пользователь считается один раз.</p>
      <p>Полезное действие — сохранённый расход, работа по обслуживанию или самостоятельная запись пробега. Повторы одного запроса не создают новые действия.</p>
      <p>Конверсия — доля участников выбранной группы с полезным действием за период. Новые зарегистрированы внутри периода, остальные до его начала. Для предыдущего периода группа определяется заново.</p>
      <p>При выборе канала учитываются пользователи с активностью в нём. Сайт, Mini App, бот и MCP не смешиваются. Канал использования не является источником привлечения. События до разделения Mini App и сайта остаются в канале «Сайт».</p>
      <p>Полезное удержание смотрит только на сохранённые действия, не на открытия. Первый канал — самый ранний визит, а не источник регистрации. Проверка сметы считается отдельно и не создаёт полезное действие.</p>
      <p>В аналитике нет подтверждённых сумм платежей за подписку, поэтому выручка не рассчитывается.</p>
    </details>
  </div>;
}

const aiFeatureLabels: Record<string, string> = {
  voice_transcribe: "Расшифровка речи",
  repair_vs_sell: "Чинить или продавать",
  parts_compare: "Сравнение запчастей",
  digest_insight: "Выводы в отчётах",
  estimate_parse: "Разбор заказ-наряда",
  estimate_vision: "Фото сметы (Vision)",
  odometer_vision: "Фото одометра (Vision)",
  estimate_audit: "Аудит сметы",
  receipt_parse: "Разбор чека",
  symptom_draft: "Уточнение симптома",
  workshop_brief: "Бриф для СТО",
  bank_categorize: "Категории покупок",
  sale_listing: "Объявление о продаже",
  assistant: "Ассистент",
  voice_expenses: "Голосовые расходы",
  studio_cover: "Студийная обложка",
  studio_lights: "Определение фар",
};

function AIModelMetrics({ rows }: { rows: AIModelMetricRow[] }) {
  return <section className="analytics-section" aria-label="Модели ИИ">
    <h3>Модели ИИ</h3>
    <p className="analytics-note">Все каналы и группы за выбранный период.</p>
    <div className="analytics-table-scroll" role="region" aria-label="Показатели моделей ИИ" tabIndex={0}>
      <table className="analytics-table tnum">
        <thead>
          <tr>
            <th scope="col">Задача</th><th scope="col">Модель</th><th scope="col">Вызовы</th>
            <th scope="col">Успешно</th><th scope="col">Ошибки / откат</th><th scope="col">Среднее, мс</th>
            <th scope="col">Токены (вход / выход)</th><th scope="col">Подтверждено</th>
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
  if (!point) return <p className="analytics-note">За этот период данных нет.</p>;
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
    <div className="mini-seg analytics-metric-switch" role="group" aria-label="Показатель на графике">
      {chartMetrics.map(([key, label]) => (
        <button key={key} type="button" aria-pressed={metric === key} onClick={() => setMetric(key)}>{label}</button>
      ))}
    </div>
    <div className="analytics-chart" aria-hidden="true">
      <span className="analytics-chart-scale tnum">{number.format(maximum)} {metric === "actions" ? "действ." : "чел."}</span>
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
    <label className="analytics-day-picker">День на графике
      <select aria-label="День на графике" value={point.date} onChange={(event) => setSelected(event.target.value)}>
        {days.map((day) => <option key={day.date} value={day.date}>{date(day.date)}</option>)}
      </select>
    </label>
    <p className="analytics-reading tnum" aria-live="polite">Активных: <strong>{number.format(point.activeUsers)}</strong> · Новых: <strong>{number.format(point.newUsers)}</strong> · Действий: <strong>{number.format(point.actions)}</strong></p>
  </>;
}
