import { t } from "../lib/i18n.ts";
import { useRef, useState } from "react";
import type { ExpenseTemplate } from "@shared/types";
import { getErrorMessage } from "../lib/api.ts";
import { useCarScope } from "../lib/car-scope.ts";
import { formatFullDateRu } from "../lib/date.ts";
import { generateIdempotencyKey } from "../lib/draft.ts";
import { useGarageAccess } from "../lib/garage-access.tsx";
import { formatKopecks } from "../lib/money.ts";
import {
  useCarsQuery,
  useConfirmRecurringTemplateMutation,
  useSkipRecurringTemplateMutation,
  useTemplatesQuery,
} from "../lib/queries.ts";
import "./RecurringDueBanner.css";

export function RecurringDueBanner({ enabled = true }: { enabled?: boolean }) {
  const { carId, userId } = useCarScope();
  const { readOnly } = useGarageAccess();
  const { data: garage } = useCarsQuery(userId, false);
  const car = garage?.cars.find((entry) => entry.id === carId);
  const canAct = enabled && !readOnly && car?.writesAllowed !== false && !car?.archivedAt;
  const query = useTemplatesQuery(canAct);
  const today = new Date().toLocaleDateString("sv-SE", { timeZone: "Europe/Moscow" });
  const due = query.data?.items
    .flatMap((template) => {
      const date = template.nextDueDate;
      return template.canManage !== false && template.recurrenceKind && date && date <= today
        ? [{ template, date }]
        : [];
    })
    .sort((a, b) => a.date.localeCompare(b.date));

  if (!canAct || !due?.length) return null;

  return (
    <section className="recurring-due" aria-label={t("RecurringDueBanner.recurringPaymentsDue")}>
      <h2 className="recurring-due-title">{t("RecurringDueBanner.recurringPayments")}</h2>
      {due.map(({ template, date }) => (
        <RecurringDuePayment key={`${carId}:${template.id}:${date}`} template={template} dueDate={date} />
      ))}
    </section>
  );
}

function RecurringDuePayment({ template, dueDate }: { template: ExpenseTemplate; dueDate: string }) {
  const confirm = useConfirmRecurringTemplateMutation();
  const skip = useSkipRecurringTemplateMutation();
  const requestKey = useRef<string | undefined>(undefined);
  const [error, setError] = useState<string>();
  const [handled, setHandled] = useState(false);
  const busy = confirm.isPending || skip.isPending;

  async function act(action: "confirm" | "skip") {
    if (busy || handled) return;
    setError(undefined);
    const input = { id: template.id, dueDate };
    try {
      if (action === "confirm") {
        requestKey.current ??= generateIdempotencyKey();
        await confirm.mutateAsync({ ...input, idempotencyKey: requestKey.current });
      } else {
        await skip.mutateAsync(input);
      }
      setHandled(true);
    } catch (err) {
      setError(getErrorMessage(err));
    }
  }

  return (
    <div className="recurring-due-payment" aria-busy={busy}>
      <div className="recurring-due-details">
        <strong>{template.name}</strong>
        <span className="tnum">{template.amountKopecks !== null && formatKopecks(template.amountKopecks)}</span>
        <time dateTime={dueDate}>{formatFullDateRu(dueDate)}</time>
      </div>
      <div className="recurring-due-actions">
        <button type="button" className="maintenance-action primary" disabled={busy || handled} onClick={() => void act("confirm")}>{t("RecurringDueBanner.recordPayment")}</button>
        <button type="button" className="maintenance-action" disabled={busy || handled} onClick={() => void act("skip")}>{t("RecurringDueBanner.skip")}</button>
      </div>
      {error && <p className="template-field-error" role="alert">{error}</p>}
    </div>
  );
}
