import { useRef, useState, type FormEvent } from "react";
import type { ParkingSession } from "@shared/types";
import { t } from "../../lib/i18n.ts";
import { generateIdempotencyKey } from "../../lib/draft.ts";
import { kopecksToInputString, ledgerLabel, parseRublesToKopecks } from "../../lib/money.ts";
import { estimateParkingCostKopecks } from "../../lib/parking-sms.ts";
import type { ParkingMutation } from "./ParkingControls.tsx";

export function ParkingExpenseForm({ active, mutation, onSaved }: {
  active: ParkingSession;
  mutation: ParkingMutation;
  onSaved?: () => void;
}) {
  const [amount, setAmount] = useState<string | null>(null);
  const [finish, setFinish] = useState(active.endedAt === null);
  const [error, setError] = useState("");
  const attempt = useRef<{ amount: number; finish: boolean; key: string } | null>(null);
  if (active.expenseId !== null) return <p className="parking-recorded">{t("ParkingSheet.expenseRecorded")}</p>;

  function submit(event: FormEvent) {
    event.preventDefault();
    if (mutation.isPending) return;
    const parsed = parseRublesToKopecks(amount ?? "");
    if (parsed === null || parsed < 1) {
      setError(t("ParkingSheet.enterAnAmountAboveZero"));
      return;
    }
    setError("");
    if (attempt.current?.amount !== parsed || attempt.current.finish !== finish) {
      attempt.current = { amount: parsed, finish, key: generateIdempotencyKey() };
    }
    mutation.mutate({ kind: "expense", id: active.id, body: { amountKopecks: parsed, finish }, key: attempt.current.key }, { onSuccess: onSaved });
  }

  return amount === null ? (
    <button className="sheet-primary-btn" type="button" disabled={mutation.isPending} onClick={() => {
      const cost = estimateParkingCostKopecks(active.startedAt, active.endedAt ?? Date.now(), active.hourlyRateKopecks ?? 0);
      setAmount(cost ? kopecksToInputString(cost) : "");
    }}>{t("ParkingSheet.recordExpense")}</button>
  ) : (
    <form className={active.endedAt ? "parking-layout" : "parking-card"} onSubmit={submit}>
      <fieldset className="parking-layout" disabled={mutation.isPending}>
        <label>{ledgerLabel(t("ParkingSheet.amount"))}<input inputMode="decimal" value={amount} onChange={event => setAmount(event.target.value)} /></label>
        {active.endedAt === null && <label className="parking-checkbox"><input type="checkbox" checked={finish}
          onChange={event => setFinish(event.target.checked)} />{t("ParkingSheet.endParkingNow")}</label>}
        {error && <p role="alert">{error}</p>}
        <button className="sheet-primary-btn" type="submit">{t("ParkingSheet.saveExpense")}</button>
        <button type="button" onClick={() => setAmount(null)}>{t("ParkingSheet.cancel")}</button>
      </fieldset>
    </form>
  );
}
