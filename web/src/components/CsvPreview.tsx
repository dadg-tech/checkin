import { language, t } from "../lib/i18n.ts";
import { useState, type ReactNode } from "react";
import type { CsvConfirmation, CsvPreviewResponse, CsvPreviewRow, CsvValues } from "@shared/types";
import { useCarScope } from "../lib/car-scope.ts";
import { csvColumnLabel, csvHeaderError, csvRowError } from "../lib/csv-messages.ts";
import { getCategoryMeta } from "../lib/categories.ts";
import { formatDateRu } from "../lib/date.ts";
import { formatLiters, formatOdometerKm, formatWrappableKopecks } from "../lib/money.ts";
import { Icon } from "../ui/Icon.tsx";

interface Props {
  preview: CsvPreviewResponse;
  decisions: CsvConfirmation["decisions"];
  onDecide: (decisions: CsvConfirmation["decisions"]) => void;
}

function Values({ values }: { values: CsvValues }) {
  const v = values;
  const measures = [
    v.litersMl && formatLiters(v.litersMl / 1000),
    v.odometerKm && formatOdometerKm(v.odometerKm),
    v.category === "fuel" && (v.isFullTank ? t("CsvPreview.fullTank") : t("CsvPreview.partialTank")),
    v.missedPrevious && t("CsvPreview.missedFillUp"),
  ].filter(Boolean);
  return (
    <div className="csv-values" data-category={v.category}>
      <div className="csv-between">
        <strong><Icon name={v.category} size={18} />{getCategoryMeta(v.category).label}</strong>
        <b>{formatWrappableKopecks(v.amountKopecks)}</b>
      </div>
      {measures.length > 0 && <small>{measures.join(" · ")}</small>}
      {v.comment && <p>{v.comment}</p>}
    </div>
  );
}

export function CsvOriginalError({ children }: { children: ReactNode }) {
  return <details>
    <summary>{t("CsvPreview.originalServerError")}</summary>
    {children}
  </details>;
}

function ReviewRow({ row, decisions, onDecide }: Pick<Props, "decisions" | "onDecide"> & { row: CsvPreviewRow }) {
  const { values, status, match, matchRow } = row;
  const error = row.error && csvRowError(row.error);
  const origin = matchRow ? t("CsvPreview.row") + matchRow : t("CsvPreview.inJournal");
  return (
    <li className="csv-row grid grid-cols-1 gap-1.5">
      <small className="csv-between">
        <span>{t("CsvPreview.row2")} {row.row}</span>
        {values && <time dateTime={values.date}>{formatDateRu(values.date, 0)}</time>}
      </small>
      {values && <Values values={values} />}
      {error && <p className="csv-error">{error.field && <><strong>{error.field}.</strong>{" "}</>}{error.message}</p>}
      {language === "en" && row.error && error &&
        (row.error.message !== error.message || row.error.field !== error.field) &&
        <CsvOriginalError><p>{row.error.field && `${row.error.field}. `}{row.error.message}</p></CsvOriginalError>}
      {status === "duplicate" && <strong className="csv-skip">{t("CsvPreview.skippingDuplicate")} {origin}</strong>}
      {status === "possible" && match && <>
        <div className="csv-match">
          <small>{t("CsvPreview.sameDateAndAmount")} {origin}</small>
          <Values values={match} />
        </div>
        <div className="csv-options" role="group" aria-label={`${t("CsvPreview.row2")} ${row.row}, ${t("CsvPreview.possibleDuplicate")}`}>
          {(["skip", "include"] as const).map((option) => (
            <button type="button" key={option} aria-pressed={decisions[row.row] === option}
              onClick={() => onDecide({ ...decisions, [row.row]: option })}>
              {option === "skip" ? t("CsvPreview.skip") : t("CsvPreview.add")}
            </button>
          ))}
        </div>
      </>}
    </li>
  );
}

