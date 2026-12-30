import { displayCarName } from "../lib/car-name.ts";
import { t } from '../lib/i18n.ts';
import { useEffect, useId, useMemo, useRef, useState, type FormEvent } from "react";
import type { AutomationToken, AutomationTokenScope, CarOption, CreateAutomationTokenResponse } from "@shared/types";
import { createCarApi, getErrorMessage } from "../lib/api.ts";
import { getTelegramWebApp, isTelegramMiniApp } from "../lib/telegram.ts";
import { Icon } from "../ui/Icon.tsx";
import { ActiveTokensList, CopyField, type TokenAction, type TokenListState } from "./TokenControls.tsx";

const integrations = {
  fuel: {
    name: t("AutomationAccessSection.iosShortcut"), access: t("AutomationAccessSection.fillUpsOnly"),
    file: "/checkin-fuel.shortcut", filename: t("AutomationAccessSection.checkInFillUpShortcut"),
    download: t("AutomationAccessSection.addIOSShortcut"), issue: t("AutomationAccessSection.createFillUpKey"),
  },
  watch: {
    name: "Apple Watch", access: t("AutomationAccessSection.expensesFillUpsOdometerReadingsAndSymptoms"),
    file: "/checkin-watch.shortcut", filename: t("AutomationAccessSection.logToCheckInShortcut"),
    download: t("AutomationAccessSection.downloadLogToCheckIn"), issue: t("AutomationAccessSection.createAppleWatchKey"),
  },
  odometer: {
    name: "Home Assistant", access: t("AutomationAccessSection.odometerReadingsOnly"),
    file: "/checkin-odometer.yaml", filename: "checkin-odometer.yaml",
    download: t("AutomationAccessSection.downloadHomeAssistantConfiguration"), issue: t("AutomationAccessSection.createOdometerKey"),
  },
  notice: {
    name: t("AutomationAccessSection.bankNotifications"), access: t("AutomationAccessSection.bankNotificationsAccess"),
    file: "/checkin-notice.shortcut", filename: t("AutomationAccessSection.checkInBankNoticeShortcut"),
    download: t("AutomationAccessSection.downloadBankNoticeShortcut"), issue: t("AutomationAccessSection.createNoticeKey"),
  },
  widget: {
    name: t("AutomationAccessSection.widget"), access: t("AutomationAccessSection.widgetAccess"),
    file: "/checkin-widget.shortcut", filename: t("AutomationAccessSection.checkInQuickSummaryShortcut"),
    download: t("AutomationAccessSection.downloadQuickSummaryShortcut"), issue: t("AutomationAccessSection.createWidgetKey"),
  },
  telemetry: {
    name: t("AutomationAccessSection.telemetry"), access: t("AutomationAccessSection.telemetryAccess"),
    file: "", filename: "",
    download: "", issue: t("AutomationAccessSection.createTelemetryKey"),
  },
} as const satisfies Record<AutomationTokenScope, {
  name: string; access: string; file: string; filename: string; download: string; issue: string;
}>;

const integrationScopes = ["fuel", "watch", "odometer", "notice", "widget", "telemetry"] as const;

interface Props {
  car: CarOption;
  isOnline: boolean;
  readOnly: boolean;
  initiallyOpen?: boolean;
}

export function AutomationAccessSection(props: Props) {
  const panelId = useId();
  const [expanded, setExpanded] = useState(props.initiallyOpen ?? false);
  const [opened, setOpened] = useState(props.initiallyOpen ?? false);
  const sectionRef = useRef<HTMLElement>(null);
  useEffect(() => {
    if (expanded && !props.initiallyOpen) sectionRef.current?.scrollIntoView({ block: "start" });
  }, [expanded, props.initiallyOpen]);

  if (props.car.accessRole !== "owner") return null;

  return (
    <section ref={sectionRef} className="form-group" aria-label={t("AutomationAccessSection.shortcutsAndSmartHome")}>
      {!props.initiallyOpen && <button type="button" className="disclosure-btn mcp-toggle" aria-expanded={expanded}
        aria-controls={panelId} onClick={() => { setExpanded(!expanded); setOpened(true); }}>
        {t("AutomationAccessSection.shortcutsAndSmartHome")}
        <span className="chevron" aria-hidden="true"><Icon name="next" size={12} weight="bold" /></span>
      </button>}
      <div id={panelId} hidden={!expanded}>
        {opened && <AutomationTokenPanel key={props.car.id} {...props} expanded={expanded} />}
      </div>
    </section>
  );
}

