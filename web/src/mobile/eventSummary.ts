import { language, t } from "../lib/i18n.ts";

const priority = { high: 0, overdue: 1, due_soon: 2, medium: 3, low: 4, activity: 5 };
const relative = new Intl.RelativeTimeFormat(language, { numeric: "auto" });

export interface EventTiming {
  key: string;
  urgency: keyof typeof priority;
  days?: number | null;
}

export function mostUrgent<T extends EventTiming>(events: readonly T[]): T | undefined {
  let first: T | undefined;
  for (const event of events) {
    if (!first || priority[event.urgency] < priority[first.urgency] ||
      (event.urgency === first.urgency && (event.days ?? Infinity) < (first.days ?? Infinity))) {
      first = event;
    }
  }
  return first;
}

export function newNotification<T extends EventTiming>(events: readonly T[], seen: ReadonlySet<string> | null, unread: ReadonlySet<string>) {
  if (!seen) return;
  return mostUrgent(events.filter(event => unread.has(event.key) && !seen.has(event.key)));
}

export function documentSummary(kind: "osago" | "license", days: number) {
  if (days < 0) return kind === "osago" ? t("Events.osagoExpired") : t("Events.licenseExpired");
  const when = relative.format(days, "day");
  return kind === "osago" ? t("Events.osagoExpires", { when }) : t("Events.licenseExpires", { when });
}
