import { t } from "../../lib/i18n.ts";
import type { useExpensesQuery } from "../../lib/queries.ts";

type Month = ReturnType<typeof useExpensesQuery>;

export function paymentCheckReady(month: Month) {
  return month.isSuccess && !month.isPaused && !month.isFetching && !month.isPlaceholderData;
}

export function PaymentCheckStatus({ month }: { month: Month }) {
  if (paymentCheckReady(month)) return null;
  if (month.isPaused || month.isError) return <p role={month.isPaused ? "status" : "alert"} className="own-note">
    {month.isPaused ? t("ServicePayment.checkOffline") : t("ServicePayment.couldNotCheckTheLogbook")}{" "}
    <button type="button" disabled={month.isFetching} onClick={() => void month.refetch()}>{t("ServicePayment.retry")}</button>
  </p>;
  return <p role="status" className="own-note">{t("ServicePayment.checkingTheLogbookForThisPayment")}</p>;
}
