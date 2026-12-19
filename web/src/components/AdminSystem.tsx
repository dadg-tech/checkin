import { useQuery } from "@tanstack/react-query";
import type { AdminOpsResponse, HostSnapshot } from "@shared/types";
import { api } from "../lib/api.ts";
import { queryKeys } from "../lib/queries.ts";
import "./AdminSystem.css";

const format = new Intl.DateTimeFormat("ru-RU", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
const time = new Intl.DateTimeFormat("ru-RU", { hour: "2-digit", minute: "2-digit" });
const num = new Intl.NumberFormat("ru-RU", { maximumFractionDigits: 1 });
const date = (v?: string | number) => v ? format.format(typeof v === "number" ? v * 1000 : new Date(v)) : "Нет данных";
const pct = (n?: number) => n == null ? "—" : num.format(n) + "%";
const mb = (n?: number) => n == null ? "—" : num.format(n / 1048576) + " МиБ";
const ms = (n: number) => num.format(n) + " мс";

function Status({ ok, good = "В норме", bad = "Проверить" }: { ok?: boolean; good?: string; bad?: string }) {
  return <span className="sys-status" data-ok={ok}>{ok == null ? "Нет данных" : ok ? good : bad}</span>;
}

function Traffic({ history }: { history: HostSnapshot["history"] }) {
  if (!history.length) return <p>История запросов пока не собрана.</p>;
  const max = Math.max(...history.map(p => p.requests));
  return <div className="sys-traffic">
    <div className="sys-line"><h3>Запросы за 5 минут</h3><span>Пик · {num.format(max)}</span></div>
    <div className="sys-chart" role="img" aria-label={history.map(p =>
      time.format(p.at * 1000) + " — " + p.requests + " запросов, ошибок " + p.errors).join(". ")}>
      {history.map(p => <div key={p.at} title={time.format(p.at * 1000) + " · 5xx: " + p.errors}>
        {p.requests < 10000 && <span>{num.format(p.requests)}</span>}
        <i style={{ height: (p.requests / (max || 1) * 65) + "%" }}>
          {p.errors > 0 && <b style={{ height: (100 * p.errors / p.requests) + "%" }} />}
        </i>
      </div>)}
    </div>
    <div className="sys-axis"><span>{time.format(history[0]!.at * 1000)}</span><span>Красный — 5xx</span>
      <span>{time.format(history[history.length - 1]!.at * 1000)}</span></div>
    <details><summary>Замеры по времени</summary>
      {history.map(p => <div className="sys-line" key={p.at}>{time.format(p.at * 1000)}<span>{p.requests} запросов · 5xx {p.errors}</span></div>)}
    </details>
  </div>;
}

function Host({ host, checkedAt }: AdminOpsResponse) {
  if (!host) return <section className="sys-card"><h3>Сервер и копии</h3>
    <p>Нет данных VPS. Проверьте таймер мониторинга и подключение файла состояния.</p></section>;
  const age = Date.parse(checkedAt) / 1000 - host.checkedAt;
  const stale = age > 900 || age < -60;
  return <section className="sys-card">
    <div className="sys-line"><h3>Сервер и копии</h3><Status ok={!stale} good="Свежий замер" bad="Данные устарели" /></div>
    <p>Замер VPS · {date(host.checkedAt)}</p>
    {stale ? <p>Проверьте таймер на сервере. Текущее состояние неизвестно.</p> : <>
      {([["Диск занят", host.diskPercent], ["Память занята", host.memoryPercent]] as const).map(([label, value]) =>
        <div key={label}><div className="sys-line">{label}<strong>{pct(value)}</strong></div>
          {value != null && <progress aria-label={label} max={100} value={value} />}</div>)}
      <div className="sys-line">Нагрузка на ядро · 5 мин<strong>{host.loadPerCore == null ? "—" : num.format(host.loadPerCore)}</strong></div>
      <div className="sys-line">Копия в S3<Status ok={host.backupOK} good="Подтверждена" bad="Нет подтверждения" /></div>
      <p>Гараж и поддержка · {date(host.backupAt)}</p>
      <div className="sys-line">Бот поддержки<Status ok={host.supportOK} /></div>
      <div className="sys-line">Таймер Яндекс Клауд<Status ok={host.monitorOK} good="На связи" /></div>
      <div className="sys-line">Активные тревоги<strong>{host.activeAlerts}</strong></div>
      <div className="sys-line">В очереди оповещений<strong>{host.pendingAlerts}</strong></div>
    </>}
    <Traffic history={host.history} />
  </section>;
}

function Services({ sqlite, reminders: rem, telegramPoller: bot, operator: op, workers }: AdminOpsResponse) {
  const q = op.reminderQueue;
  return <section className="sys-card">
    <h3>Сервисы</h3>
    <div className="sys-line">База SQLite<Status ok={sqlite.status === "ok"} good={ms(sqlite.latencyMs)} /></div>
    <p>Журнал WAL · {mb(op.sqliteWalBytes)}</p>
    <div className="sys-line">Основной бот<Status ok={bot.enabled && bot.running && !bot.stale && !bot.consecutiveErrors} bad={bot.enabled ? "Проверить" : "Выключен"} /></div>
    <p>Последний опрос · {date(bot.lastPollAt)}</p>
    <div className="sys-line">Напоминания<Status ok={rem.enabled && rem.running && !rem.stale && !rem.consecutiveErrors}
      good={rem.inQuietHours ? "Тихие часы" : "В норме"} bad={rem.enabled ? "Проверить" : "Выключены"} /></div>
    <p>Последняя проверка · {date(rem.lastSuccessAt)}</p>
    {q ? <>
      <div className="sys-line">Задания к выполнению<strong>{q.due}</strong></div>
      <div className="sys-line">Ожидают / отправляются<strong>{q.pending} / {q.sending}</strong></div>
      <div className="sys-line">Зависли / исход неизвестен<strong>{q.stuck} / {q.uncertain}</strong></div>
      {q.stuck + q.uncertain > 0 && <p className="sys-warning">Перед повторной отправкой сверьте доставку.</p>}
    </> : <p>Нет данных очереди напоминаний.</p>}
    <div className="sys-line">Распознавание чеков<strong>{op.ocrCapacity ? `${op.ocrBusy} из ${op.ocrCapacity} занято` : "Выключено"}</strong></div>
    {!!workers?.length && <details><summary>Фоновые процессы</summary>{workers.map(w =>
      <div className="sys-line" key={w.name}><span>{w.name} · перезапусков {w.restarts}</span><Status ok={w.status === "ok"} bad={w.enabled ? "Проверить" : "Выключен"} /></div>)}</details>}
  </section>;
}

function Overview({ report }: { report: AdminOpsResponse }) {
  const g = report.goldenSignals;
  return <>
    <section className="sys-card sys-overview">
      <div className="sys-line"><h2>Состояние системы</h2><Status ok={report.status === "ok"} good="Приложение работает" bad="Есть сбои" /></div>
      <p>{new Date(report.checkedAt).toLocaleTimeString("ru-RU")} · обновление каждые 30 с</p>
      {g && <dl>
        <div><dt>Запросы · 5 мин</dt><dd>{num.format(g.window5mRequests)}</dd></div>
        <div><dt>Ошибки 5xx · 5 мин</dt><dd>{g.window5mErrors5xx}</dd></div>
        <div><dt>Ответ · p95</dt><dd>{ms(g.latencyP95Ms)}</dd></div>
        <div><dt>Открытые ошибки</dt><dd>{report.openErrorIssues}</dd></div>
      </dl>}
      {g && <details><summary>С момента запуска · {Math.floor(g.uptimeSeconds / 3600)} ч {Math.floor(g.uptimeSeconds / 60) % 60} мин</summary>
        <div className="sys-line">Запросы / 5xx / паники<strong>{num.format(g.totalRequests)} / {g.errors5xxTotal} / {g.panicsTotal}</strong></div>
        <div className="sys-line">Ответ p50 / p95 / p99<strong>{ms(g.latencyP50Ms)} / {ms(g.latencyP95Ms)} / {ms(g.latencyP99Ms)}</strong></div>
        <div className="sys-line">Память Go · куча<strong>{mb(g.heapAllocBytes)}</strong></div>
      </details>}
    </section>
    <div className="sys-grid"><Host {...report} /><Services {...report} /></div>
  </>;
}

export function AdminSystem({ userId, enabled }: { userId: number; enabled: boolean }) {
  const options = { enabled, gcTime: 0, retry: false, refetchInterval: 30_000, networkMode: "always" } as const;
  const report = useQuery({ ...options, queryKey: [...queryKeys.admin(userId), "ops"], queryFn: ({ signal }) => api.adminOps(signal) });
  const errors = useQuery({ ...options, queryKey: [...queryKeys.admin(userId), "errors"], queryFn: ({ signal }) => api.adminErrors(signal) });
  const issues = errors.data?.items;
  return <div className="admin-system tnum">
    {enabled && (report.isError ? <p role="alert">Не удалось получить состояние системы. Нажмите «Обновить».</p>
      : report.data ? <Overview report={report.data} /> : <p role="status">Проверяем сервисы…</p>)}
    {enabled && <section className="sys-card">
      <h3>Открытые ошибки</h3>
      {errors.isError ? <p role="alert">Не удалось загрузить ошибки. Нажмите «Обновить».</p>
        : !issues ? <p>Загружаем ошибки…</p> : !issues.length ? <p>Открытых ошибок нет.</p> : <>
          <p>Показано групп — {issues.length} · сначала недавние</p>
          {issues.map(issue => <details key={issue.id}>
            <summary>#{issue.id} · {issue.title} · ×{issue.occurrences}</summary>
            <p>{issue.source} · {issue.level}</p>
            <p>Впервые {date(issue.firstSeenAt)} · последний раз {date(issue.lastSeenAt)}</p>
          </details>)}
        </>}
    </section>}
    <section className="sys-card"><h3>Расходы и управление</h3>
      <p>Суммы и счета доступны в кабинетах поставщиков.</p>
      <div className="sys-links">
        <a href="https://center.yandex.cloud/billing/accounts" target="_blank" rel="noreferrer">Яндекс Клауд ↗</a>
        <a href="https://my.aeza.net/" target="_blank" rel="noreferrer">VPS · Aeza ↗</a>
        <a href="https://github.com/settings/billing" target="_blank" rel="noreferrer">GitHub Billing ↗</a>
      </div>
    </section>
  </div>;
}
