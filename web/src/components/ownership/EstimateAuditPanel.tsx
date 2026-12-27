import { t } from '../../lib/i18n.ts';
import { useEffect, useRef, useState } from "react";
import type { EstimateAuditFlag, EstimateAuditResult } from "@shared/types";
import { ApiError, getErrorMessage } from "../../lib/api.ts";
import { useCarScope } from "../../lib/car-scope.ts";
import { copyText } from "../../lib/host-bridge.ts";

const severityLabels = { high: t("EstimateAuditPanel.high"), medium: t("EstimateAuditPanel.medium"), low: t("EstimateAuditPanel.low") };

function AuditFlags({ title, flags }: { title: string; flags: EstimateAuditFlag[] }) {
  return <section className="own-card own-stack">
    <h3>{title}</h3>
    {flags.length === 0 ? <p className="own-note">{t("EstimateAuditPanel.noIssuesWereFoundInTheAvailableData")}</p> :
      <ul>{flags.map(({ item, reason, severity }, index) => (
        <li key={index}><strong>{item}</strong> · {severityLabels[severity]} · {reason}</li>
      ))}</ul>}
  </section>;
}

export function EstimateAuditPanel({ text, provider }: { text: string; provider?: string }) {
  const { api } = useCarScope();
  const request = useRef<AbortController | null>(null);
  const [reviewing, setReviewing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [result, setResult] = useState<EstimateAuditResult>();
  useEffect(() => () => request.current?.abort(), []);

  async function send() {
    if (request.current) return;
    const controller = new AbortController();
    request.current = controller;
    setBusy(true);
    setError("");
    try {
      const next = await api.auditEstimate({ consent: true, estimateText: text }, controller.signal);
      if (controller.signal.aborted) return;
      setResult(next);
      setReviewing(false);
    } catch (error) {
      if (!controller.signal.aborted) setError(error instanceof ApiError ? error.message : getErrorMessage(error));
    } finally {
      request.current = null;
      if (!controller.signal.aborted) setBusy(false);
    }
  }

  if (Array.from(text).length > 8000) {
    return <p className="own-note">{t("EstimateAuditPanel.shortenTheEstimateTo8000CharactersFor")}</p>;
  }

  return <div className="own-stack">
    {!reviewing && !result && <button type="button" onClick={() => setReviewing(true)}>{t("EstimateAuditPanel.reviewEstimateWithAI")}</button>}
    {reviewing && <div className="own-card own-stack">
      <p>{t("EstimateAuditPanel.ai")}{provider ? ` (${provider})` : ""} {t("EstimateAuditPanel.willReceiveTheEstimateTextAndInformationAbout")}</p>
      <div className="own-actions">
        <button type="button" disabled={busy} onClick={() => void send()}>{busy ? t("EstimateAuditPanel.reviewing") : t("EstimateAuditPanel.sendEstimateToAI")}</button>
        <button type="button" disabled={busy} onClick={() => { setReviewing(false); setError(""); }}>{t("EstimateAuditPanel.cancel")}</button>
      </div>
      {error && <p className="own-error" role="alert">{error}</p>}
    </div>}
    {result && <EstimateAuditReport result={result} />}
  </div>;
}

export function EstimateAuditReport({ result }: { result: EstimateAuditResult }) {
  const [notice, setNotice] = useState("");
  return <>
    <p className="own-card" role="status">{result.summary}</p>
    <AuditFlags title={t("EstimateAuditPanel.duplicatesAndWarranties")} flags={result.duplicates} />
    <AuditFlags title={t("EstimateAuditPanel.pricesAndExtraWork")} flags={result.priceAndScopeFlags} />
    <section className="own-card own-stack">
      <h3>{t("EstimateAuditPanel.questionsForYourMechanic")}</h3>
      <ul>{result.questionsForMaster.map((question, index) => <li key={index}>{question}</li>)}</ul>
      <button type="button" onClick={async () => {
        const copied = await copyText(result.questionsForMaster.join("\n"));
        setNotice(copied ? t("EstimateAuditPanel.questionsCopied") : t("EstimateAuditPanel.selectTheQuestionsAndCopyThemManually"));
      }}>{t("EstimateAuditPanel.copyQuestions")}</button>
      {notice && <p role="status">{notice}</p>}
    </section>
  </>;
}
