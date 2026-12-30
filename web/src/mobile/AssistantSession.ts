import { skipToken, useQuery, useQueryClient } from "@tanstack/react-query";
import type { AssistantResponse } from "@shared/types";
import type { GarageAnswer } from "../lib/assistant.ts";
import { useCarScope } from "../lib/car-scope.ts";

export interface ChatTurn {
  id: string;
  question: string;
  /** Actual query sent to the local assistant when the visible label differs. */
  prompt?: string;
  answer?: GarageAnswer;
  error?: string;
  explaining?: boolean;
  explanation?: AssistantResponse & { question: string };
}

interface ChatSession {
  current: ChatTurn[];
  history: { id: string; turns: ChatTurn[]; draft: string }[];
  draft: string;
}

// Requests survive screen changes. Each turn can only stop its own request.
const activeRequests = new Map<string, AbortController>();

export function stopResponse(id: string) {
  activeRequests.get(id)?.abort();
}

const emptySession: ChatSession = { current: [], history: [], draft: "" };

export function useAssistantSession() {
  const client = useQueryClient();
  const { key } = useCarScope();
  const queryKey = key(["mobile-assistant-session"]);
  // Session-only, like the prototype. Account query removal also clears these chats.
  const { data: session = emptySession } = useQuery<ChatSession>({ queryKey, queryFn: skipToken, initialData: emptySession, gcTime: Infinity });
  const read = () => client.getQueryData<ChatSession>(queryKey);

  function update(change: (previous: ChatSession) => ChatSession) {
    client.setQueryData<ChatSession>(queryKey, previous => previous && change(previous));
  }

  function updateTurn(id: string, change: (previous: ChatTurn) => ChatTurn) {
    update(previous => {
      const apply = (thread: ChatTurn[]) => thread.map(turn => turn.id === id ? change(turn) : turn);
      if (previous.current.some(turn => turn.id === id)) return { ...previous, current: apply(previous.current) };
      const index = previous.history.findIndex(thread => thread.turns.some(turn => turn.id === id));
      if (index < 0) return previous;
      return { ...previous, history: previous.history.map((thread, i) => i === index ? { ...thread, turns: apply(thread.turns) } : thread) };
    });
  }

  async function run<T>(id: string, request: (signal: AbortSignal) => Promise<T>) {
    const cache = client.getQueryCache();
    const owner = cache.find({ queryKey, exact: true });
    const controller = new AbortController();
    activeRequests.set(id, controller);
    // Changing screens doesn't cancel a sent message. Ending the account session does.
    const unsubscribe = cache.subscribe(event => {
      if (event.type === "removed" && event.query === owner) controller.abort();
    });
    try {
      if (!owner) controller.abort();
      const result = await request(controller.signal);
      controller.signal.throwIfAborted();
      return result;
    } catch (error) {
      controller.signal.throwIfAborted();
      throw error;
    } finally {
      activeRequests.delete(id);
      unsubscribe();
    }
  }

  return { session, read, update, updateTurn, run };
}
