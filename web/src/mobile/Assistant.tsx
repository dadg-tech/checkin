import "../styles/records.css";
import "../styles/secondary.css";
import "./styles/assistant.css";
import { Fragment, useLayoutEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";
import type { AssistantActionDraft, AssistantTurn } from "@shared/types";
import {
  AssistantConsentFields, assistantRequestError, useAssistantProvider, type AssistantReview,
} from "../components/ownership/Assistant.tsx";
import "../components/ownership/OwnershipSheet.css";
import { garageAnswer, type GarageAnswer } from "../lib/assistant.ts";
import { useAssistantStarters } from "../lib/assistant-starters.ts";
import { displayCarName } from "../lib/car-name.ts";
import { useCarScope } from "../lib/car-scope.ts";
import { todayIso } from "../lib/date.ts";
import { generateIdempotencyKey } from "../lib/draft.ts";
import { copyText } from "../lib/host-bridge.ts";
import { t } from "../lib/i18n.ts";
import { useModuleFeatures } from "../lib/module-features.ts";
import { prefersReducedMotion } from "../lib/motion.ts";
import { zoneNames } from "../lib/service-map.ts";
import { stopResponse, useAssistantSession, type ChatTurn } from "./AssistantSession.ts";
import { followUpKeys, type FollowUpKey } from "./assistant-followups.ts";
import { GlassButton, glassSurface } from "../ui/GlassSurface.tsx";
import { useWorkspaceFeatures, useWorkspaceNavigationContext, useWorkspaceSession } from "./context.ts";
import { Dictation } from "./Dictation.tsx";
import { MobileSheet } from "./MobileSheet.tsx";
import { Glyph } from "./ui.tsx";
import { usePull } from "./usePull.ts";
import "./EventDrawer.css";
import "./AssistantAdaptive.css";

function followUps(answer: GarageAnswer) {
  const labels: Record<FollowUpKey, string> = {
    maintenance: t("Assistant.whatMaintenanceIsDue"),
    annual: t("Assistant.yearlyExpenses"),
    mileage: t("Assistant.whatSMyMileage"),
    costEstimate: t("Assistant.howMuchToSetAsideForService"),
  };
  return followUpKeys(answer, {
    expenses: t("assistant.expenses"),
    maintenanceSchedule: t("assistant.maintenanceAndDocumentSchedule"),
    nextItemsPrefix: t("assistant.nextItemsDueBy"),
    maintenancePlan: t("assistant.maintenancePlan"),
  }).map(key => labels[key]);
}

const recordOptions = [
  ["text", "compose", "Новая запись", "New entry"],
  ["camera", "camera", "Сфотографировать чек", "Photograph a receipt"],
  ["file", "clip", "Выбрать файл", "Choose a file"],
] as const;

const draftLabels = {
  reminder: t("Assistant.reminder"), symptom: t("Assistant.observation"), part_plan: t("Assistant.partsPurchasePlan"),
};
const historyTitle = t("Assistant.chatHistory");
const maxQuestionLength = 1200;
const pending = (turn?: ChatTurn) => !!turn && (!!turn.explaining || (!turn.answer && !turn.error));

type Review = AssistantReview & { turnId: string };

export default function Assistant() {
  const { userId, carId } = useCarScope();
  return <Chat key={`${userId}/${carId}`} />;
}

/** The compact history opens like notifications: tap the pill or pull it down. */
function HistoryTrigger({ recent, open, onOpen }: { recent: string; open: boolean; onOpen: () => void }) {
  const trigger = useRef<HTMLButtonElement>(null);
  const suppressClick = usePull(trigger, !open, onOpen, "events");
  return <button ref={trigger} type="button" className={glassSurface({ variant: "pill", className: "events-trigger" })}
    data-events-trigger="" data-chat-history="" aria-haspopup="dialog" aria-expanded={open} aria-description={t("Events.pullDownOrTapToOpen")}
    onClick={event => {
      if (suppressClick.current && event.detail > 0) { suppressClick.current = false; return; }
      onOpen();
    }}>
    <Glyph name="history" /><span className="sr-only">{historyTitle}: </span>
    <span className="events-trigger-label">{recent}</span>
  </button>;
}

function Chat() {
  const { platform, demoGarage, car, isOnline, canAddExpense } = useWorkspaceSession();
  const { openGarage, openComposer, notify } = useWorkspaceNavigationContext();
  const { forms } = useWorkspaceFeatures();
  const wide = platform !== "mobile";
  const { api, currency } = useCarScope();
  const { bmw } = useModuleFeatures();
  const provider = useAssistantProvider();
  const starters = useAssistantStarters(demoGarage);
  const { session, read, update, updateTurn, run } = useAssistantSession();
  const { current, history } = session;
  const [question, setQuestion] = useState(session.draft);
  const [panel, setPanel] = useState<"history" | "record" | "voice" | null>(null);
  const [reviewDraft, setReview] = useState<Review>();
  const [reviewErrorState, setReviewErrorState] = useState<{ turnId: string; message: string }>();
  const [action, setAction] = useState<AssistantActionDraft>();
  const [copyStatus, setCopyStatus] = useState("");
  const [isFollowing, setIsFollowing] = useState(true);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const following = useRef(true);
  const last = current.at(-1);
  const busy = pending(last);
  const review = provider && reviewDraft?.provider === provider && reviewDraft.turnId === last?.id ? reviewDraft : undefined;
  const reviewError = review && reviewErrorState?.turnId === review.turnId ? reviewErrorState.message : "";
  const carName = displayCarName(car.name);

  useLayoutEffect(() => {
    const scroll = scrollRef.current;
    if (scroll && following.current) {
      scroll.scrollTop = scroll.scrollHeight;
      following.current = true;
      setIsFollowing(true);
    }
  }, [current]);

  useLayoutEffect(() => {
    const input = inputRef.current;
    if (!input) return;
    input.style.height = "auto";
    input.style.height = `${Math.min(input.scrollHeight, 120)}px`;
  }, [question]);

  function scrollToLatest() {
    const scroll = scrollRef.current;
    if (!scroll) return;
    following.current = true;
    setIsFollowing(true);
    scroll.scrollTo({ top: scroll.scrollHeight, behavior: prefersReducedMotion() ? "auto" : "smooth" });
  }

  useLayoutEffect(() => {
    const scroll = scrollRef.current;
    if (!wide || !scroll) return;
    const observer = new ResizeObserver(() => {
      if (following.current) scroll.scrollTop = scroll.scrollHeight;
    });
    observer.observe(scroll);
    return () => observer.disconnect();
  }, [wide]);

  function focusInput() {
    requestAnimationFrame(() => inputRef.current?.focus({ preventScroll: true }));
  }

  function changeQuestion(draft: string) {
    setQuestion(draft);
    update(previous => ({ ...previous, draft }));
  }

  function switchThread(index?: number) {
    const state = read();
    if (!state) return;
    const next = index === undefined ? { turns: [], draft: "" } : state.history[index];
    if (!next) return;
    if (index !== undefined || state.current.length || state.draft.trim()) {
      following.current = true;
      setIsFollowing(true);
      const history = index === undefined ? state.history : state.history.filter((_, i) => i !== index);
      setQuestion(next.draft);
      const previous = { id: state.current[0]?.id ?? generateIdempotencyKey(), turns: state.current, draft: state.draft };
      update(() => ({
        current: next.turns, draft: next.draft,
        history: previous.turns.length || previous.draft.trim() ? [previous, ...history] : history,
      }));
    }
    setPanel(null);
    if (index === undefined) inputRef.current?.focus({ preventScroll: true });
    else focusInput();
  }

  async function answerTurn({ id, question, prompt }: ChatTurn) {
    try {
      const answer = await run(id, signal => garageAnswer(prompt ?? question, api, todayIso(), signal, undefined, bmw, currency));
      updateTurn(id, previous => ({ ...previous, answer }));
    } catch (reason) {
      updateTurn(id, previous => ({ ...previous, error: reason instanceof DOMException && reason.name === "AbortError" ? t("Assistant.responseStopped") : assistantRequestError(reason) }));
    }
  }

  function ask(value: string, { fromDraft = false, keyboard = false, label = value }:
    { fromDraft?: boolean; keyboard?: boolean; label?: string } = {}) {
    const prompt = value.trim();
    const question = label.trim() || prompt;
    const state = read();
    if (!prompt || !state || pending(state.current.at(-1))) return;
    const turn: ChatTurn = { id: generateIdempotencyKey(), question, ...(question === prompt ? {} : { prompt }) };
    following.current = true;
    setIsFollowing(true);
    if (wide || keyboard) focusInput();
    if (fromDraft) setQuestion("");
    update(previous => ({ ...previous, current: [...previous.current, turn], draft: fromDraft ? "" : previous.draft }));
    void answerTurn(turn);
  }

  function retry(turn: ChatTurn) {
    const latest = read()?.current.at(-1);
    if (!isOnline || latest?.id !== turn.id || !latest.error) return;
    updateTurn(turn.id, previous => ({ ...previous, error: undefined }));
    void answerTurn(turn);
  }

  const historyToSend: AssistantTurn[] = [];
  if (review) {
    for (let i = current.length - 2; i >= 0 && historyToSend.length < 4; i--) {
      const prior = current[i]?.explanation;
      if (prior) historyToSend.push({ question: prior.question, answer: Array.from(prior.answer).slice(0, 1200).join("") });
    }
    historyToSend.reverse();
  }

  function startReview(turn: ChatTurn) {
    if (!provider || !turn.answer) return;
    setReviewErrorState(undefined);
    setReview({
      turnId: turn.id,
      provider,
      includeHistory: true,
      question: turn.answer.estimateText ? t("Assistant.whatShouldIClarifyAboutTheEstimate") : turn.question,
      facts: turn.answer.source === t("assistant.assistant") ? "" : turn.answer.text.slice(0, 3200),
    });
  }

  async function explain() {
    const latest = read()?.current.at(-1);
    if (!review || !provider || !isOnline || !latest || latest.id !== review.turnId || pending(latest) || !review.question.trim()) return;
    const turnId = review.turnId;
    setReviewErrorState(undefined);
    updateTurn(turnId, previous => ({ ...previous, explaining: true }));
    try {
      const explanation = await run(turnId, signal => api.askAssistant({
        consent: true, question: review.question, facts: review.facts,
        ...(review.includeHistory && historyToSend.length ? { history: historyToSend } : {}),
      }, signal));
      updateTurn(turnId, previous => ({ ...previous, explanation: { ...explanation, question: review.question } }));
      setReview(current => current?.turnId === turnId ? undefined : current);
    } catch (reason) {
      if (read()?.current.at(-1)?.id === turnId) {
        const message = reason instanceof DOMException && reason.name === "AbortError" ? t("Assistant.responseStopped") : assistantRequestError(reason);
        setReviewErrorState(current => current && current.turnId !== turnId ? current : { turnId, message });
      }
    } finally {
      updateTurn(turnId, previous => ({ ...previous, explaining: false }));
    }
  }

  function finishVoice(text: string) {
    changeQuestion([question.trim(), text.trim()].filter(Boolean).join(" ").slice(0, maxQuestionLength));
    setPanel(null);
    focusInput();
  }

  const draftText = action && [action.title, action.zone && zoneNames[action.zone], action.note].filter(Boolean).join("\n");
  const newChatTitle = t("Assistant.newChat");

  const threads = history.map((thread, index) => ({ id: thread.id, index, title: thread.turns[0]?.question ?? thread.draft, unsent: Boolean(thread.draft.trim()) }));
  const recent = threads[0]?.title || current[0]?.question;

  return <>
    {wide ? <header className="ask-head">
      <button type="button" data-action="garage-list" aria-haspopup="dialog" onClick={openGarage}
        aria-label={t("Assistant.carsCarNameSelected", { carName: carName })}>
        <span>{carName}</span> <Glyph name="chevron-right" />
      </button>
      <div>
        {(current.length > 0 || !!question.trim()) && <button type="button" data-chat-new aria-label={newChatTitle} title={newChatTitle} onClick={() => switchThread()}>
          <Glyph name="compose" /><span>{newChatTitle}</span>
        </button>}
        <button type="button" data-chat-history aria-label={historyTitle} title={historyTitle}
          aria-haspopup="dialog" onClick={() => setPanel("history")}>
          <Glyph name="history" /><span>{historyTitle}</span>
        </button>
      </div>
    </header> : <>
      <h1 className="sr-only">{t("App.assistant")}</h1>
      {recent && <div className="event-drawer chat-drawer">
        <HistoryTrigger recent={recent} open={panel === "history"} onOpen={() => setPanel("history")} />
        {current.length > 0 && <GlassButton data-chat-new aria-label={newChatTitle} title={newChatTitle} onClick={() => switchThread()}>
          <Glyph name="compose" />
        </GlassButton>}
      </div>}
    </>}
    <div className="ask-conversation">
      {wide ? <Glyph name="sparkles" className="ask-mark" /> : !current.length && <div className="ask-welcome">
        <Glyph name="sparkles" /><h2>{t("Assistant.welcome")}</h2>
        {!question.trim() && <button type="button" onClick={() => {
          changeQuestion(t("Assistant.forExampleWhenWereTheSparkPlugsChanged"));
          inputRef.current?.focus({ preventScroll: true });
        }}>{t("Assistant.insertExample", { question: t("Assistant.forExampleWhenWereTheSparkPlugsChanged") })}</button>}
      </div>}
      <div className="chat-scroll" data-chat-scroll ref={scrollRef} role="log" tabIndex={current.length ? 0 : undefined}
        aria-label={t("Assistant.assistantChat")} onScroll={({ currentTarget }) => {
          if (!current.length) return;
          const atBottom = currentTarget.scrollHeight - currentTarget.clientHeight - currentTarget.scrollTop <= 48;
          following.current = atBottom;
          setIsFollowing(atBottom);
        }}>
        {current.map(turn => {
          const { answer } = turn;
          const latest = turn === last;
          const suggest = latest && answer ? followUps(answer) : [];
          const canExplain = latest && provider && !turn.explanation;
          return <Fragment key={turn.id}>
            <div className="bubble user">{turn.question}</div>
            {turn.error && <div className="bubble bot">
              <span role="alert">{turn.error}</span>
              {latest && <div className="bubble-chips">
                {isOnline
                  ? <button className="bubble-chip" type="button" onClick={() => retry(turn)}>{t("App.retry")}</button>
                  : <span role="status">{t("Assistant.retryWhenOnline")}</span>}
              </div>}
            </div>}
            {answer && <div className="bubble bot">
              <span className="who">{answer.source}</span>{answer.text}
              {(answer.links?.length || canExplain || answer.estimateText != null || suggest.length) ? <div className="bubble-chips">
                {answer.links?.map(link => <a key={link.url + link.title} className="bubble-chip" href={link.url} target="_blank" rel="noreferrer">{link.title}</a>)}
                {canExplain && <button type="button" className="bubble-chip" disabled={busy || !isOnline}
                  onClick={() => startReview(turn)}>{t("Assistant.discussWithAI")}</button>}
                {answer.estimateText != null && <button type="button" className="bubble-chip" onClick={() => forms.openMaintenanceSheet({
                  kind: "ownership", section: "estimate", estimateText: answer.estimateText,
                })}>
                  {t("Assistant.openEstimate")}
                </button>}
                {suggest.map(prompt => <button type="button" className="bubble-chip" key={prompt} data-prompt={prompt} disabled={busy}
                  onClick={event => ask(prompt, { keyboard: event.detail === 0 })}>{prompt}</button>)}
              </div> : null}
            </div>}
            {turn.explanation && <div className="bubble bot">
              <strong>{t("Assistant.aiResponse")}</strong>{"\n"}{turn.explanation.answer}{"\n"}
              <span className="own-note">{t("Assistant.verifyTheRecommendationsAgainstYourRecordsAndWith")}</span>
              {!!turn.explanation.actions?.length && <div className="bubble-chips" role="group" aria-label={t("Assistant.draftsFromTheAIResponse")}>
                {turn.explanation.actions.map((draft, index) => <button type="button" className="bubble-chip" key={index}
                  onClick={() => { setAction(draft); setCopyStatus(""); }}>{draft.label}</button>)}
              </div>}
            </div>}
            {pending(turn) && <div className="bubble bot" role="status">
              <span className="sr-only">{t(turn.explaining ? "Assistant.waitingForTheAIResponse" : "Assistant.checkingYourRecords")}</span>
              <span className="typing-dots" aria-hidden="true"><i /><i /><i /></span>
            </div>}
          </Fragment>;
        })}
      </div>
      {current.length > 0 && !isFollowing && <button type="button" className="chat-latest" onClick={scrollToLatest}>
        {t("Assistant.jumpToLatest")}
      </button>}
    </div>
    <div className="ask-ideas" role="group" aria-label={t("Assistant.quickQuestions")}>
      {starters.map(starter => <button type="button" key={starter.id} data-prompt={starter.prompt} disabled={busy}
        onClick={event => ask(starter.prompt, { keyboard: event.detail === 0, label: starter.label })}><Glyph name={starter.icon} />{starter.label}</button>)}
    </div>
    <form className="ask-form" data-chat-form autoComplete="off" onSubmit={event => { event.preventDefault(); ask(question, { fromDraft: true }); }}>
      <button type="button" data-chat-add aria-label={t("Assistant.addAJournalEntry")} aria-haspopup="dialog"
        disabled={!canAddExpense} onClick={() => setPanel("record")}><Glyph name="plus" /></button>
      <div className="ask-field" data-pending={busy || undefined}>
        {!busy && <button type="button" data-chat-voice aria-label={t("Assistant.dictateAQuestion")} aria-haspopup="dialog" onClick={() => setPanel("voice")}>
          <Glyph name="waveform" />
        </button>}
        <textarea id="chat-input" ref={inputRef} rows={1} enterKeyHint="send" maxLength={maxQuestionLength}
          placeholder={t("Assistant.askAboutYourCar")} aria-label={t("Assistant.messageForTheAssistant")}
          value={question} onChange={event => changeQuestion(event.target.value)}
          onKeyDown={event => {
            if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
              event.preventDefault();
              ask(question, { fromDraft: true });
            }
          }} />
        <button type={busy ? "button" : "submit"} className="send-btn"
          aria-label={busy ? t("Assistant.stopResponse") : t("Assistant.send")} disabled={!busy && !question.trim()}
          onClick={busy && last ? () => stopResponse(last.id) : undefined}>
          {busy ? <span className="stop-response" aria-hidden="true" /> : <Glyph name="send" />}
        </button>
      </div>
    </form>

    {panel === "history" && wide && <MobileSheet className="assistant-history-sheet" title={historyTitle} sub={carName}
      onClose={() => setPanel(null)}>
      {current[0] && <div className="ask-current">
        <span>{current[0].question}</span>
        <small>{t("Assistant.current")}</small>
      </div>}
      {threads.map(({ id, index, title, unsent }) => <button type="button" className="auto-row" data-thread={index} key={id} onClick={() => switchThread(index)}>
        <Glyph name="clock" /><span>{title}{unsent && <small>{t("Assistant.unsent")}</small>}</span><Glyph name="chevron-right" />
      </button>)}
      {!current.length && !history.length && <button type="button" className="auto-row" onClick={() => {
        // Restore the chat's interactivity before the tap ends so iOS can focus the field.
        flushSync(() => setPanel(null));
        inputRef.current?.focus({ preventScroll: true });
      }}>
        <Glyph name="compose" /><span>{t("Assistant.askYourFirstQuestion")}</span><Glyph name="chevron-right" />
      </button>}
      <p className="mobile-empty">{t("Assistant.historyClearsWhenYouReloadOrCloseThe")}</p>
    </MobileSheet>}
    {panel === "history" && !wide && <MobileSheet className="events-panel assistant-history-sheet" title={historyTitle} sub={carName}
      onClose={() => setPanel(null)}>
      <div className="notif-list">
        {current[0] && <div className="notif-item" data-current-thread="">
          <span className="op-ico tint-teal"><Glyph name="sparkles" /></span>
          <span className="body"><span className="t">{current[0].question}</span><span className="m">{t("Assistant.current")}</span></span>
        </div>}
        {threads.map(({ id, index, title, unsent }) => <button type="button" className="notif-item" data-thread={index} key={id} onClick={() => switchThread(index)}>
          <span className="op-ico tint-amber"><Glyph name="clock" /></span>
          <span className="body"><span className="t">{title}</span>{unsent && <span className="m">{t("Assistant.unsent")}</span>}</span>
          <Glyph name="chevron-right" className="xs text-muted" />
        </button>)}
      </div>
      <p className="mobile-empty">{t("Assistant.historyClearsWhenYouReloadOrCloseThe")}</p>
    </MobileSheet>}
    {panel === "record" && <MobileSheet title={t("Assistant.addToJournal")} onClose={() => setPanel(null)}>
      {!isOnline && <p className="own-note" role="status">{t("R5Capture.filesOffline")}</p>}
      {recordOptions.map(([source, icon, russian, english]) => <button type="button" className="auto-row" data-entry={source}
        key={source} disabled={source !== "text" && !isOnline} onClick={() => {
        setPanel(null);
        openComposer(source);
      }}><Glyph name={icon} /><span>{t(russian, english)}</span></button>)}
    </MobileSheet>}
    {panel === "voice" && <Dictation onText={finishVoice} onCancel={() => setPanel(null)} onError={(message, partial) => {
      if (partial.trim()) finishVoice(partial);
      else setPanel(null);
      notify(message);
    }} />}
    {review && <MobileSheet title={t("Assistant.reviewBeforeSending")} busy={busy} onClose={() => setReview(undefined)}>
      <div className="ownership">
        <form className="own-stack" onSubmit={event => { event.preventDefault(); void explain(); }}>
          <AssistantConsentFields review={review} history={historyToSend} busy={busy} truncated={(last?.answer?.text.length ?? 0) > 3200}
            showTitle={false} onChange={next => setReview({ ...next, turnId: review.turnId })} />
          {busy && <><div className="own-note" role="status">{t("Assistant.waitingForTheAIResponse")}</div>
            <button type="button" onClick={() => stopResponse(review.turnId)}>{t("Assistant.stopResponse")}</button></>}
          {reviewError && <div className="own-error" role="alert">{reviewError}</div>}
          {!isOnline && !reviewError && <div className="own-note" role="status">{t("api.youReOfflineCheckYourConnectionAndTry")}</div>}
          <div className="own-row">
            <button type="button" disabled={busy} onClick={() => setReview(undefined)}>{t("Assistant.cancel")}</button>
            <button type="submit" className="own-primary" disabled={busy || !isOnline || !review.question.trim()}>{t("Assistant.sendToAI")}</button>
          </div>
        </form>
      </div>
    </MobileSheet>}
    {action && draftText && <MobileSheet title={`${t("Assistant.draft")} ${draftLabels[action.kind]}`} onClose={() => setAction(undefined)}>
      <div className="ownership own-stack">
        <p className="assistant-draft" style={{ whiteSpace: "pre-wrap" }}>{draftText}</p>
        <div className="own-actions"><button type="button" onClick={async () => {
          const copied = await copyText(draftText).catch(() => false);
          setCopyStatus(copied ? t("Assistant.draftCopied") : t("Assistant.selectAndCopyTheTextManually"));
        }}>{t("Assistant.copyDraft")}</button></div>
        <span className="own-note" role="status">{copyStatus}</span>
      </div>
    </MobileSheet>}
  </>;
}
