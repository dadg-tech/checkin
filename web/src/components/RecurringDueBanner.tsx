import { t } from "../lib/i18n.ts";
import { useRef, useState } from "react";
import type { ExpenseTemplate, RecurringPaymentCandidate } from "@shared/types";
import { ApiError, getErrorMessage } from "../lib/api.ts";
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
  useUpdateTemplateMutation,
} from "../lib/queries.ts";
import "./RecurringDueBanner.css";

export function RecurringDueBanner({ enabled = true }: { enabled?: boolean }) {
  const { carId, userId } = useCarScope();
  const { readOnly } = useGarageAccess();
  const { data: garage } = useCarsQuery(userId, false);
  const car = garage?.cars.find((entry) => entry.id === carId);
  const canAct = enabled && !readOnly && car?.writesAllowed !== false && !car?.archivedAt;
  const { data } = useTemplatesQuery(canAct, true);
  const today = data?.serverDay;
  if (!canAct || !today) return null;

  const due = data.items
    .flatMap((template) => {
      const date = template.nextDueDate;
      return template.canManage !== false && template.recurrenceKind && date && date <= today
        ? [{ template, date }]
        : [];
    })
    .sort((a, b) => a.date.localeCompare(b.date));

  if (!due.length) return null;

  return (
    <section className="recurring-due" aria-label={t("RecurringDueBanner.recurringPaymentsDue")}>
      <h2 className="recurring-due-title">{t("RecurringDueBanner.recurringPayments")}</h2>
      {due.map(({ template, date }) => (
        <RecurringDuePayment key={`${carId}:${template.id}:${date}`} template={template} dueDate={date} today={today} />
      ))}
    </section>
  );
}

function RecurringDuePayment({ template, dueDate, today }: {
  template: ExpenseTemplate; dueDate: string; today: string;
}) {
  const confirm = useConfirmRecurringTemplateMutation();
  const skip = useSkipRecurringTemplateMutation();
  const postpone = useUpdateTemplateMutation();
  const requestKey = useRef<string | undefined>(undefined);
  const [error, setError] = useState<string>();
  const [handled, setHandled] = useState(false);
  const [candidates, setCandidates] = useState<RecurringPaymentCandidate[]>();
  const [until, setUntil] = useState("");
  const busy = confirm.isPending || skip.isPending || postpone.isPending;

  async function act(action: "confirm" | "skip" | "postpone", existingExpenseId?: number) {
    if (busy || handled) return;
    setError(undefined);
    const input = { id: template.id, dueDate };
    try {
      if (action === "confirm") {
        requestKey.current ??= generateIdempotencyKey();
        await confirm.mutateAsync({ ...input, idempotencyKey: requestKey.current, existingExpenseId });
      } else if (action === "skip") {
        await skip.mutateAsync(input);
      } else {
        await postpone.mutateAsync({ id: template.id, body: { postpone: { dueDate, until } } });
      }
      setHandled(true);
    } catch (err) {
      if (err instanceof ApiError && err.code === "recurring_payment_match") setCandidates(err.paymentCandidates ?? []);
      setError(err instanceof ApiError && err.code === "recurring_payment_match"
        ? t("RecurringDueBanner.checkExisting")
        : err instanceof ApiError && err.field === "postpone.until"
          ? t("RecurringDueBanner.postponeHint")
          : getErrorMessage(err));
    }
  }

  return (
    <div className="recurring-due-payment grid gap-2" aria-busy={busy}>
      <div className="recurring-due-details grid wrap-anywhere">
        <strong>{template.name}</strong>
        <span className="tnum">{template.amountKopecks !== null && formatKopecks(template.amountKopecks)}</span>
        <time dateTime={dueDate}>{formatFullDateRu(dueDate)}</time>
      </div>
      <details>
        <summary>{t("RecurringDueBanner.postpone")}</summary>
        <p className="expenses-meta">{t("RecurringDueBanner.postponeHint")}</p>
        <label>
          {t("RecurringDueBanner.newDate")}
          <input type="date" value={until} onChange={event => setUntil(event.target.value)} disabled={busy || handled} />
        </label>
        <button type="button" className="maintenance-action" disabled={busy || handled || until <= today} onClick={() => void act("postpone")}>
          {t("RecurringDueBanner.postpone")}
        </button>
      </details>
      <div className="recurring-due-actions grid grid-cols-2 gap-2">
        <button type="button" className="maintenance-action primary" disabled={busy || handled} onClick={() => void act("confirm")}>{t("RecurringDueBanner.recordPayment")}</button>
        <button type="button" className="maintenance-action" disabled={busy || handled} onClick={() => void act("skip")}>{t("RecurringDueBanner.skip")}</button>
      </div>
      {candidates && <div className="recurring-due-payment grid gap-2">
        {candidates.map(candidate => <button key={candidate.id} type="button" className="maintenance-action"
          disabled={busy || handled} onClick={() => void act("confirm", candidate.id)}>
          {t("RecurringDueBanner.linkPayment")} · {formatFullDateRu(candidate.date)} · {candidate.comment || candidate.source} · #{candidate.id}
        </button>)}
        <button type="button" className="maintenance-action" disabled={busy || handled} onClick={() => void act("confirm", 0)}>
          {t("RecurringDueBanner.separatePayment")}
        </button>
      </div>}
      {error && <p className="template-field-error" role="alert">{error}</p>}
    </div>
  );
}
