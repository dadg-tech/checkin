import { useEffect, useRef, useState } from "react";
import type { EstimateAuditFlag, EstimateAuditResult } from "@shared/types";
import { ApiError, getErrorMessage } from "../../lib/api.ts";
import { useCarScope } from "../../lib/car-scope.ts";
import { copyText } from "../../lib/host-bridge.ts";

const severityLabels = { high: "Высокая", medium: "Средняя", low: "Низкая" };

function AuditFlags({ title, flags }: { title: string; flags: EstimateAuditFlag[] }) {
  return <section className="own-card own-stack">
    <h3>{title}</h3>
    {flags.length === 0 ? <p className="own-note">По имеющимся данным замечаний нет.</p> :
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
  const [notice, setNotice] = useState("");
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
      setNotice("");
      setReviewing(false);
    } catch (error) {
      if (!controller.signal.aborted) setError(error instanceof ApiError ? error.message : getErrorMessage(error));
    } finally {
      request.current = null;
      if (!controller.signal.aborted) setBusy(false);
    }
  }

  if (Array.from(text).length > 8000) {
    return <p className="own-note">Для аудита через ИИ сократите смету до 8 000 символов.</p>;
  }

  return <div className="own-stack">
    {!reviewing && !result && <button type="button" onClick={() => setReviewing(true)}>Аудит сметы через ИИ</button>}
    {reviewing && <div className="own-card own-stack">
      <p>ИИ{provider ? ` (${provider})` : ""} получит текст сметы и сведения об автомобиле, недавних работах, гарантиях и ценах клуба. Удалите из сметы имена, адреса и контакты перед отправкой.</p>
      <div className="own-actions">
        <button type="button" disabled={busy} onClick={() => void send()}>{busy ? "Проверяем…" : "Отправить смету в ИИ"}</button>
        <button type="button" disabled={busy} onClick={() => { setReviewing(false); setError(""); }}>Отмена</button>
      </div>
      {error && <p className="own-error" role="alert">{error}</p>}
    </div>}
    {result && <>
      <p className="own-card" role="status">{result.summary}</p>
      <AuditFlags title="Дубли и гарантии" flags={result.duplicates} />
      <AuditFlags title="Цены и допработы" flags={result.priceAndScopeFlags} />
      <section className="own-card own-stack">
        <h3>Вопросы мастеру</h3>
        <ul>{result.questionsForMaster.map((question, index) => <li key={index}>{question}</li>)}</ul>
        <button type="button" onClick={async () => {
          const copied = await copyText(result.questionsForMaster.join("\n"));
          setNotice(copied ? "Вопросы скопированы" : "Выделите вопросы и скопируйте вручную.");
        }}>Скопировать вопросы</button>
        {notice && <p role="status">{notice}</p>}
      </section>
    </>}
  </div>;
}
