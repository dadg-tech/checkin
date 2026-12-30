import { t } from "./i18n.ts";
import { getTelegramWebApp } from "./telegram.ts";

export async function shareLink(
  url: string,
  inMiniApp: boolean,
  title: string,
  copiedMessage: string,
  onManual?: () => void,
): Promise<string> {
  try {
    const telegram = inMiniApp ? getTelegramWebApp() : null;
    if (telegram?.openTelegramLink) {
      telegram.openTelegramLink(`https://t.me/share/url?url=${encodeURIComponent(url)}`);
      return "";
    }
    if (navigator.share) {
      await navigator.share({ title, url });
      return "";
    }
  } catch (error) {
    if (error instanceof DOMException && error.name === "AbortError") return "";
  }
  try {
    await navigator.clipboard.writeText(url);
    return copiedMessage;
  } catch {
    onManual?.();
    return t("CopyInviteButton.copyTheLinkManually");
  }
}