function AutomationTokenPanel({ car, isOnline, readOnly, expanded }: Props & { expanded: boolean }) {
  const carApi = useMemo(() => createCarApi(car.id), [car.id]);
  const [scope, setScope] = useState<AutomationTokenScope>("fuel");
  const [list, setList] = useState<TokenListState<AutomationToken>>(null);
  const [attempt, setAttempt] = useState(0);
  const [issued, setIssued] = useState<CreateAutomationTokenResponse | null>(null);
  const [action, setAction] = useState<TokenAction | null>(null);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const nameRef = useRef<HTMLInputElement>(null);
  const issuedRef = useRef<HTMLDivElement>(null);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const config = integrations[scope];
  const fuel = scope === "fuel";
  const downloadable = Boolean(config.file);
  const hookPath = scope === "notice" ? "bank-notice" : scope === "widget" ? "widget-summary" : scope;
  const endpoint = new URL(`/api/v1/hooks/${hookPath}`, window.location.origin).href;
  const obdTripsEndpoint = new URL("/api/v1/hooks/obd-trips", window.location.origin).href;
  const items = list && "items" in list ? list.items : null;

  useEffect(() => {
    if (!isOnline) return;
    const controller = new AbortController();
    setList(null);
    void carApi.getAutomationTokens(controller.signal).then(
      (response) => { if (!controller.signal.aborted) setList(response); },
      (err) => { if (!controller.signal.aborted) setList({ error: getErrorMessage(err) }); },
    );
    return () => controller.abort();
  }, [carApi, attempt, isOnline]);

  useEffect(() => {
    if (!issued) return;
    if (expanded) issuedRef.current?.scrollIntoView({ block: "nearest" });
    else {
      // A one-time key is never part of the setup draft.
      setIssued(null);
      setNotice("");
    }
  }, [issued, expanded]);

  function select(next: AutomationTokenScope) {
    if (scope === next || action) return;
    setIssued(null);
    setNotice("");
    setError("");
    setScope(next);
  }

  async function issue(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (readOnly || !isOnline || !items || action) return;
    const name = nameRef.current?.value.trim();
    if (!name) {
      setError(t("AutomationAccessSection.enterAConnectionName"));
      nameRef.current?.focus();
      return;
    }
    setError("");
    setNotice("");
    setAction({ kind: "issue" });
    try {
      const created = await carApi.createAutomationToken({ name, scope });
      setIssued(created);
      setList({ items: [created.item, ...items] });
    } catch (err) {
      setError(getErrorMessage(err));
    } finally {
      setAction(null);
    }
  }

  async function revoke(item: AutomationToken) {
    if (!isOnline || !items || action?.kind !== "confirm" || action.id !== item.id) return;
    setError("");
    setNotice("");
    setAction({ kind: "revoke", id: item.id });
    try {
      await carApi.deleteAutomationToken(item.id);
      if (issued?.item.id === item.id) setIssued(null);
      setList({ items: items.filter(({ id }) => id !== item.id) });
      setAction(null);
      setNotice(t("AutomationAccessSection.connectionNameDisabled", { name: item.name }));
      headingRef.current?.focus();
    } catch (err) {
      setError(getErrorMessage(err));
      setAction({ kind: "confirm", id: item.id });
    }
  }

  return (
    <div className="mcp-panel automation-panel">
      <div className="mini-seg automation-choice" role="group" aria-label={t("AutomationAccessSection.loggingMethod")}>
        {integrationScopes.map((option) => (
          <button key={option} type="button" aria-pressed={scope === option} disabled={!!action}
            onClick={() => select(option)}>{integrations[option].name}</button>
        ))}
      </div>
      <p><strong dir="auto">{displayCarName(car.name)}</strong> · {config.access} {t("AutomationAccessSection.90Days")}</p>
      {!isOnline && <p role="status">{t("AutomationAccessSection.youReOfflineConnectToTheInternetTo")}</p>}
      {readOnly ? <p>{t("AutomationAccessSection.automatedLoggingIsPausedUntilAccessIsRestored")}</p> : fuel ? (
        <p>{t("AutomationAccessSection.createAKeyAndCopyTheConfigurationPaste")}</p>
      ) : scope === "watch" ? (
        <p>{t("AutomationAccessSection.createAKeyAndCopyTheConfigurationPaste2")}</p>
      ) : scope === "notice" ? (
        <p>{t("AutomationAccessSection.createANoticeKeyAndCopyTheEndpointAndToken")}</p>
      ) : scope === "widget" ? (
        <p>{t("AutomationAccessSection.createAWidgetKeyAndCopyTheEndpointAndToken")}</p>
      ) : scope === "telemetry" ? (
        <p>{t("AutomationAccessSection.createATelemetryKeyAndCopyTheEndpointAndToken")}</p>
      ) : (
        <>
          <p>{t("AutomationAccessSection.createAKeyDownloadTheHomeAssistantConfiguration")}</p>
          <p>{t("AutomationAccessSection.thePilotSendsOnlyTotalMileageAndThe")}</p>
          <details>
            <summary>{t("AutomationAccessSection.setUpHomeAssistantManually")}</summary>
            <p>{t("AutomationAccessSection.replace")} <code>sensor.car_odometer</code> {t("AutomationAccessSection.inTheConfigurationFileWithYourOdometerSensor")} <code>secrets.yaml</code>.</p>
            <CopyField label={t("AutomationAccessSection.odometerSubmissionURL")} value={endpoint} onFeedback={setNotice} />
          </details>
        </>
      )}
      {issued ? (
        <div className="mcp-issued" ref={issuedRef}>
          <p>{t("AutomationAccessSection.copyTheConfigurationNowTheKeyWillBe")}</p>
          {fuel ? (
            <>
              <CopyField label={t("AutomationAccessSection.iosShortcutConfiguration")} value={`${endpoint} ${issued.token}`} onFeedback={setNotice} />
              <details>
                <summary>{t("AutomationAccessSection.forYourOwnApp")}</summary>
                <CopyField label={t("AutomationAccessSection.fillUpSubmissionURL")} value={endpoint} onFeedback={setNotice} />
                <CopyField label={t("AutomationAccessSection.accessKey")} value={issued.token} onFeedback={setNotice} />
              </details>
            </>
          ) : scope === "watch" ? (
            <CopyField label={t("AutomationAccessSection.appleWatchConfiguration")} value={`${endpoint} ${issued.token}`} onFeedback={setNotice} />
          ) : scope === "notice" || scope === "widget" ? (
            <>
              <CopyField label={t("AutomationAccessSection.iosShortcutConfiguration")} value={`${endpoint} ${issued.token}`} onFeedback={setNotice} />
              <details>
                <summary>{t("AutomationAccessSection.forYourOwnApp")}</summary>
                <CopyField label={scope === "notice" ? t("AutomationAccessSection.bankNoticeURL") : t("AutomationAccessSection.widgetSummaryURL")}
                  value={endpoint} onFeedback={setNotice} />
                <CopyField label={t("AutomationAccessSection.accessKey")} value={issued.token} onFeedback={setNotice} />
              </details>
            </>
          ) : scope === "telemetry" ? (
            <>
              <CopyField label={t("AutomationAccessSection.obdTripsURL")} value={obdTripsEndpoint} onFeedback={setNotice} />
              <CopyField label={t("AutomationAccessSection.telemetrySnapshotURL")} value={endpoint} onFeedback={setNotice} />
              <CopyField label={t("AutomationAccessSection.accessKey")} value={issued.token} onFeedback={setNotice} />
            </>
          ) : (
            <>
              <CopyField label={t("AutomationAccessSection.odometerKey")} value={issued.token} onFeedback={setNotice} />
              <p>{t("AutomationAccessSection.enterTheURLIn")} <code>checkin_odometer_url</code>{t("AutomationAccessSection.andTheKeyPrefixedWith")} <code>Bearer </code> {t("AutomationAccessSection.in")} <code>checkin_odometer_auth</code>.</p>
            </>
          )}
        </div>
      ) : !readOnly && (
        <form className="mcp-form" onSubmit={(event) => void issue(event)}>
          <label>{t("AutomationAccessSection.connectionName")}
            <input key={scope} ref={nameRef} type="text" defaultValue={config.name} maxLength={80}
              autoComplete="off" disabled={action?.kind === "issue"} />
          </label>
          <button type="submit" className="odo-save-btn min-h-tap shrink-0" disabled={!isOnline || !items || !!action}>
            {action?.kind === "issue" ? t("AutomationAccessSection.creating") : config.issue}
          </button>
        </form>
      )}
      {notice && <p role="status">{notice}</p>}
      {error && <div role="alert" className="sheet-error-box">{error}</div>}
      {downloadable && (
        <a className="automation-download" href={config.file} download={config.filename}
          onClick={(event) => {
            const telegram = getTelegramWebApp();
            if (isTelegramMiniApp() && telegram?.openLink) {
              telegram.openLink(event.currentTarget.href);
              event.preventDefault();
            }
          }}>
          {config.download}
          <span aria-hidden="true">v1</span>
        </a>
      )}
      {fuel && <p>{t("AutomationAccessSection.openTheFileInShortcutsInstallUpdatesManually")}</p>}
      {scope === "watch" && <p>{t("AutomationAccessSection.openTheFileInShortcutsOnYourIPhone")}</p>}
      <h3 ref={headingRef} tabIndex={-1}>{t("AutomationAccessSection.activeConnections")}</h3>
      {(list || isOnline) && <ActiveTokensList
        connections
        list={list}
        action={action}
        isOnline={isOnline}
        onRetry={() => setAttempt((n) => n + 1)}
        onConfirmStart={(id) => { setError(""); setAction({ kind: "confirm", id }); }}
        onConfirmCancel={() => { setAction(null); setError(""); }}
        onRevoke={(item) => void revoke(item)}
        getConfirmText={(item) => t("AutomationAccessSection.disableNameThisKeyWillNoLongerWork", { name: item.name })}
        renderBadge={(item) => {
          const remaining = Date.parse(item.expiresAt) - Date.now();
          return <>
            <p>{integrations[item.scope].access}</p>
            {remaining > 0 && remaining <= 7 * 86_400_000 && <p className="mcp-expiring">{t("AutomationAccessSection.accessExpiresWithinAWeek")}</p>}
          </>;
        }}
      />}
    </div>
  );
}
