import { language, locale, t } from '../lib/i18n.ts';
import { useEffect, useId, useRef, useState } from "react";
import type {
  CarOption,
  InboundEmailDraft,
} from "@shared/types";
import { getErrorMessage } from "../lib/api.ts";
import { getCategoryMeta } from "../lib/categories.ts";
import { formatDateRu } from "../lib/date.ts";
import { formatKopecks, formatLiters } from "../lib/money.ts";
import {
  useConfirmInboundEmailDraftMutation,
  useCreateInboundEmailAddressMutation,
  useDeleteInboundEmailAddressMutation,
  useDismissInboundEmailDraftMutation,
  useInboundEmailQuery,
} from "../lib/queries.ts";
import { Icon } from "../ui/Icon.tsx";
import { CopyField, formatTokenDate } from "./TokenControls.tsx";

const receiptDate = new Intl.DateTimeFormat(locale, { day: "numeric", month: "short", timeZone: "UTC" });
const receiptSources: Record<string, string> = {
  "Уведомление банка": t("DocumentInbox.bankNotice"),
  "Яндекс Заправки": t("InboundEmailSection.yandexFuel"),
  "Платформа ОФД": t("InboundEmailSection.platformaOFD"),
  "Такском": t("InboundEmailSection.taxcom"),
  "Первый ОФД": t("InboundEmailSection.firstOFD"),
  "Контур.ОФД": t("InboundEmailSection.konturOFD"),
  "Яндекс ОФД": t("InboundEmailSection.yandexOFD"),
  "Автодор": t("InboundEmailSection.avtodor"),
  "ОФД": t("InboundEmailSection.fiscalDataOperator"),
  "Чек по почте": t("InboundEmailSection.emailReceipt"),
};

interface Props {
  car: CarOption;
  initiallyOpen?: boolean;
  isOnline: boolean;
  readOnly: boolean;
}

