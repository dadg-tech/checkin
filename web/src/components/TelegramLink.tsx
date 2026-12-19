import { t } from "../lib/i18n.ts";
import { useAppInfo } from "../lib/app-info.ts";
import type { ReactNode } from "react";
import { getTelegramWebApp, isTelegramMiniApp } from "../lib/telegram.ts";
import { ChevronRightIcon, TelegramIcon } from "./Icons.tsx";

export const driveInPrice = "149 ₽ в месяц плюс сбор Tribute, если он применим.";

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

export function SupportLink({ source, children = t("Написать в поддержку", "Contact support") }: { source: "profile" | "login"; children?: string }) {
  const supportBotUrl = useAppInfo()?.supportBotUrl;
  if (!supportBotUrl) return null;
  const href = new URL(supportBotUrl);
  href.searchParams.set("start", source);
  return (
    <TelegramLink
      href={href.href}
      className={source === "profile" ? "form-cell disclosure-btn" : "support-link"}
    >
      <TelegramIcon /> {children}
      {source === "profile" && <ChevronRightIcon />}
    </TelegramLink>
  );
}
