import { t } from "../lib/i18n.ts";
import { Suspense, use, useContext, useMemo, useRef, useState, type ReactNode } from "react";
import { DraggableSheet } from "./DraggableSheet.tsx";
import { SheetPresence } from "./SheetHost.ts";

interface LazySheetProps {
  open: boolean;
  keepMounted?: boolean;
  title: string;
  loadingLabel?: string;
  onClose: () => void;
  children: ReactNode;
}

export function LazySheet(props: LazySheetProps) {
  const [session, setSession] = useState({ open: props.open, id: 0 });
  if (session.open !== props.open) {
    // Reopening a dismissed form starts a fresh session even during its exit.
    setSession({
      open: props.open,
      id: props.open && !props.keepMounted ? session.id + 1 : session.id,
    });
  }
  return <LazySheetSession key={session.id} {...props} />;
}

// Keep the last open content mounted until its dialog finishes exiting.
// A fallback and its resolved sheet share the same opening.
function LazySheetSession({
  open, keepMounted = false, title, loadingLabel = t("LazySheet.loading"), onClose, children,
}: LazySheetProps) {
  const [lastOpen, setLastOpen] = useState<{ title: string; children: ReactNode } | null>(null);
  const loadingShown = useRef(false);
  const loadingEnter = useRef<Promise<unknown> | null>(null);
  // Keep a pending load from replacing the fallback during its exit.
  const closingFallback = useMemo(() => open ? null : new Promise<never>(() => {}), [open]);
  if (open && (lastOpen?.children !== children || lastOpen?.title !== title)) {
    setLastOpen({ title, children });
  }
  if (!open && !lastOpen && !keepMounted) return null;

  function finishClose() {
    loadingShown.current = false;
    setLastOpen(null);
  }

  return (
    <SheetPresence.Provider value={{ open, loadingShown, loadingEnter, onExited: finishClose }}>
      <Suspense fallback={(
        <DraggableSheet
          open={open || lastOpen !== null}
          loadingFallback
          title={open ? title : lastOpen?.title ?? title}
          onClose={onClose}
          leftAction={(
            <button type="button" className="sheet-nav-btn left" onClick={onClose}>{t("LazySheet.close")}</button>
          )}
        >
          <p role="status">{loadingLabel}</p>
        </DraggableSheet>
      )}>
        <ResolvedSheet closingFallback={closingFallback}>
          {open || keepMounted ? children : lastOpen?.children}
        </ResolvedSheet>
      </Suspense>
    </SheetPresence.Provider>
  );
}

function ResolvedSheet({ children, closingFallback }: {
  children: ReactNode;
  closingFallback: Promise<never> | null;
}) {
  const presence = useContext(SheetPresence);
  if (presence?.loadingShown.current) {
    if (closingFallback) use(closingFallback);
    if (presence.loadingEnter.current) use(presence.loadingEnter.current);
  }
  return children;
}