export function InboundEmailSection(props: Props) {
  const panelId = useId();
  const [expanded, setExpanded] = useState(props.initiallyOpen ?? false);
  const sectionRef = useRef<HTMLElement>(null);
  const { car, isOnline } = props;
  const statusQuery = useInboundEmailQuery(car.id, isOnline && car.accessRole === "owner");
  const createAddressMutation = useCreateInboundEmailAddressMutation(car.id);
  const deleteAddressMutation = useDeleteInboundEmailAddressMutation(car.id);
  const confirmDraftMutation = useConfirmInboundEmailDraftMutation(car.id);
  const dismissDraftMutation = useDismissInboundEmailDraftMutation(car.id);
  const [confirm, setConfirm] = useState<"rotate" | "delete" | null>(null);
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const status = statusQuery.data ?? null;

  useEffect(() => {
    if (expanded && !props.initiallyOpen) sectionRef.current?.scrollIntoView({ block: "start" });
  }, [expanded, props.initiallyOpen]);

  if (car.accessRole !== "owner") return null;

  if (statusQuery.isError && isOnline) return <div role="alert" className="sheet-error-box">
    <span>{t("More.receiptEmailLoadFailed")}</span>
    <button type="button" className="sheet-retry-btn min-h-tap shrink-0" disabled={statusQuery.isFetching}
      onClick={() => void statusQuery.refetch()}>{t("App.retry")}</button>
  </div>;

  if (!status || (!status.available && status.pendingDrafts.length === 0)) return null;

  function clearFeedback() {
    setError("");
    setNotice("");
  }

  async function createAddress(rotate: boolean) {
    if (!isOnline || busy || (rotate && props.readOnly)) return;
    clearFeedback();
    setBusy(rotate ? "rotate" : "create");
    try {
      await createAddressMutation.mutateAsync();
      setConfirm(null);
      setNotice(rotate
        ? t("InboundEmailSection.addressUpdatedMessagesSentToTheOldAddress")
        : t("InboundEmailSection.addressEnabledCopyItAndSetUpEmail"));
    } catch (err) {
      setError(getErrorMessage(err));
    } finally {
      setBusy("");
    }
  }

  async function deleteAddress() {
    if (!isOnline || busy) return;
    clearFeedback();
    setBusy("delete");
    try {
      await deleteAddressMutation.mutateAsync();
      setConfirm(null);
      setNotice(t("InboundEmailSection.addressDisabledMessagesSentToItWillNo"));
    } catch (err) {
      setError(getErrorMessage(err));
    } finally {
      setBusy("");
    }
  }

  async function confirmDraft(draft: InboundEmailDraft) {
    if (!isOnline || props.readOnly || busy) return;
    clearFeedback();
    setBusy(`save-${draft.id}`);
    try {
      await confirmDraftMutation.mutateAsync({ draftId: draft.id });
      setNotice(t("InboundEmailSection.expenseOfFormatKopecksSavedToTheLogbook", { formatKopecks: formatKopecks(draft.amountKopecks) }));
    } catch (err) {
      setError(getErrorMessage(err));
    } finally {
      setBusy("");
    }
  }

  async function dismissDraft(draft: InboundEmailDraft) {
    if (!isOnline || props.readOnly || busy) return;
    clearFeedback();
    setBusy(`hide-${draft.id}`);
    try {
      await dismissDraftMutation.mutateAsync(draft.id);
      setNotice(t("InboundEmailSection.draftHiddenTheExpenseWasDiscarded"));
    } catch (err) {
      setError(getErrorMessage(err));
    } finally {
      setBusy("");
    }
  }

  const pending = !!busy;
  const drafts = status.pendingDrafts;

  return (
    <section ref={sectionRef} className="form-group" aria-label={t("InboundEmailSection.electronicReceiptsByEmail")}>
      {!props.initiallyOpen && <button type="button" className="disclosure-btn mcp-toggle" aria-expanded={expanded}
        aria-controls={panelId} onClick={() => {
          const next = !expanded;
          setExpanded(next);
          if (next && isOnline) void statusQuery.refetch();
        }}>
        {t("InboundEmailSection.electronicReceiptsByEmail")}
        <span className="chevron" aria-hidden="true"><Icon name="next" size={12} weight="bold" /></span>
      </button>}
      <div id={panelId} hidden={!expanded}>
        {expanded && (
          <div className="mcp-panel automation-panel">
            <p><strong dir="auto">{car.name}</strong> {t("InboundEmailSection.receiptsFromEmail")}</p>
            {!isOnline && <p role="status">{t("InboundEmailSection.youReOfflineConnectToTheInternetTo")}</p>}
            {status.available && (status.address ? (
              <>
                <CopyField label={t("InboundEmailSection.receiptForwardingAddress")} value={status.address} onFeedback={setNotice} />
                <p>{t("InboundEmailSection.forwardReceiptsFromFiscalDataOperatorsYandexFuel")}</p>
                <details>
                  <summary>{t("InboundEmailSection.instructionsForYandexMailGmailAndCloudflare")}</summary>
                  <p><strong>{t("InboundEmailSection.yandexMail")}</strong> {t("InboundEmailSection.settingsMessageFiltersCreateFilterEnterTheSender")}</p>
                  <p><strong>Gmail:</strong> {t("InboundEmailSection.goToSettingsForwardingAndPOPIMAPAdd")}</p>
                  <p><strong>Cloudflare Email Routing:</strong> {t("InboundEmailSection.toForwardGmailWithoutVerificationRouteYourDomain")} <code>deploy/selfhost/cloudflare-inbound-worker.js</code>.</p>
                </details>
                {status.lastReceivedAt && (
                  <p>{t("InboundEmailSection.lastEmail")} <time dateTime={status.lastReceivedAt}>{formatTokenDate(status.lastReceivedAt)}</time></p>
                )}
                {confirm === "rotate" ? (
                  <div className="mcp-confirm">
                    <p>{t("InboundEmailSection.generateANewAddressTheOldAddressWill")}</p>
                    <button type="button" className="odo-save-btn min-h-tap shrink-0" disabled={pending} onClick={() => {
                      setConfirm(null);
                      clearFeedback();
                    }}>{t("InboundEmailSection.cancel")}</button>
                    <button type="button" className="odo-save-btn min-h-tap shrink-0" disabled={pending || !isOnline}
                      onClick={() => void createAddress(true)}>
                      {busy === "rotate" ? t("InboundEmailSection.refreshing") : t("InboundEmailSection.confirmUpdate")}
                    </button>
                  </div>
                ) : confirm === "delete" ? (
                  <div className="mcp-confirm">
                    <p>{t("InboundEmailSection.disableTheAddressMessagesSentToItWill")}</p>
                    <button type="button" className="odo-save-btn min-h-tap shrink-0" disabled={pending} onClick={() => {
                      setConfirm(null);
                      clearFeedback();
                    }}>{t("InboundEmailSection.cancel")}</button>
                    <button type="button" className="inline-danger-btn" disabled={pending || !isOnline}
                      onClick={() => void deleteAddress()}>
                      {busy === "delete" ? t("InboundEmailSection.disabling") : t("InboundEmailSection.confirmDisable")}
                    </button>
                  </div>
                ) : (
                  <div className="inbound-address-actions">
                    {!props.readOnly && (
                      <button type="button" className="sheet-nav-btn" disabled={pending || !isOnline}
                        onClick={() => { clearFeedback(); setConfirm("rotate"); }}>
                        {t("InboundEmailSection.updateAddress")}
                      </button>
                    )}
                    <button type="button" className="inline-danger-btn" disabled={pending || !isOnline}
                      onClick={() => { clearFeedback(); setConfirm("delete"); }}>
                      {t("InboundEmailSection.disable")}
                    </button>
                  </div>
                )}
                {props.readOnly && <p>{t("InboundEmailSection.inReadOnlyModeYouCanCopyOr")}</p>}
              </>
            ) : (
              <>
                <p>{t("InboundEmailSection.enableAnAddressForThisCarAndForward")}</p>
                {props.readOnly ? (
                  <p>{t("InboundEmailSection.youCanEnableOrUpdateTheAddressOnce")}</p>
                ) : (
                  <button type="button" className="odo-save-btn min-h-tap shrink-0" disabled={pending || !isOnline}
                    onClick={() => void createAddress(false)}>
                    {busy === "create" ? t("InboundEmailSection.enabling") : t("InboundEmailSection.enableAddress")}
                  </button>
                )}
              </>
            ))}
            {notice && <p role="status">{notice}</p>}
            {error && <div role="alert" className="sheet-error-box">{error}</div>}
            <h3>{t("InboundEmailSection.pendingApproval")}</h3>
            {drafts.length === 0 ? (
              <p>{t("InboundEmailSection.noPendingDrafts")}</p>
            ) : (
              <ul className="mcp-tokens">
                {drafts.map((draft) => (
                  <li key={draft.id}>
                    <div className="mcp-token-row">
                      <div className="mcp-token-meta">
                        <strong>{getCategoryMeta(draft.category).label} · <span className="tnum">{formatKopecks(draft.amountKopecks)}</span></strong>
                        <p>
                          {language === "en" ? receiptDate.format(new Date(draft.date)) : formatDateRu(draft.date)}
                          {draft.merchant ? ` · ${draft.merchant}` : ""}
                          {draft.liters !== null ? ` · ${formatLiters(draft.liters)}` : ""}
                        </p>
                        {draft.sourceLabel && <p>{receiptSources[draft.sourceLabel] ?? draft.sourceLabel}</p>}
                      </div>
                      <div className="inbound-draft-actions">
                        <button type="button" className="odo-save-btn min-h-tap shrink-0"
                          disabled={pending || !isOnline || props.readOnly}
                          onClick={() => void confirmDraft(draft)}>
                          {busy === `save-${draft.id}` ? t("InboundEmailSection.saving") : t("InboundEmailSection.save")}
                        </button>
                        <button type="button" className="inline-danger-btn"
                          disabled={pending || !isOnline || props.readOnly}
                          onClick={() => void dismissDraft(draft)}>
                          {busy === `hide-${draft.id}` ? t("InboundEmailSection.hiding") : t("InboundEmailSection.hide")}
                        </button>
                      </div>
                    </div>
                  </li>
                ))}
              </ul>
            )}
            {props.readOnly && drafts.length > 0 && (
              <p>{t("InboundEmailSection.youCanSaveOrHideDraftsOnceAccess")}</p>
            )}
          </div>
        )}
      </div>
    </section>
  );
}
