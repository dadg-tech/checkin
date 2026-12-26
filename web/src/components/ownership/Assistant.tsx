import { t } from '../../lib/i18n.ts';
import { useModuleFeatures } from "../../lib/module-features.ts";
import { useEffect, useRef, useState } from "react";
import type { AssistantActionDraft, AssistantTurn } from "@shared/types";
import { useQuery } from "@tanstack/react-query";
import { ApiError, getErrorMessage } from "../../lib/api.ts";
import { garageAnswer, type GarageAnswer } from "../../lib/assistant.ts";
import { useCarScope } from "../../lib/car-scope.ts";
import { todayIso } from "../../lib/date.ts";
import { zoneNames } from "../../lib/service-map.ts";
import { copyText } from "../../lib/host-bridge.ts";
import { useGarageAccess } from "../../lib/garage-access.tsx";

interface Props {
  estimate?: string;
  onEstimate: (text?: string) => void;
}

const examples = [
  ["Что предстоит по ТО?", "What's coming up for maintenance?"],
  ["Сколько отложить на 3 месяца?", "How much should I set aside for 3 months?"],
  ["Когда меняли масло?", "When was the oil changed?"],
  ["Что на гарантии?", "What's under warranty?"],
  ["Расходы за месяц", "Monthly expenses"],
] as const;
const bmwExample = ["Слабые места моей BMW", "Common issues with my BMW"] as const;
const estimatePrompt = t("Assistant.whatShouldIClarifyAboutTheEstimate");
type Turn = GarageAnswer & { question: string; reply?: string; actions?: AssistantActionDraft[] };
const draftLabels = { reminder: t("Assistant.reminder"), symptom: t("Assistant.observation"), part_plan: t("Assistant.partsPurchasePlan") } as const;
const prose = { whiteSpace: "pre-wrap", overflowWrap: "anywhere", margin: 0 } as const;

export interface AssistantReview {
  question: string;
  facts: string;
  provider: string;
  includeHistory: boolean;
}

export function useAssistantProvider() {
  const { api, key } = useCarScope();
  const { manageCar } = useGarageAccess();
  const status = useQuery({
    queryKey: key(["assistant-status"]),
    queryFn: ({ signal }) => api.getAssistant(signal),
    enabled: manageCar, retry: false, staleTime: 60_000,
  });
  return manageCar && status.data?.available && status.data.provider;
}

export function assistantRequestError(reason: unknown) {
  return reason instanceof ApiError && reason.code.startsWith("assistant_") ? reason.message : getErrorMessage(reason);
}

export function AssistantConsentFields({ review, history, busy, truncated, onChange, showTitle = true }: {
  review: AssistantReview;
  history: AssistantTurn[];
  busy: boolean;
  truncated: boolean;
  onChange: (review: AssistantReview) => void;
  showTitle?: boolean;
}) {
  const factLines = review.facts.split("\n").map(line => line.trim()).filter(Boolean);
  const removeFactLine = (removeIndex: number) => {
    const next = factLines.filter((_, idx) => idx !== removeIndex).join("\n");
    onChange({ ...review, facts: next });
  };
  return <>
    <div className="own-consent-head">
      {showTitle && <strong>{t("Assistant.reviewBeforeSending")}</strong>}
      <span className="own-privacy-pill">{t("Assistant.privateReview")}</span>
    </div>
    <div className="own-note">{t(
      "Assistant.weLlSendTheInformationSelectedBelowTo", { provider: review.provider },
    )}</div>
    {truncated && <span className="own-note">{t("Assistant.theBeginningOfTheSummaryWasSelectedFor")}</span>}
    {factLines.length >= 2 && (
      <div className="own-fact-list" role="group" aria-label={t("Assistant.quicklyRemoveLinesFromTheSummary")}>
        {factLines.slice(0, 6).map((line, idx) => (
          <button
            key={`${idx}-${line.slice(0, 24)}`}
            type="button"
            className="own-fact-chip"
            disabled={busy}
            title={t("Assistant.removeLineLine", { line: line })}
            onClick={() => removeFactLine(idx)}
          >
            <span>{line}</span>
            <span className="own-fact-remove" aria-hidden="true">×</span>
          </button>
        ))}
      </div>
    )}
    <label>{t("Assistant.question")}
      <textarea value={review.question} required maxLength={1200} rows={2} disabled={busy}
        onChange={e => onChange({ ...review, question: e.target.value })} />
    </label>
    <label>{t("Assistant.informationForTheResponse")}
      <textarea value={review.facts} maxLength={3200} rows={5} disabled={busy}
        onChange={e => onChange({ ...review, facts: e.target.value })} />
    </label>
    {history.length > 0 && <label>
      <input type="checkbox" checked={review.includeHistory} disabled={busy}
        onChange={e => onChange({ ...review, includeHistory: e.target.checked })} />
      {t("Assistant.includeConversationHistory")}
    </label>}
    {review.includeHistory && history.length > 0 && <details>
      <summary>{t("Assistant.historyToSend")} {history.length}</summary>
      {history.map((turn, index) => <div key={index} className="own-stack">
        <strong style={prose}>{turn.question}</strong>
        <p style={prose}>{turn.answer}</p>
      </div>)}
    </details>}
  </>;
}

