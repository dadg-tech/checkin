import { GlassButton } from "../ui/GlassSurface.tsx";
import { cloneElement, type ButtonHTMLAttributes, type ReactElement, useContext, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { Sheet } from "../ui/Sheet.tsx";
import { SheetPresence } from "../components/SheetHost.ts";
import { t } from "../lib/i18n.ts";
import { syncTelegramBackButton } from "../lib/telegram.ts";
import { useOptionalWorkspaceSession } from "../lib/workspace-session.ts";
import { useMobile } from "./context.ts";
import { Glyph } from "../ui/Icon.tsx";
import { useHorizontalSwipe } from "./useHorizontalSwipe.ts";

export { Glyph };

export function AvatarImage() {
  const { user } = useMobile();
  const [broken, setBroken] = useState<string>();
  return user.avatarUrl && user.avatarUrl !== broken
    ? <img src={user.avatarUrl} alt="" referrerPolicy="no-referrer" onError={() => setBroken(user.avatarUrl ?? undefined)} />
    : user.displayName.trim().slice(0, 1).toUpperCase() || <Glyph name="person" />;
}

export function MobileAvatar() {
  const { platform, openProfile, profileRef } = useMobile();
  if (platform !== "mobile") return null;
  return (
    <GlassButton ref={profileRef} className="avatar" data-route-opener="profile" type="button" onClick={openProfile} aria-label={t("ui.profileAndSettings")}>
      <AvatarImage />
    </GlassButton>
  );
}

export function MobileHead({ title, sub, onBack, action, onSwipe }: {
  title: string;
  sub?: ReactNode;
  onBack?: () => void;
  action?: ReactNode;
  onSwipe?: (step: number) => void | false;
}) {
  const { page, platform, openSearch } = useMobile();
  const swipe = useHorizontalSwipe(Boolean(onSwipe), step => onSwipe?.(step), true);
  return (
    <header className={onBack ? "m-head has-back" : "m-head"}>
      <div className="m-head-main" {...(onSwipe && swipe)}>
        <div className="m-title-row">
          {onBack && <GlassButton className="m-back icon-only" type="button" aria-label={t("ui.back")} onClick={onBack}>
            <Glyph name="back" className="sm" />
          </GlassButton>}
          <div>
            <h1 className="m-title">{title}</h1>
            {sub && <div className="m-sub">{sub}</div>}
          </div>
        </div>
      </div>
      {action === undefined && !onBack ? <div className="m-actions">
        {platform === "mobile" && <GlassButton type="button" className="m-icon" aria-label={t("WorkspaceChrome.searchTheApp")}
          title={t("WorkspaceChrome.searchTheApp")} data-route-opener="search" onClick={openSearch}><Glyph name="search" /></GlassButton>}
        {(page !== "more" || platform !== "mobile") && <MobileAvatar />}
      </div> : action}
    </header>
  );
}

export function MobileSheet({ title, sub, onClose, onBack = onClose, children, footer, submitAction, headerAction, className = "", footerClassName = "", registered, busy = false, instantOpen, sharedOriginKey, sharedHeaderKey }: {
  title: string;
  sub?: string;
  onClose: () => void;
  onBack?: () => void;
  children: ReactNode;
  footer?: ReactNode;
  submitAction?: ReactElement<ButtonHTMLAttributes<HTMLButtonElement>> | false;
  headerAction?: ReactNode;
  className?: string;
  footerClassName?: string;
  registered?: boolean;
  busy?: boolean;
  instantOpen?: boolean;
  sharedOriginKey?: string;
  sharedHeaderKey?: string;
}) {
  const compact = useOptionalWorkspaceSession()?.platform === "mobile";
  const save = compact && submitAction && cloneElement(submitAction, {
    className: "panel-save",
    children: <><Glyph name="check" /><span className="sr-only">{submitAction.props.children}</span></>,
  });
  const visible = useContext(SheetPresence)?.open ?? true;
  const close = useRef(onBack);
  useLayoutEffect(() => { close.current = onBack; }, [onBack]);
  useLayoutEffect(() => {
    if (!visible) return;
    const trigger = document.activeElement;
    return () => queueMicrotask(() => {
      if (trigger instanceof HTMLElement && trigger.isConnected && document.activeElement === document.body) {
        trigger.focus({ preventScroll: true });
      }
    });
  }, [visible]);
  useEffect(() => {
    if (visible) return syncTelegramBackButton(true, () => { if (!busy) close.current(); }, 1);
  }, [visible, busy]);

  return (
    <Sheet open instantOpen={instantOpen} title={title} mobilePanel={{ className, sub, footerClassName, registered, sharedHeaderKey }}
      dismissDisabled={busy} sharedOriginKey={sharedOriginKey} onClose={onBack} leftAction={save || headerAction}
      bottomAction={!compact && submitAction ? <>{footer}{submitAction}</> : footer}
      rightAction={<GlassButton type="button" className="panel-close" onClick={onClose} disabled={busy} aria-label={t("ui.close")}>
        <Glyph name="xmark" className="sm" />
      </GlassButton>}>
      {children}
    </Sheet>
  );
}
