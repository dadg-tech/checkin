import { Component, Suspense, lazy, useState, type ComponentType, type ReactNode } from "react";
import { t } from "../lib/i18n.ts";

interface ChunkErrorBoundaryProps {
  children: ReactNode;
  fallback: ReactNode;
}

interface ChunkErrorBoundaryState {
  failed: boolean;
}

// Keep a failed chunk local to its panel so it never replaces the workspace.
class ChunkErrorBoundary extends Component<ChunkErrorBoundaryProps, ChunkErrorBoundaryState> {
  state: ChunkErrorBoundaryState = { failed: false };

  static getDerivedStateFromError(): ChunkErrorBoundaryState {
    return { failed: true };
  }

  render(): ReactNode {
    return this.state.failed ? this.props.fallback : this.props.children;
  }
}

interface LazyPanelProps<P extends object> {
  load: () => Promise<{ default: ComponentType<P> }>;
  componentProps: P;
  loading: ReactNode;
  errorMessage: string;
  onClose?: () => void;
  closeLabel?: string;
}

export function LazyPanel<P extends object>({
  load, componentProps, loading, errorMessage, onClose, closeLabel = t("LazySheet.close"),
}: LazyPanelProps<P>) {
  "use no memo";
  const [attempt, setAttempt] = useState(0);
  return (
    <ChunkErrorBoundary
      key={attempt}
      fallback={(
        <div className="sheet-error-box" role="alert">
          <span>{errorMessage}</span>
          <button type="button" className="sheet-retry-btn" onClick={() => setAttempt((value) => value + 1)}>
            {t("App.retry")}
          </button>
          {onClose && (
            <button type="button" className="sheet-retry-btn" onClick={onClose}>
              {closeLabel}
            </button>
          )}
        </div>
      )}
    >
      <Suspense fallback={loading}>
        <LazyChunk load={load} componentProps={componentProps} />
      </Suspense>
    </ChunkErrorBoundary>
  );
}

function LazyChunk<P extends object>({ load, componentProps }: Pick<LazyPanelProps<P>, "load" | "componentProps">) {
  const [Chunk] = useState(() => lazy(load));
  return <Chunk {...componentProps} />;
}
