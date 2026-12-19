import { t } from '../lib/i18n.ts';
import { useEffect, useState } from "react";

export function CopyInviteButton({ url, className, label }: { url: string; className: string; label: string }) {
  const [feedback, setFeedback] = useState("");
  useEffect(() => {
    if (!feedback) return;
    const timer = window.setTimeout(() => setFeedback(""), 3000);
    return () => window.clearTimeout(timer);
  }, [feedback]);

  async function copy() {
    try {
      await navigator.clipboard.writeText(url);
      setFeedback(t("CopyInviteButton.copied"));
    } catch {
      setFeedback(t("CopyInviteButton.copyTheLinkManually"));
    }
  }

  return <button type="button" className={className} aria-live="polite" onClick={() => void copy()}>
    {feedback || label}
  </button>;
}
