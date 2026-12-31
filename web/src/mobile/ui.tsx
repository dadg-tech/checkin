import { lazy, Suspense, useState, type ComponentProps, type ComponentPropsWithRef, type ReactNode } from "react";
import { t } from "../lib/i18n.ts";
import { useMobile } from "./context.ts";
import { Glyph } from "../ui/Icon.tsx";
import { useHorizontalSwipe } from "../lib/useHorizontalSwipe.ts";

export { Glyph };

export function AvatarImage() {
  const { user } = useMobile();
  const [broken, setBroken] = useState<string>();
  return user.avatarUrl && user.avatarUrl !== broken
    ? <img src={user.avatarUrl} alt="" referrerPolicy="no-referrer" onError={() => setBroken(user.avatarUrl ?? undefined)} />
    : user.displayName.trim().slice(0, 1).toUpperCase() || <Glyph name="person" />;
}

export function BackButton({ className = "", ...props }: ComponentPropsWithRef<"button">) {
  return <button type="button" className={`m-back icon-only ${className}`.trim()} aria-label={t("ui.back")} {...props}>
    <Glyph name="chevron-left" />
  </button>;
}

export function MobileHead({ title, sub, onBack, action, onSwipe }: {
  title: string;
  sub?: ReactNode;
  onBack?: () => void;
  action?: ReactNode;
  onSwipe?: (step: number) => void | false;
}) {
  const { platform } = useMobile();
  const Heading = platform === "mobile" ? "h1" : "h2";
  const swipe = useHorizontalSwipe(Boolean(onSwipe), step => onSwipe?.(step), true);
  return (
    <header className={onBack ? "m-head has-back" : "m-head"}>
      <div className="m-head-main" {...(onSwipe && swipe)}>
        <div className="m-title-row">
          {onBack && <BackButton onClick={onBack} />}
          <div>
            <Heading className="m-title">{title}</Heading>
            {sub && <div className="m-sub">{sub}</div>}
          </div>
        </div>
      </div>
      {action}
    </header>
  );
}

const LazyMobileSheet = lazy(() => import("./MobileSheet.tsx").then(m => ({ default: m.MobileSheet })));

export function MobileSheet(props: ComponentProps<typeof LazyMobileSheet>) {
  return <Suspense fallback={null}><LazyMobileSheet {...props} /></Suspense>;
}
