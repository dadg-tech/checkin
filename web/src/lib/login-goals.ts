export const loginGoals = ["estimate", "forecast", "passport"] as const;
export type LoginGoal = typeof loginGoals[number];
const storageKey = "checkin.login.goal";

export function loginGoal(query: URLSearchParams): LoginGoal | null {
  return loginGoals.find(goal => goal === query.get("action")) ?? null;
}

export function allowLoginGoal(query: URLSearchParams) {
  return !["transfer", "tab", "item", "expense", "notification", "mcp", "bank", "car", "admin", "reauth"].some(key => query.has(key)) &&
    (!query.has("action") || loginGoal(query) !== null);
}

export function selectLoginGoal(goal: LoginGoal | null) {
  const url = new URL(window.location.href);
  if (goal) url.searchParams.set("action", goal);
  else url.searchParams.delete("action");
  window.history.replaceState(window.history.state, "", url);
  try {
    if (goal) sessionStorage.setItem(storageKey, goal);
    else sessionStorage.removeItem(storageKey);
  } catch {
    // The URL still carries the chosen action when tab storage is unavailable.
  }
}

export function consumeLoginGoal(action: string | undefined) {
  try {
    const saved = sessionStorage.getItem(storageKey);
    sessionStorage.removeItem(storageKey);
    return loginGoals.find(goal => goal === saved && goal === action);
  } catch {
    return undefined;
  }
}
