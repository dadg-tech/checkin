import { t } from "../lib/i18n.ts";
import { Component, type ReactNode } from "react";
import { reportClientError } from "../lib/error-tracker.ts";

interface ErrorBoundaryProps {
  children: ReactNode;
}

interface ErrorBoundaryState {
  hasError: boolean;
}

export class ErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
  state: ErrorBoundaryState = { hasError: false };

  static getDerivedStateFromError(): ErrorBoundaryState {
    return { hasError: true };
  }

  componentDidCatch(): void {
    reportClientError("render");
  }

  render(): ReactNode {
    if (!this.state.hasError) {
      return this.props.children;
    }
    return (
      <div className="app-stage flex justify-center">
        <div className="app-viewport relative flex flex-col">
          <div className="app-canvas relative min-h-0 flex flex-col">
            <main className="auth-screen">
              <div className="auth-card" role="alert">
                <div className="auth-brand grid gap-2">
                  <h1 className="auth-title">{t("ErrorBoundary.checkIn")}</h1>
                  <p className="auth-subtitle">
                    {t("ErrorBoundary.thisScreenCouldNotLoadRefreshToTry")}
                  </p>
                </div>
                <button
                  type="button"
                  className="auth-primary-btn"
                  onClick={() => window.location.reload()}
                >
                  {t("ErrorBoundary.refresh")}
                </button>
              </div>
            </main>
          </div>
        </div>
      </div>
    );
  }
}