export function Assistant(props: Props) {
  const { key } = useCarScope();
  // Reset conversation, draft and any in-flight call on car, account or estimate change.
  return <Conversation key={JSON.stringify(key(["assistant", props.estimate]))} {...props} />;
}

function Conversation({ estimate, onEstimate }: Props) {
  const { bmw } = useModuleFeatures();
  const { api } = useCarScope();
  const provider = useAssistantProvider();
  const [question, setQuestion] = useState("");
  const [turns, setTurns] = useState<Turn[]>(() => estimate
    ? [{ source: t("Assistant.estimateReview"), question: estimatePrompt, text: estimate, estimateText: "" }] : []);
  const [draft, setReview] = useState<AssistantReview>();
  const review = draft?.provider === provider ? draft : undefined;
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const controller = useRef<AbortController | null>(null);
  const latest = turns[0];
  const [actionDraft, setActionDraft] = useState<AssistantActionDraft>();
  const [copyStatus, setCopyStatus] = useState("");
  const history = turns.slice(1).flatMap<AssistantTurn>(turn => turn.reply
    ? [{ question: turn.question, answer: Array.from(turn.reply).slice(0, 1200).join("") }] : [])
    .slice(0, 4).reverse();
  useEffect(() => () => controller.current?.abort(), []);

  async function run(action: (signal: AbortSignal) => Promise<void>) {
    if (controller.current) return;
    const request = new AbortController();
    controller.current = request;
    setError("");
    setBusy(true);
    try {
      await action(request.signal);
    } catch (reason) {
      if (!request.signal.aborted) setError(assistantRequestError(reason));
    } finally {
      if (!request.signal.aborted) setBusy(false);
      controller.current = null;
    }
  }

  function ask(value: string, label = value.trim()) {
    const prompt = value.trim();
    if (!prompt) return;
    void run(async signal => {
      const answer = await garageAnswer(prompt, api, todayIso(), signal, estimate, bmw);
      if (signal.aborted) return;
      setTurns(prev => [{ question: label, ...answer }, ...prev.slice(0, 7)]);
      setActionDraft(undefined);
      setCopyStatus("");
      setQuestion("");
    });
  }

  function explain() {
    if (!review || !latest || !provider) return;
    void run(async signal => {
      const result = await api.askAssistant({
        question: review.question, facts: review.facts, consent: true,
        ...(review.includeHistory && history.length > 0 ? { history } : {}),
      }, signal);
      if (signal.aborted) return;
      setTurns(prev => [{ ...latest, question: review.question, reply: result.answer, actions: result.actions }, ...prev.slice(1)]);
      setReview(undefined);
    });
  }

  const draftText = actionDraft && [actionDraft.title, actionDraft.zone && zoneNames[actionDraft.zone], actionDraft.note].filter(Boolean).join("\n");

  return (
    <div className="own-stack">
      {!review && <>
        <form className="own-stack" onSubmit={event => { event.preventDefault(); ask(question); }}>
          <textarea aria-label={t("Assistant.questionAboutYourCar")} value={question} maxLength={1200} rows={2}
            placeholder={t("Assistant.forExampleWhenWereTheSparkPlugsChanged")} disabled={busy}
            onChange={event => setQuestion(event.target.value)} />
          <div className="own-row">
            <button type="button" disabled={busy} onClick={() => onEstimate()}>{t("Assistant.reviewEstimate")}</button>
            <button type="submit" className="own-primary" disabled={busy || !question.trim()}>{t("Assistant.ask")}</button>
          </div>
        </form>
        {!latest && <div className="own-actions">
          {(bmw ? [...examples, bmwExample] : examples).map(([prompt, english]) => {
            const label = t(prompt, english);
            return <button key={prompt} type="button" disabled={busy} onClick={() => ask(prompt, label)}>{label}</button>;
          })}
        </div>}
      </>}
      {busy && <div role="status" className="own-note">{review ? t("Assistant.waitingForTheAIResponse") : t("Assistant.checkingYourRecords")}</div>}
      {error && <div role="alert" className="own-error">{error}</div>}
      {latest && !review && <section className="own-card own-stack" aria-live="polite">
        <strong style={prose}>{latest.question}</strong>
        <div className="own-note">{latest.source}</div>
        <p style={prose}>{latest.text}</p>
        {latest.links?.map(link => <a key={link.url + link.title} href={link.url} target="_blank" rel="noreferrer" style={prose}>{link.title}</a>)}
        {latest.reply && <div className="own-ai-reply">
          <strong>{t("Assistant.aiResponse")}</strong>
          <p style={prose}>{latest.reply}</p>
          <div className="own-note">{t("Assistant.verifyTheRecommendationsAgainstYourRecordsAndWith")}</div>
        </div>}
        {!!latest.actions?.length && <div className="own-actions" aria-label={t("Assistant.draftsFromTheAIResponse")}>
          {latest.actions.map((action, index) => (
            <button type="button" key={index} aria-pressed={actionDraft === action} onClick={() => {
              setActionDraft(action);
              setCopyStatus("");
            }}>{action.label}</button>
          ))}
        </div>}
        {actionDraft && draftText && <div className="own-stack">
          <strong>{t("Assistant.draft")} {draftLabels[actionDraft.kind]}</strong>
          <p style={prose}>{draftText}</p>
          <div className="own-actions">
            <button type="button" onClick={async () => {
              const copied = await copyText(draftText).catch(() => false);
              setCopyStatus(copied ? t("Assistant.draftCopied") : t("Assistant.selectAndCopyTheTextManually"));
            }}>{t("Assistant.copyDraft")}</button>
          </div>
          <span className="own-note" role="status">{copyStatus}</span>
        </div>}
        <div className="own-actions">
          {provider && !latest.reply && <button type="button" disabled={busy} onClick={() => {
            setError("");
            setReview({
              provider,
              includeHistory: true,
              question: latest.estimateText ? estimatePrompt : latest.question,
              facts: latest.source === "Помощник" ? "" : latest.text.slice(0, 3200),
            });
          }}>{t("Assistant.discussWithAI")}</button>}
          {latest.estimateText != null && <button type="button" disabled={busy}
            onClick={() => onEstimate(latest.estimateText || undefined)}>{t("Assistant.openEstimate")}</button>}
          <button type="button" disabled={busy} onClick={() => { setTurns([]); setActionDraft(undefined); setCopyStatus(""); setError(""); }}>{t("Assistant.clearConversation")}</button>
        </div>
      </section>}
      {review && provider && (
        <form className="own-card own-stack" onSubmit={event => { event.preventDefault(); explain(); }}>
          <AssistantConsentFields review={review} history={history} busy={busy} truncated={!!latest && latest.text.length > 3200} onChange={setReview} />
          <div className="own-row">
            <button type="button" disabled={busy} onClick={() => { setError(""); setReview(undefined); }}>{t("Assistant.cancel")}</button>
            <button type="submit" className="own-primary" disabled={busy || !review.question.trim()}>{t("Assistant.sendToAI")}</button>
          </div>
        </form>
      )}
      {!review && turns.length > 1 && <details>
        <summary>{t("Assistant.previousQuestions")} {turns.length - 1}</summary>
        {turns.slice(1).map((turn,index) => <div key={index} className="own-card own-stack">
          <strong style={prose}>{turn.question}</strong>
          <div className="own-note">{turn.source}</div>
          <p style={prose}>{turn.text}</p>
          {turn.reply && <p style={prose}>{t("Assistant.aiResponse2")} {turn.reply}</p>}
        </div>)}
      </details>}
      <div className="own-note">{t("Assistant.yourBrowserBuildsTheSummaryFromTheSelected")} {provider
        ? t("Assistant.aiReceivesTheInformationOnlyAfterYouConfirm")
        : t("Assistant.externalAIIsDisabled")}</div>
    </div>
  );
}
