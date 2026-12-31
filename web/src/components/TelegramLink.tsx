import { language, t } from "../lib/i18n.ts";
import { useAppInfo } from "../lib/app-info.ts";
import type { ReactNode } from "react";
import { getTelegramWebApp, isTelegramMiniApp } from "../lib/telegram.ts";
import { Icon, TelegramIcon } from "../ui/Icon.tsx";

export const driveInPrice = t("R5Account.tributePrice", {
  price: new Intl.NumberFormat(language === "ru" ? "ru-RU" : "en", {
    style: "currency", currency: "RUB", maximumFractionDigits: 0,
  }).format(149).replaceAll(" ", " "),
});

interface TelegramLinkProps {
  href: string;
  className: string;
  children: ReactNode;
}

export function SubscribeLink({ className, children }: Omit<TelegramLinkProps, "href">) {
  // The server rechecks availability on click, even if this tab was opened before sales stopped.
  return (
    <a className={className} href="/api/v1/access/subscribe" target="_blank" rel="noopener noreferrer">
      {children}
    </a>
  );
}

export function TelegramLink({ href, className, children }: TelegramLinkProps) {
  return (
    <a
      className={className}
      href={href}
      target="_blank"
      rel="noopener noreferrer"
      onClick={(event) => {
        if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey || !isTelegramMiniApp()) return;
        const telegram = getTelegramWebApp();
        if (!telegram?.openTelegramLink || event.currentTarget.origin !== "https://t.me") return;
        try {
          telegram.openTelegramLink(event.currentTarget.href);
          event.preventDefault();
        } catch {
          // Keep the normal t.me link usable when the Telegram bridge fails.
        }
      }}
    >
      {children}
    </a>
  );
}

export function useSupportUrl(source: "profile" | "login") {
  const supportBotUrl = useAppInfo()?.supportBotUrl;
  if (!supportBotUrl) return null;
  const href = new URL(supportBotUrl);
  href.searchParams.set("start", source);
  return href.href;
}

export function SupportLink({ source, children = t("TelegramLink.contactSupport") }: { source: "profile" | "login"; children?: string }) {
  const href = useSupportUrl(source);
  if (!href) return null;
  return (
    <TelegramLink
      href={href}
      className={source === "profile" ? "form-cell disclosure-btn" : "support-link"}
    >
      <TelegramIcon /> {children}
      {source === "profile" && <Icon name="next" size={12} weight="bold" />}
    </TelegramLink>
  );
}
