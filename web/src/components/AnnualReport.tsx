import { useState } from "react";
import type { MonthlySummaryResponse } from "@shared/types";
import { annualReport } from "../lib/annual-report.ts";
import { t } from "../lib/i18n.ts";
import "./ExpenseAnalytics.css";
import "./AnnualReport.css";

type Props = { summary: MonthlySummaryResponse; currency: string };

export function AnnualReport({ summary, currency }: Props) {
  const [includeCosts, setIncludeCosts] = useState(false);
  const [feedback, setFeedback] = useState("");
  const report = annualReport(summary, currency, includeCosts);

  async function send(action: "share" | "copy") {
    setFeedback("");
    try {
      if (action === "share") await navigator.share({ text: report.text });
      else {
        await navigator.clipboard.writeText(report.text);
        setFeedback(t("AnnualReport.reportCopied"));
      }
    } catch (error) {
      if (error instanceof DOMException && error.name === "AbortError") return;
      setFeedback(t("AnnualReport.downloadTheReportOrCopyTheTextManually"));
    }
  }

  function download() {
    const link = document.createElement("a");
    const url = URL.createObjectURL(new Blob([report.text], { type: "text/plain;charset=utf-8" }));
    link.href = url;
    link.download = report.filename;
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  return (
    <details className="annual-report" onToggle={(event) => {
      if (!event.currentTarget.open) {
        setIncludeCosts(false);
        setFeedback("");
      }
    }}>
      <summary>{t("AnnualReport.annualReportWithoutPersonalDetails")}</summary>
      <p className="expenses-meta">{t("AnnualReport.onlyTheTextBelowWillBeSharedNames")}</p>
      <label>
        <input type="checkbox" checked={includeCosts} onChange={(event) => {
          setIncludeCosts(event.currentTarget.checked);
          setFeedback("");
        }} />
        {t("AnnualReport.includeCostsAndSpendingByCategory")}
      </label>
      <p className="annual-report-preview tnum">{report.text}</p>
      <div className="annual-report-actions flex-wrap">
        {typeof navigator.share === "function" && (
          <button type="button" className="expenses-control" onClick={() => void send("share")}>{t("AnnualReport.share")}</button>
        )}
        {navigator.clipboard && (
          <button type="button" className="expenses-control" onClick={() => void send("copy")}>{t("AnnualReport.copy")}</button>
        )}
        <button type="button" className="expenses-control" onClick={download}>{t("AnnualReport.downloadTXT")}</button>
      </div>
      {feedback && <p role="status" className="expenses-meta">{feedback}</p>}
    </details>
  );
}
