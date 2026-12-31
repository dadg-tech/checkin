import { t } from '../lib/i18n.ts';
import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import type { CreateMcpTokenResponse, McpScope, McpToken } from "@shared/types";
import { flushSync } from "react-dom";
import { useAppInfo } from "../lib/app-info.ts";
import { api, getErrorMessage } from "../lib/api.ts";
import { getTelegramWebApp, isTelegramMiniApp } from "../lib/telegram.ts";
import { Icon } from "../ui/Icon.tsx";
import { ActiveTokensList, CopyField, formatTokenDate, type TokenAction, type TokenListState } from "./TokenControls.tsx";

const scopeOptions: { scope: McpScope; label: string; detail: string }[] = [
  { scope: "write", label: t("McpAccessSection.addRecords"), detail: t("McpAccessSection.viewTheCarListAndLogExpensesMaintenance") },
  { scope: "read", label: t("McpAccessSection.historyAndExpenses"), detail: t("McpAccessSection.viewCarsSpendingMaintenanceIssuesTheSymptomDiary") },
  { scope: "edit_expenses", label: t("McpAccessSection.editAndDeleteExpenses"), detail: t("McpAccessSection.editAndDeleteExpensesFamilyGarageEditorsCan") },
  { scope: "edit_car", label: t("McpAccessSection.carProfileAndCover"), detail: t("McpAccessSection.changeTheNameTrimRegistrationPlateVINVehicle") },
  { scope: "import_expenses", label: t("McpAccessSection.importExpenses"), detail: t("McpAccessSection.reviewStatementsAddExpensesInBulkAndUndo") },
  { scope: "attachments", label: t("McpAccessSection.filesAndReceipts"), detail: t("McpAccessSection.uploadViewAttachDeleteAndRestoreFiles") },
  { scope: "edit_records", label: t("McpAccessSection.logbookAndOdometer"), detail: t("McpAccessSection.editMaintenanceAndOdometerEntriesDeleteMaintenanceEntries") },
  { scope: "manage_records", label: t("McpAccessSection.vehicleMaintenance"), detail: t("McpAccessSection.manageTyresRemindersServicingIssuesPartsWarrantiesInspections") },
  { scope: "manage_cars", label: t("McpAccessSection.carsInGarage"), detail: t("McpAccessSection.setUpANewGarageAddCarsArchive") },
  { scope: "passport", label: t("McpAccessSection.vehicleDetailsAndVIN"), detail: t("McpAccessSection.viewVINsAllVehicleDetailsAndInsurancePolicies") },
  { scope: "edit_passport", label: t("McpAccessSection.editVehicleDetails"), detail: t("McpAccessSection.editVehicleDetailsPurchaseInformationAndInsuranceAlso") },
  { scope: "manage", label: t("McpAccessSection.manageTasks"), detail: t("McpAccessSection.rescheduleAndCompleteMaintenanceCloseIssuesAndCreate") },
];

const vehicleScopes = new Set<McpScope>(["edit_car", "manage_cars", "passport", "edit_passport"]);
const scopeGroups = [
  { title: t("McpAccessSection.recordPermissions"), options: scopeOptions.filter(({ scope }) => scope !== "read" && !vehicleScopes.has(scope)) },
  { title: t("McpAccessSection.vehiclePermissions"), options: scopeOptions.filter(({ scope }) => vehicleScopes.has(scope)) },
];

function scopeNames(scopes: McpScope[] = ["write"]) {
  return scopeOptions.filter(({ scope }) => scopes.includes(scope)).map(({ label }) => label).join(" · ");
}

const clients = ["ChatGPT", "Grok Bot", "ГигаЧат"] as const;
type Client = typeof clients[number];

function clientLabel(client: Client) {
  return client === "ГигаЧат" ? t("McpAccessSection.gigachat") : client;
}

