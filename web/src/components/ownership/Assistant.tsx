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
  "Что предстоит по ТО?",
  "Сколько отложить на 3 месяца?",
  "Когда меняли масло?",
  "Что на гарантии?",
  "Расходы за месяц",
];
const estimatePrompt = "Что уточнить по смете?";
type Turn = GarageAnswer & { question: string; reply?: string; actions?: AssistantActionDraft[] };
const draftLabels = { reminder: "Напоминание", symptom: "Наблюдение", part_plan: "План покупки детали" } as const;
const prose = { whiteSpace: "pre-wrap", overflowWrap: "anywhere", margin: 0 } as const;

export function Assistant(props: Props) {
  const { key } = useCarScope();
  // Reset conversation, draft and any in-flight call on car, account or estimate change.
  return <Conversation key={JSON.stringify(key(["assistant", props.estimate]))} {...props} />;
}

function Conversation({ estimate, onEstimate }: Props) {
  const { bmw } = useModuleFeatures();
  const { api, key } = useCarScope();
  const { manageCar } = useGarageAccess();
  const status = useQuery({
    queryKey: key(["assistant-status"]),
    queryFn: ({ signal }) => api.getAssistant(signal),
    enabled: manageCar, retry: false, staleTime: 60_000,
  });
  const provider = manageCar && status.data?.available && status.data.provider;
  const [question, setQuestion] = useState("");
  const [turns, setTurns] = useState<Turn[]>(() => estimate
    ? [{ source: "Проверка сметы", question: estimatePrompt, text: estimate, estimateText: "" }] : []);
  const [draft, setReview] = useState<{ question: string; facts: string; provider: string; includeHistory: boolean }>();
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
      if (!request.signal.aborted) setError(reason instanceof ApiError && reason.code.startsWith("assistant_")
        ? reason.message : getErrorMessage(reason));
    } finally {
      if (!request.signal.aborted) setBusy(false);
      controller.current = null;
    }
  }

  function ask(value: string) {
    const prompt = value.trim();
    if (!prompt) return;
    void run(async signal => {
      const answer = await garageAnswer(prompt, api, todayIso(), signal, estimate, bmw);
      if (signal.aborted) return;
      setTurns(prev => [{ question: prompt, ...answer }, ...prev.slice(0, 7)]);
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
          <textarea aria-label="Вопрос о машине" value={question} maxLength={1200} rows={2}
            placeholder="Например, когда меняли свечи?" disabled={busy}
            onChange={event => setQuestion(event.target.value)} />
          <div className="own-row">
            <button type="button" disabled={busy} onClick={() => onEstimate()}>Проверить смету</button>
            <button type="submit" className="own-primary" disabled={busy || !question.trim()}>Спросить</button>
          </div>
        </form>
        {!latest && <div className="own-actions">
          {(bmw ? [...examples, "Слабые места моей BMW"] : examples).map(item => <button key={item} type="button" disabled={busy} onClick={() => ask(item)}>{item}</button>)}
        </div>}
      </>}
      {busy && <div role="status" className="own-note">{review ? "Ждём ответ ИИ…" : "Сверяем записи…"}</div>}
      {error && <div role="alert" className="own-error">{error}</div>}
      {latest && !review && <section className="own-card own-stack" aria-live="polite">
        <strong style={prose}>{latest.question}</strong>
        <div className="own-note">{latest.source}</div>
        <p style={prose}>{latest.text}</p>
        {latest.links?.map(link => <a key={link.url + link.title} href={link.url} target="_blank" rel="noreferrer" style={prose}>{link.title}</a>)}
        {latest.reply && <div className="own-ai-reply">
          <strong>Ответ ИИ</strong>
          <p style={prose}>{latest.reply}</p>
          <div className="own-note">Сверьте рекомендации с документами и мастером.</div>
        </div>}
        {!!latest.actions?.length && <div className="own-actions" aria-label="Черновики по ответу ИИ">
          {latest.actions.map((action, index) => (
            <button type="button" key={index} aria-pressed={actionDraft === action} onClick={() => {
              setActionDraft(action);
              setCopyStatus("");
            }}>{action.label}</button>
          ))}
        </div>}
        {actionDraft && draftText && <div className="own-stack">
          <strong>Черновик · {draftLabels[actionDraft.kind]}</strong>
          <p style={prose}>{draftText}</p>
          <div className="own-actions">
            <button type="button" onClick={async () => {
              const copied = await copyText(draftText).catch(() => false);
              setCopyStatus(copied ? "Черновик скопирован" : "Выделите и скопируйте текст вручную");
            }}>Копировать черновик</button>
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
          }}>Обсудить с ИИ</button>}
          {latest.estimateText != null && <button type="button" disabled={busy}
            onClick={() => onEstimate(latest.estimateText || undefined)}>Открыть смету</button>}
          <button type="button" disabled={busy} onClick={() => { setTurns([]); setActionDraft(undefined); setCopyStatus(""); setError(""); }}>Очистить диалог</button>
        </div>
      </section>}
      {review && provider && (() => {
        const factLines = review.facts.split("\n").map(line => line.trim()).filter(Boolean);
        const removeFactLine = (removeIndex: number) => {
          const next = factLines.filter((_, idx) => idx !== removeIndex).join("\n");
          setReview({ ...review, facts: next });
        };
        return (
          <form className="own-card own-stack" onSubmit={event => { event.preventDefault(); explain(); }}>
            <div className="own-consent-head">
              <strong>Проверить перед отправкой</strong>
              <span className="own-privacy-pill">Приватный контур</span>
            </div>
            <div className="own-note">В {provider} уйдут данные, выбранные ниже. Удалите личные данные и лишние строки.</div>
            {latest && latest.text.length > 3200 && <span className="own-note">Для отправки выбрано начало сводки. Можно изменить фрагмент вручную.</span>}
            {factLines.length >= 2 && (
              <div className="own-fact-list" role="group" aria-label="Быстро убрать строки из сводки">
                {factLines.slice(0, 6).map((line, idx) => (
                  <button
                    key={`${idx}-${line.slice(0, 24)}`}
                    type="button"
                    className="own-fact-chip"
                    disabled={busy}
                    title={`Убрать строку: ${line}`}
                    onClick={() => removeFactLine(idx)}
                  >
                    <span>{line}</span>
                    <span className="own-fact-remove" aria-hidden="true">×</span>
                  </button>
                ))}
              </div>
            )}
            <label>Вопрос
              <textarea value={review.question} required maxLength={1200} rows={2} disabled={busy}
                onChange={e => setReview({ ...review, question: e.target.value })} />
            </label>
            <label>Данные для ответа
              <textarea value={review.facts} maxLength={3200} rows={5} disabled={busy}
                onChange={e => setReview({ ...review, facts: e.target.value })} />
            </label>
            {history.length > 0 && <label>
              <input type="checkbox" checked={review.includeHistory} disabled={busy}
                onChange={e => setReview({ ...review, includeHistory: e.target.checked })} />
              Передать историю диалога
            </label>}
            {review.includeHistory && history.length > 0 && <details>
              <summary>История для отправки · {history.length}</summary>
              {history.map((turn, index) => <div key={index} className="own-stack">
                <strong style={prose}>{turn.question}</strong>
                <p style={prose}>{turn.answer}</p>
              </div>)}
            </details>}
            <div className="own-row">
              <button type="button" disabled={busy} onClick={() => { setError(""); setReview(undefined); }}>Отмена</button>
              <button type="submit" className="own-primary" disabled={busy || !review.question.trim()}>Отправить в ИИ</button>
            </div>
          </form>
        );
      })()}
      {!review && turns.length > 1 && <details>
        <summary>Предыдущие вопросы · {turns.length - 1}</summary>
        {turns.slice(1).map((turn,index) => <div key={index} className="own-card own-stack">
          <strong style={prose}>{turn.question}</strong>
          <div className="own-note">{turn.source}</div>
          <p style={prose}>{turn.text}</p>
          {turn.reply && <p style={prose}>Ответ ИИ · {turn.reply}</p>}
        </div>)}
      </details>}
      <div className="own-note">Сводку собирает ваш браузер по данным выбранной машины. {provider
        ? "ИИ получает данные только после вашего подтверждения."
        : "Внешний ИИ не используется."}</div>
    </div>
  );
}
