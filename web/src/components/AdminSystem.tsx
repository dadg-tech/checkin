import { locale, t } from '../lib/i18n.ts';
import { useQuery } from "@tanstack/react-query";
import type { AdminOpsResponse, HostSnapshot } from "@shared/types";
import { api } from "../lib/api.ts";
import { queryKeys } from "../lib/queries.ts";

const stack = "grid min-w-0 grid-cols-1 content-start gap-3 wrap-anywhere";
const card = `sys-card ${stack} rounded-card bg-(--surface-1) p-[clamp(12px,3vw,20px)] [border:1px_solid_var(--line)] [box-shadow:var(--elev-1)]`;
const row = "flex flex-wrap items-center justify-between gap-x-[10px] gap-y-[6px]";
const line = `sys-line ${row}`;
const title = "m-0 text-[length:var(--text-body)] tracking-(--tracking-title)";
const metric = "text-[length:var(--fs-24)] font-[number:var(--weight-bold)] tracking-[-0.03em]";

const format = new Intl.DateTimeFormat(locale, { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
const time = new Intl.DateTimeFormat(locale, { hour: "2-digit", minute: "2-digit" });
const num = new Intl.NumberFormat(locale, { maximumFractionDigits: 1 });
const date = (v?: string | number) => v ? format.format(typeof v === "number" ? v * 1000 : new Date(v)) : t("AdminSystem.noData");
const pct = (n?: number) => n == null ? "—" : num.format(n) + "%";
const mb = (n?: number) => n == null ? "—" : num.format(n / 1048576) + t("AdminSystem.mib");
const ms = (n: number) => num.format(n) + t("AdminSystem.ms");

function Status({ ok, good = t("AdminSystem.healthy"), bad = t("AdminSystem.needsAttention") }: { ok?: boolean; good?: string; bad?: string }) {
  return <span className="sys-status inline-flex items-center gap-[6px] text-[length:var(--text-meta)] font-[number:var(--fw-semibold)] text-secondary data-[ok=true]:text-[color:var(--success)]" data-ok={ok}>{ok == null ? t("AdminSystem.noData") : ok ? good : bad}</span>;
}

function Traffic({ history }: { history: HostSnapshot["history"] }) {
  if (!history.length) return <p>{t("AdminSystem.requestHistoryIsNotAvailableYet")}</p>;
  const max = Math.max(...history.map(p => p.requests));
  return <div className="sys-traffic @container min-w-0 pt-[14px] [border-top:1px_solid_var(--line-strong)]">
    <div className={line}><h3 className={title}>{t("AdminSystem.requestsOver5Minutes")}</h3><span>{t("AdminSystem.peak")} {num.format(max)}</span></div>
    <div className="sys-chart flex h-[106px] items-end gap-[3px] [border-bottom:1px_solid_var(--line-strong)]" role="img" aria-label={history.map(p =>
      t(`${time.format(p.at * 1000)} — ${p.requests} запросов, ошибок ${p.errors}`,
        `${time.format(p.at * 1000)} — ${num.format(p.requests)} ${p.requests === 1 ? "request" : "requests"}, errors: ${num.format(p.errors)}`)).join(". ")}>
      {history.map(p => <div key={p.at} className="flex h-full min-w-0 flex-1 flex-col items-center justify-end text-[length:var(--fs-11)]" title={time.format(p.at * 1000) + " · 5xx: " + p.errors}>
        {p.requests < 10000 && <span className="whitespace-nowrap @max-[431px]:hidden">{num.format(p.requests)}</span>}
        <i className="w-full max-w-[40px] overflow-hidden rounded-t-[4px] bg-content" style={{ height: (p.requests / (max || 1) * 65) + "%" }}>
          {p.errors > 0 && <b className="block min-h-[3px] bg-(--danger)" style={{ height: (100 * p.errors / p.requests) + "%" }} />}
        </i>
      </div>)}
    </div>
    <div className={`sys-axis ${row} py-[6px] text-[length:var(--text-caption)] leading-[1.45] text-secondary`}><span>{time.format(history[0]!.at * 1000)}</span><span>{t("AdminSystem.redIndicates5xxErrors")}</span>
      <span>{time.format(history[history.length - 1]!.at * 1000)}</span></div>
    <details><summary>{t("AdminSystem.measurementsOverTime")}</summary>
      {history.map(p => <div className={line} key={p.at}>{time.format(p.at * 1000)}<span>{t(`${p.requests} запросов · 5xx ${p.errors}`,
        `${num.format(p.requests)} ${p.requests === 1 ? "request" : "requests"} · 5xx ${num.format(p.errors)}`)}</span></div>)}
    </details>
  </div>;
}

function Host({ host, checkedAt }: AdminOpsResponse) {
  if (!host) return <section className={card}><h3 className={title}>{t("AdminSystem.serverAndBackups")}</h3>
    <p>{t("AdminSystem.vpsDataIsUnavailableCheckTheMonitoringTimer")}</p></section>;
  const age = Date.parse(checkedAt) / 1000 - host.checkedAt;
  const stale = age > 900 || age < -60;
  return <section className={card}>
    <div className={line}><h3 className={title}>{t("AdminSystem.serverAndBackups")}</h3><Status ok={!stale} good={t("AdminSystem.upToDate")} bad={t("AdminSystem.outOfDate")} /></div>
    <p>{t("AdminSystem.vpsMeasurement")} {date(host.checkedAt)}</p>
    {stale ? <p>{t("AdminSystem.checkTheTimerOnTheServerCurrentStatus")}</p> : <>
      {([[t("AdminSystem.diskUsed"), host.diskPercent], [t("AdminSystem.memoryUsed"), host.memoryPercent]] as const).map(([label, value]) =>
        <div key={label}><div className={line}>{label}<strong>{pct(value)}</strong></div>
          {value != null && <progress aria-label={label} max={100} value={value} />}</div>)}
      <div className={line}>{t("AdminSystem.loadPerCore5Min")}<strong>{host.loadPerCore == null ? "—" : num.format(host.loadPerCore)}</strong></div>
      <div className={line}>{t("AdminSystem.s3Backup")}<Status ok={host.backupOK} good={t("AdminSystem.verified")} bad={t("AdminSystem.unverified")} /></div>
      <p>{t("AdminSystem.garageAndSupport")} {date(host.backupAt)}</p>
      <div className={line}>{t("AdminSystem.supportBot")}<Status ok={host.supportOK} /></div>
      <div className={line}>{t("AdminSystem.yandexCloudTimer")}<Status ok={host.monitorOK} good={t("AdminSystem.online")} /></div>
      <div className={line}>{t("AdminSystem.activeAlerts")}<strong>{host.activeAlerts}</strong></div>
      <div className={line}>{t("AdminSystem.queuedNotifications")}<strong>{host.pendingAlerts}</strong></div>
    </>}
    <Traffic history={host.history} />
  </section>;
}

function Services({ sqlite, reminders: rem, telegramPoller: bot, operator: op, workers }: AdminOpsResponse) {
  const q = op.reminderQueue;
  const postgres = sqlite.journalMode === "postgres";
  return <section className={card}>
    <h3 className={title}>{t("AdminSystem.services")}</h3>
    <div className={line}>{postgres ? t("AdminSystem.postgresDatabase") : t("AdminSystem.sqliteDatabase")}<Status ok={sqlite.status === "ok"} good={ms(sqlite.latencyMs)} /></div>
    {!postgres && <p>{t("AdminSystem.wal")} {mb(op.sqliteWalBytes)}</p>}
    <div className={line}>{t("AdminSystem.mainBot")}<Status ok={bot.enabled && bot.running && !bot.stale && !bot.consecutiveErrors} bad={bot.enabled ? t("AdminSystem.needsAttention") : t("AdminSystem.disabled")} /></div>
    <p>{t("AdminSystem.lastPoll")} {date(bot.lastPollAt)}</p>
    <div className={line}>{t("AdminSystem.reminders")}<Status ok={rem.enabled && rem.running && !rem.stale && !rem.consecutiveErrors}
      good={rem.inQuietHours ? t("AdminSystem.quietHours") : t("AdminSystem.healthy")} bad={rem.enabled ? t("AdminSystem.needsAttention") : t("AdminSystem.disabled2")} /></div>
    <p>{t("AdminSystem.lastCheck")} {date(rem.lastSuccessAt)}</p>
    {q ? <>
      <div className={line}>{t("AdminSystem.dueJobs")}<strong>{q.due}</strong></div>
      <div className={line}>{t("AdminSystem.pendingSending")}<strong>{q.pending} / {q.sending}</strong></div>
      <div className={line}>{t("AdminSystem.stuckOutcomeUnknown")}<strong>{q.stuck} / {q.uncertain}</strong></div>
      {q.stuck + q.uncertain > 0 && <p className="sys-warning">{t("AdminSystem.verifyDeliveryBeforeRetrying")}</p>}
    </> : <p>{t("AdminSystem.reminderQueueDataIsUnavailable")}</p>}
    <div className={line}>{t("AdminSystem.receiptRecognition")}<strong>{op.ocrCapacity ? t("AdminSystem.ocrbusyOfOcrCapacityInUse", { ocrBusy: op.ocrBusy, ocrCapacity: op.ocrCapacity }) : t("AdminSystem.disabled3")}</strong></div>
    {!!workers?.length && <details><summary>{t("AdminSystem.backgroundWorkers")}</summary>{workers.map(w =>
      <div className={line} key={w.name}><span>{w.name} {t("AdminSystem.restarts")} {w.restarts}</span><Status ok={w.status === "ok"} bad={w.enabled ? t("AdminSystem.needsAttention") : t("AdminSystem.disabled")} /></div>)}</details>}
  </section>;
}

function Overview({ report }: { report: AdminOpsResponse }) {
  const g = report.goldenSignals;
  return <>
    <section className={`${card} sys-overview`}>
      <div className={line}><h2 className={title}>{t("AdminSystem.systemStatus")}</h2><Status ok={report.status === "ok"} good={t("AdminSystem.appIsOperational")} bad={t("AdminSystem.issuesDetected")} /></div>
      <p>{new Date(report.checkedAt).toLocaleTimeString(locale)} {t("AdminSystem.refreshesEvery30S")}</p>
      {g && <dl className="grid grid-cols-2 gap-[14px] min-[700px]:grid-cols-4">
        <div><dt>{t("AdminSystem.requests5Min")}</dt><dd className={metric}>{num.format(g.window5mRequests)}</dd></div>
        <div><dt>{t("AdminSystem.5xxErrors5Min")}</dt><dd className={metric}>{g.window5mErrors5xx}</dd></div>
        <div><dt>{t("AdminSystem.responseTimeP95")}</dt><dd className={metric}>{ms(g.latencyP95Ms)}</dd></div>
        <div><dt>{t("AdminSystem.openIssues")}</dt><dd className={metric}>{report.openErrorIssues}</dd></div>
      </dl>}
      {g && <details><summary>{t("AdminSystem.sinceStartup")} {Math.floor(g.uptimeSeconds / 3600)} {t("AdminSystem.h")} {Math.floor(g.uptimeSeconds / 60) % 60} {t("AdminSystem.min")}</summary>
        <div className={line}>{t("AdminSystem.requests5xxPanics")}<strong>{num.format(g.totalRequests)} / {g.errors5xxTotal} / {g.panicsTotal}</strong></div>
        <div className={line}>{t("AdminSystem.responseTimeP50P95P99")}<strong>{ms(g.latencyP50Ms)} / {ms(g.latencyP95Ms)} / {ms(g.latencyP99Ms)}</strong></div>
        <div className={line}>{t("AdminSystem.goHeapMemory")}<strong>{mb(g.heapAllocBytes)}</strong></div>
      </details>}
    </section>
    <div className={`sys-grid ${stack} min-[700px]:grid-cols-2 min-[700px]:items-start`}><Host {...report} /><Services {...report} /></div>
  </>;
}

export function AdminSystem({ userId, enabled }: { userId: number; enabled: boolean }) {
  const options = { enabled, gcTime: 0, retry: false, refetchInterval: 30_000, networkMode: "always" } as const;
  const report = useQuery({ ...options, queryKey: [...queryKeys.admin(userId), "ops"], queryFn: ({ signal }) => api.adminOps(signal) });
  const errors = useQuery({ ...options, queryKey: [...queryKeys.admin(userId), "errors"], queryFn: ({ signal }) => api.adminErrors(signal) });
  const issues = errors.data?.items;
  return <div className={`admin-system tnum ${stack} text-[length:var(--text-label)]`}>
    {enabled && (report.isError ? <p role="alert">{t("AdminSystem.couldNotLoadSystemStatusSelectRefresh")}</p>
      : report.data ? <Overview report={report.data} /> : <p role="status">{t("AdminSystem.checkingServices")}</p>)}
    {enabled && <section className={card}>
      <h3 className={title}>{t("AdminSystem.openIssues")}</h3>
      {errors.isError ? <p role="alert">{t("AdminSystem.couldNotLoadIssuesSelectRefresh")}</p>
        : !issues ? <p>{t("AdminSystem.loadingIssues")}</p> : !issues.length ? <p>{t("AdminSystem.noOpenIssues")}</p> : <>
          <p>{t("AdminSystem.groupsShown")} {issues.length} {t("AdminSystem.newestFirst")}</p>
          {issues.map(issue => <details key={issue.id}>
            <summary>#{issue.id} · {issue.title} · ×{issue.occurrences}</summary>
            <p>{issue.source} · {issue.level}</p>
            <p>{t("AdminSystem.firstSeen")} {date(issue.firstSeenAt)} {t("AdminSystem.lastSeen")} {date(issue.lastSeenAt)}</p>
          </details>)}
        </>}
    </section>}
    <section className={card}><h3 className={title}>{t("AdminSystem.costsAndManagement")}</h3>
      <p>{t("AdminSystem.viewChargesAndInvoicesInTheProvidersDashboards")}</p>
      <div className="sys-links flex flex-wrap items-center justify-start gap-x-[18px] [&_a]:py-3 [&_a]:font-[number:var(--fw-semibold)] [&_a]:text-content">
        <a href="https://center.yandex.cloud/billing/accounts" target="_blank" rel="noreferrer">{t("AdminSystem.yandexCloud")}</a>
        <a href="https://my.aeza.net/" target="_blank" rel="noreferrer">VPS · Aeza ↗</a>
        <a href="https://github.com/settings/billing" target="_blank" rel="noreferrer">GitHub Billing ↗</a>
      </div>
    </section>
  </div>;
}