function ClientSetup({ url: serverLink, client, onChange }: { url: string; client: Client; onChange: (name: Client) => void }) {
  const [notice, setNotice] = useState("");
  const garageLink = useAppInfo()?.mcpSitesUrl;
  const chatGPT = client === "ChatGPT";
  const giga = client === "ГигаЧат";
  const prompt = t("McpAccessSection.helpMeConnectMyCheckInGarageIf") +
    (chatGPT && garageLink ? t("McpAccessSection.ifSignInIsRequiredShareThisLink", { garageLink: garageLink })
      : t("McpAccessSection.ifSetupIsRequiredHelpMeConnectServerLink", { serverLink: serverLink, value: chatGPT ? "ChatGPT" : giga ? "GigaAgent" : "Grok Bot" }));
  const href = giga ? "https://giga.chat/" :
    (chatGPT ? "https://chatgpt.com/" : "https://grok.com/") + "?q=" + encodeURIComponent(prompt);

  function openLink(event: React.MouseEvent<HTMLAnchorElement>) {
    const telegram = getTelegramWebApp();
    if (isTelegramMiniApp() && telegram?.openLink) {
      telegram.openLink(event.currentTarget.href);
      event.preventDefault();
    }
  }

  return (
    <div className="mcp-setup grid grid-cols-1 gap-2">
      <div className="mini-seg" role="group" aria-label={t("McpAccessSection.chooseAnAssistant")}>
        {clients.map((name) => (
          <button type="button" key={name} aria-pressed={client === name} onClick={() => {
            onChange(name);
            setNotice("");
          }}>{clientLabel(name)}</button>
        ))}
      </div>
      <p>{chatGPT
        ? t("McpAccessSection.askHowMuchYouSpentOnFuelLog")
        : t("McpAccessSection.askTheAssistantToConnectYourGarageAnd")}</p>
      <a className="automation-download assistant-launch" href={href} target="_blank" rel="noopener noreferrer" onClick={event => {
        if (giga) {
          const copy = navigator.clipboard?.writeText(prompt);
          if (copy) void copy.then(() => setNotice(t("McpAccessSection.messageCopiedPasteItIntoTheChat")), () => setNotice(t("McpAccessSection.openThePreparedMessageBelowAndCopyIt")));
          else setNotice(t("McpAccessSection.openThePreparedMessageBelowAndCopyIt"));
        }
        openLink(event);
      }}>{giga ? t("McpAccessSection.copyAndOpenGigaChat") : t("McpAccessSection.openInClient", { client: client })}</a>
      <p>{giga ? t("McpAccessSection.pasteThePreparedMessageIntoTheChat") : t("McpAccessSection.theChatOpensWithARequestToConnect")} {t("McpAccessSection.youApproveAccessYourself")}</p>
      <details key={client}>
        <summary>{t("McpAccessSection.ifTheChatOpenedWithoutAMessage")}</summary>
        <CopyField label={t("McpAccessSection.messageForTheAssistant")} value={prompt} multiline onFeedback={setNotice} />
      </details>
      {chatGPT && garageLink ? (
        <>
          <a className="assistant-link" href={garageLink} onClick={openLink} target="_blank" rel="noopener noreferrer">{t("McpAccessSection.connectYourGarageThroughTelegram")}</a>
          <p>{t("McpAccessSection.ifYourGarageIsAlreadyConnectedSelectAllow")}</p>
        </>
      ) : null}
      <details key={client + "-manual"}>
        <summary>{t("McpAccessSection.setUpManually")}</summary>
        <p>{chatGPT ? t("McpAccessSection.ifCheckInIsMissingFromTheList")
          : giga ? t("McpAccessSection.inGigaAgentOpenConnectorsCustomConnectorPasteThe")
          : t("McpAccessSection.inGrokBotSettingsEnterTheAddressBelow")}</p>
        <CopyField label={t("McpAccessSection.garageAddress")} value={serverLink} onFeedback={setNotice} />
        <p>{t("McpAccessSection.codexCliPassportEditsRequireBothPassportAndEditPassport")}</p>
        {client === "Grok Bot" && (
          <a className="automation-download" href="/checkin-grok-bot.zip" download onClick={openLink}>
            {t("McpAccessSection.downloadGrokBotPluginZip")}
          </a>
        )}
      </details>
      {notice ? <p role="status">{notice}</p> : null}
    </div>
  );
}

