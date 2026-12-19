import { language, t } from "../../lib/i18n.ts";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { ErrorBoundary } from "../../components/ErrorBoundary.tsx";
import { PartsApp } from "./PartsApp.tsx";
import "../../styles/tokens.css";
import "../../styles/base.css";
import "../../styles/list.css";
import "../../styles/sheet.css";
import "../../styles/maintenance.css";
import "../../components/ownership/OwnershipSheet.css";
import "./PartsApp.css";

document.documentElement.lang = language;
document.title = t("main.partsAndTiresCheckIn");

const root = document.getElementById("root");
if (!root) throw new Error("Root element #root not found");

const client = new QueryClient({ defaultOptions: { queries: { retry: 1 } } });

createRoot(root).render(
  <StrictMode>
    <ErrorBoundary>
      <QueryClientProvider client={client}>
        <PartsApp />
      </QueryClientProvider>
    </ErrorBoundary>
  </StrictMode>,
);
