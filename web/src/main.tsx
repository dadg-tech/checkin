import { language, t } from "./lib/i18n.ts";
import { StrictMode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { queryKeys, sessionOptions } from "./lib/queries.ts";
import { garageScreen } from "./lib/startup.ts";
import { isTelegramMiniApp } from "./lib/telegram.ts";
import { ErrorBoundary } from "./components/ErrorBoundary.tsx";
import { initErrorTracker } from "./lib/error-tracker.ts";
import "./styles/tokens.css";
import "./styles/base.css";
import "./styles/layout.css";
import "./styles/auth.css";

document.documentElement.lang = language;
document.title = t("main.checkInMyGarage");

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      retry: 1,
      refetchOnWindowFocus: true,
    },
    mutations: {
      retry: 0,
    },
  },
});

const rootEl = document.getElementById("root");
if (!rootEl) {
  throw new Error("Root element #root not found");
}

initErrorTracker();

// Only warm code here. SessionGate still verifies the signed launch and
// resolves browser storage before any account or vehicle data is rendered.
// A different tab can sign out while React is still downloading. In that
// short window discard the speculative read and let the gate fetch afresh.
function discardSession() {
  queryClient.removeQueries({ queryKey: queryKeys.session });
  queryClient.removeQueries({ queryKey: ["account"] });
}
window.addEventListener("storage", discardSession);
const session = queryClient.fetchQuery(sessionOptions(queryClient));
const miniApp = isTelegramMiniApp();
if (miniApp) void queryClient.prefetchQuery(garageScreen);
void session.then(data => {
  if (miniApp || data.transferPending) return;
  if (data.authenticated) void queryClient.prefetchQuery(garageScreen);
}).catch(() => { /* The session and screen have their own retry UI. */ });

void Promise.all([import("react-dom/client"), import("./SessionGate.tsx")]).then(([{ createRoot }, { SessionGate }]) => {
  window.removeEventListener("storage", discardSession);
  createRoot(rootEl).render(
    <StrictMode>
      <ErrorBoundary>
        <QueryClientProvider client={queryClient}>
          <SessionGate />
        </QueryClientProvider>
      </ErrorBoundary>
    </StrictMode>,
  );

  // Sample each page independently and let the first paint finish before loading observers.
  if (Math.random() < 0.1) {
    const loadVitals = () => {
      void import("./infrastructure/web-vitals.ts").then(({ startWebVitals }) => startWebVitals()).catch(() => {});
    };
    if (typeof window.requestIdleCallback === "function") {
      window.requestIdleCallback(loadVitals, { timeout: 2_000 });
    } else {
      window.setTimeout(loadVitals, 1_000);
    }
  }
}).catch(() => {
  window.removeEventListener("storage", discardSession);
  const retry = document.createElement("button");
  retry.textContent = "Не удалось загрузить Чек-ин. Повторить";
  retry.onclick = () => window.location.reload();
  rootEl.replaceChildren(retry);
});