function TokenDetails({ item }: { item: McpToken }) {
  const remaining = Date.parse(item.expiresAt) - Date.now();
  return (
    <>
      <p>{scopeNames(item.scopes)}</p>
      <p>{item.lastUsedAt
        ? <>{t("McpAccessSection.lastUsed")} <time dateTime={item.lastUsedAt}>{formatTokenDate(item.lastUsedAt)}</time></>
        : t("McpAccessSection.noUsageData")}</p>
      {remaining > 0 && remaining <= 7 * 86_400_000 && <p className="mcp-expiring">{t("McpAccessSection.accessExpiresWithinAWeekReconnectTheAssistant")}</p>}
    </>
  );
}

export function McpAccessSection({ isOnline, readOnly, initiallyOpen = false }: { isOnline: boolean; readOnly: boolean; initiallyOpen?: boolean }) {
  const panelId = useId();
  const [expanded, setExpanded] = useState(initiallyOpen);
  const [opened, setOpened] = useState(initiallyOpen);
  return (
    <section className="form-group" aria-label={t("McpAccessSection.assistants")}>
      {initiallyOpen ? <h3 className="integration-heading">{t("McpAccessSection.chatAssistants")}</h3> : <button
        type="button"
        className="disclosure-btn mcp-toggle"
        aria-expanded={expanded}
        aria-controls={panelId}
        onClick={() => { setExpanded(!expanded); setOpened(true); }}
      >
        {t("McpAccessSection.chatAssistants")}
        <span className="chevron" aria-hidden="true"><Icon name="next" size={12} weight="bold" /></span>
      </button>}
      <div id={panelId} hidden={!expanded}>
        {opened && <McpTokenPanel isOnline={isOnline} readOnly={readOnly} expanded={expanded} />}
      </div>
    </section>
  );
}

// Server IDs start at 1, so no row in the list matches this one.
const ALL_CONNECTIONS = 0;