export function CsvPreview({ preview, decisions, onDecide }: Props) {
  const { currency } = useCarScope();
  const [filter, setFilter] = useState<"all" | "invalid" | "possible" | "duplicate">("all");
  const [limit, setLimit] = useState(8);
  const known = preview.columns.filter((col) => col.label).length;
  const blocked = preview.headerErrors.length > 0;
  const possible = preview.rows.filter((row) => row.status === "possible");
  const rows = filter === "all" ? preview.rows : preview.rows.filter((row) => row.status === filter);
  const filters = [
    ["all", t("CsvPreview.fileStart"), preview.total],
    ["possible", t("CsvPreview.matches"), preview.possible],
    ["invalid", t("CsvPreview.errors"), preview.invalid],
    ["duplicate", t("CsvPreview.duplicates"), preview.duplicates],
  ] as const;

  return (
    <>
      {blocked && <div role="alert" className="csv-problems grid gap-2">
        {preview.headerErrors.map((message, i) => {
          const display = csvHeaderError(message, currency);
          return <div key={i}>
            <p>{display}</p>
            {language === "en" && display !== message && <CsvOriginalError><p>{message}</p></CsvOriginalError>}
          </div>;
        })}
        <p>{t("CsvPreview.matchTheSampleHeadersAndUploadAgain")}</p>
      </div>}
      <details className="csv-group csv-columns" open={blocked || preview.needsUnits || known < preview.columns.length}>
        <summary>{t("CsvPreview.recognizedColumns")} {known} {t("CsvPreview.of")} {preview.columns.length}</summary>
        {preview.columns.map(({ header, label }, i) => (
          <div className="csv-mapping grid gap-2 items-center" key={i}>
            <span>{header || `${t("CsvPreview.column")} ${i + 1}`}</span>
            <Icon name="forward" size={16} />
            <strong className={!label ? "csv-error" : ""}>{label ? csvColumnLabel(label) : t("CsvPreview.unrecognized")}</strong>
          </div>
        ))}
        {known < preview.columns.length && !blocked && <p>{t("CsvPreview.unrecognizedColumnsWillNotBeImported")}</p>}
      </details>

      {!blocked && <>
        {preview.invalid > 0 && <p className="csv-note">{t("CsvPreview.rowsWithErrorsWillBeSkippedCorrectThem")}</p>}
        {preview.duplicates > 0 && <p className="csv-note">{t("CsvPreview.exactDuplicatesWillBeSkippedExistingExpensesWill")}</p>}
        {preview.possible > 0 && <p className="csv-note">{t("CsvPreview.sameDateAndAmountChooseWhichExpensesTo")}</p>}
        <section className="csv-group csv-rows" aria-label={t("CsvPreview.fileRows")}>
          {filters.some(([id,,count]) => id !== "all" && count > 0) ?
            <div className="csv-filters" role="group" aria-label={t("CsvPreview.showRows")}>
              {filters.map(([id, name, count]) => count > 0 && (
                <button type="button" key={id} aria-pressed={filter === id} onClick={() => {
                  setFilter(id);
                  setLimit(8);
                }}>{name}{id !== "all" && " · " + count}</button>
              ))}
            </div> : <h3>{preview.total > 8 ? t("CsvPreview.first8Rows") : t("CsvPreview.fileRows")}</h3>}
          {possible.length > 1 && filter === "possible" && (
            <button className="sheet-nav-btn" type="button"
              onClick={() => onDecide(Object.fromEntries(possible.map((row) => [row.row, "skip" as const])))}>
              {t("CsvPreview.skipAllMatches")}
            </button>
          )}
          <ul>
            {rows.slice(0, limit).map((row) => (
              <ReviewRow key={row.row} row={row} decisions={decisions} onDecide={onDecide} />
            ))}
          </ul>
          {limit < rows.length && <button className="sheet-nav-btn" type="button" onClick={() => setLimit(limit + 30)}>
            {filter === "all" ? t("CsvPreview.reviewMoreRows") : t("CsvPreview.showMore")} · {rows.length - limit}
          </button>}
        </section>
      </>}
    </>
  );
}