function McpTokenPanel({ isOnline, readOnly, expanded }: { isOnline: boolean; readOnly: boolean; expanded: boolean }) {
  const nameId = useId();
  const [client, setClient] = useState<Client>("ChatGPT");
  const oauth = client !== "ГигаЧат";
  const [list, setList] = useState<TokenListState<McpToken>>(null);
  const [loadError, setLoadError] = useState("");
  const [loading, setLoading] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [issued, setIssued] = useState<CreateMcpTokenResponse | null>(null);
  const [chosenScopes, setScopes] = useState<McpScope[] | null>(null);
  const scopes: McpScope[] = chosenScopes ?? ["read"];
  const [action, setAction] = useState<TokenAction | null>(null);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const nameRef = useRef<HTMLInputElement>(null);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const issuedRef = useRef<HTMLDivElement>(null);
  const revokeAllRef = useRef<HTMLButtonElement>(null);
  const confirmingAll = action !== null && "id" in action && action.id === ALL_CONNECTIONS;
  const url = new URL("/api/v1/mcp", window.location.origin).href;
  const items = list && "items" in list ? list.items : null;
  const chatGPT = items?.find(item => item.oauthClientId === "checkin-chatgpt-sites") ?? items?.find(item => item.oauthClientId === "checkin-chatgpt");
  const pending = action?.kind === "issue" || action?.kind === "revoke";

  function permission({ scope, label, detail }: typeof scopeOptions[number]) {
    return <label key={scope}>
      <input type="checkbox" checked={scopes.includes(scope)} onChange={(event) => {
        const updated = new Set(scopes);
        if (event.target.checked) {
          updated.add(scope);
          if (scope === "edit_passport") updated.add("passport");
        } else {
          updated.delete(scope);
          if (scope === "passport") updated.delete("edit_passport");
        }
        setScopes([...updated]);
      }} />
      <span><strong>{label}</strong><small>{detail}</small></span>
    </label>;
  }

  useEffect(() => {
    if (!isOnline || !expanded) {
      setLoading(false);
      setAction(current => current?.kind === "confirm" ? null : current);
      return;
    }
    const controller = new AbortController();
    setLoading(true);
    void api.getMcpTokens(controller.signal).then(
      (response) => {
        if (controller.signal.aborted) return;
        setList({ items: response.items.map(item =>
          item.oauthClientId === "checkin-chatgpt-sites" ? { ...item, name: t("McpAccessSection.checkInInChatGPT") } : item,
        ) });
        setLoadError("");
        setLoading(false);
      },
      (err) => {
        if (controller.signal.aborted) return;
        setLoadError(getErrorMessage(err));
        setLoading(false);
      },
    );
    return () => controller.abort();
  }, [attempt, expanded, isOnline]);

  useEffect(() => {
    if (!issued) return;
    if (expanded) issuedRef.current?.scrollIntoView({ block: "nearest" });
    else {
      setIssued(null);
      setNotice("");
    }
  }, [issued, expanded]);

  async function issue(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!isOnline || loading || readOnly || oauth || !items || action || !scopes.length) return;
    const name = nameRef.current!.value.trim();
    if (!name) {
      setError(t("McpAccessSection.enterAConnectionName"));
      nameRef.current?.focus();
      return;
    }
    setError("");
    setNotice("");
    setAction({ kind: "issue" });
    try {
      const created = await api.createMcpToken({ name, scopes });
      setIssued(created);
      setList({ items: [created.item, ...items] });
      setScopes(null);
      if (nameRef.current) nameRef.current.value = "";
    } catch (err) {
      setError(getErrorMessage(err));
    } finally {
      setAction(null);
    }
  }

  async function revoke(item: McpToken) {
    if (!isOnline || loading || !items || action?.kind !== "confirm" || action.id !== item.id) return;
    setError("");
    setNotice("");
    setAction({ kind: "revoke", id: item.id });
    try {
      await api.deleteMcpToken(item.id);
      if (issued?.item.id === item.id) setIssued(null);
      setList({ items: items.filter(({ id }) => id !== item.id) });
      setAction(null);
      setNotice(t("McpAccessSection.accessForNameDisabled", { name: item.name }));
      (nameRef.current ?? headingRef.current)?.focus();
    } catch (err) {
      setError(getErrorMessage(err));
      setAction({ kind: "confirm", id: item.id });
    }
  }

  async function revokeAll() {
    if (!isOnline || loading || !items?.length || action?.kind !== "confirm" || action.id !== ALL_CONNECTIONS) return;
    setError("");
    setNotice("");
    setAction({ kind: "revoke", id: ALL_CONNECTIONS });
    try {
      await api.deleteAllMcpTokens();
      setIssued(null);
      setList({ items: [] });
      setAction(null);
      setNotice(t("McpAccessSection.allConnectionsDisabled"));
      headingRef.current?.focus();
    } catch (err) {
      setError(getErrorMessage(err));
      setAction({ kind: "confirm", id: ALL_CONNECTIONS });
    }
  }

  return (
    <div className="mcp-panel">
      <ClientSetup url={url} client={client} onChange={next => {
        if (client !== next) {
          setClient(next);
          setScopes(null);
        }
      }} />

      {!isOnline && <p role="status">{items ? t("R5Account.mcpOfflineCached") : t("R5Account.mcpOffline")}</p>}
      {isOnline && loadError && <div role="alert" className="sheet-error-box">
        <span>{items ? t("R5Account.mcpCached") : loadError}</span>
        <button type="button" className="sheet-retry-btn min-h-tap shrink-0" disabled={loading || !!action}
          onClick={() => setAttempt(value => value + 1)}>{t("TokenControls.retry")}</button>
      </div>}
      {client === "ChatGPT" && items && (
        <div className="mcp-setup grid grid-cols-1 gap-2">
          <p role="status">{chatGPT
            ? chatGPT.lastUsedAt ? t("McpAccessSection.lastRequestFormatTokenDate", { formatTokenDate: formatTokenDate(chatGPT.lastUsedAt) }) : t("McpAccessSection.accessGrantedNoRequestsYet")
            : t("McpAccessSection.noChatGPTConnectionsYet")}</p>
          <button type="button" className="sheet-nav-btn" disabled={!isOnline || loading || !!action} onClick={() => setAttempt(n => n + 1)}>{t("McpAccessSection.refreshStatus")}</button>
        </div>
      )}
      {readOnly ? <p>{t("McpAccessSection.inReadOnlyModeYouCanUseOr")}</p> : !oauth && <form onSubmit={(event) => void issue(event)} className="mcp-form">
        <label htmlFor={nameId}>{t("McpAccessSection.connectionName")}</label>
        <input ref={nameRef} id={nameId} name="name" type="text" required autoComplete="off" placeholder={clientLabel(client)} disabled={action?.kind === "issue"} />
        <fieldset className="mcp-scopes" disabled={pending}>
          <legend>{t("McpAccessSection.permissions")}</legend>
          <p>{t("McpAccessSection.theSelectedPermissionsApplyToAllCarsIn")}</p>
          {scopeOptions.filter(({ scope }) => scope === "read").map(permission)}
          {scopeGroups.map(({ title, options }) => {
            const enabled = options.filter(({ scope }) => scopes.includes(scope));
            return <details key={title}>
              <summary className="min-h-tap cursor-pointer py-3">
                {title}
                {enabled.length > 0 && <small>{enabled.map(({ label }) => label).join(" · ")}</small>}
              </summary>
              {options.map(permission)}
            </details>;
          })}
          {!scopes.length ? <p role="status">{t("McpAccessSection.selectAtLeastOnePermission")}</p> : null}
        </fieldset>
        <button type="submit" className="odo-save-btn min-h-tap shrink-0" disabled={!isOnline || loading || !items || action !== null || !scopes.length}>
          {action?.kind === "issue" ? t("McpAccessSection.creating") : t("McpAccessSection.createKey")}
        </button>
      </form>}

      {issued && !oauth ? (
        <div ref={issuedRef} className="mcp-issued">
          <strong>{issued.item.name}</strong>
          <p>{scopeNames(issued.item.scopes)}</p>
          <p role="status">{t("McpAccessSection.copyTheKeyNowUseItInGigaChat")}</p>
          <CopyField label={t("McpAccessSection.gigachatKey")} value={issued.token} onFeedback={setNotice} />
        </div>
      ) : null}
      {notice ? <p role="status">{notice}</p> : null}
      {error ? <div role="alert" className="sheet-error-box">{error}</div> : null}

      <h3 ref={headingRef} tabIndex={-1}>{t("McpAccessSection.yourConnections")}</h3>
      {(items || (isOnline && !loadError)) && <ActiveTokensList
        connections
        isOnline={isOnline && !loading}
        list={list}
        action={action}
        onRetry={() => setAttempt(n => n + 1)}
        onConfirmStart={(id) => {
          setError("");
          setAction({ kind: "confirm", id });
        }}
        onConfirmCancel={() => {
          setAction(null);
          setError("");
        }}
        onRevoke={(item) => void revoke(item)}
        getConfirmText={(item) => t("McpAccessSection.disableNameTheAssistantWillLoseAccessTo", { name: item.name })}
        renderBadge={(item) => <TokenDetails item={item} />}
      />}
      {items && items.length > 0 && (confirmingAll ? (
        <div className="mcp-confirm">
          <p>{t("McpAccessSection.disableAllConfirmation")}</p>
          <button type="button" className="odo-save-btn min-h-tap shrink-0" autoFocus disabled={pending} onClick={() => {
            flushSync(() => {
              setAction(null);
              setError("");
            });
            revokeAllRef.current?.focus();
          }}>{t("TokenControls.cancel")}</button>
          <button type="button" className="inline-danger-btn" disabled={pending || !isOnline || loading} onClick={() => void revokeAll()}>
            {pending ? t("TokenControls.disconnecting") : t("McpAccessSection.disableAll")}
          </button>
        </div>
      ) : (
        <button ref={revokeAllRef} type="button" className="inline-danger-btn" disabled={pending || !isOnline || loading} onClick={() => {
          setError("");
          setNotice("");
          setAction({ kind: "confirm", id: ALL_CONNECTIONS });
        }}>{t("McpAccessSection.disableMcpEverywhere")}</button>
      ))}
    </div>
  );
}
