import { t } from "../lib/i18n.ts";
import { useState } from "react";
import type { CsvConfirmation, CsvPreviewResponse, CsvPreviewRow, CsvValues } from "@shared/types";
import { getCategoryMeta } from "../lib/categories.ts";
import { formatDateRu } from "../lib/date.ts";
import { formatOdometerKm, formatWrappableKopecks } from "../lib/money.ts";
import { CategoryIcon, Icon } from "./Icons.tsx";

interface Props {
  preview: CsvPreviewResponse;
  decisions: CsvConfirmation["decisions"];
  onDecide: (decisions: CsvConfirmation["decisions"]) => void;
}

function Values({ values }: { values: CsvValues }) {
  const v = values;
  const measures = [
    v.litersMl && (v.litersMl / 1000).toLocaleString(t("ru-RU", "en-GB")) + t(" л", " L"),
    v.odometerKm && formatOdometerKm(v.odometerKm),
    v.category === "fuel" && (v.isFullTank ? t("Полный бак", "Full tank") : t("Неполный бак", "Partial tank")),
    v.missedPrevious && t("Пропуск заправки", "Missed fill-up"),
  ].filter(Boolean);
  return (
    <div className="csv-values" data-category={v.category}>
      <div className="csv-between">
        <strong><CategoryIcon category={v.category} size={18} />{getCategoryMeta(v.category).label}</strong>
        <b>{formatWrappableKopecks(v.amountKopecks)}</b>
      </div>
      {measures.length > 0 && <small>{measures.join(" · ")}</small>}
      {v.comment && <p>{v.comment}</p>}
    </div>
  );
}

function ReviewRow({ row, decisions, onDecide }: Pick<Props, "decisions" | "onDecide"> & { row: CsvPreviewRow }) {
  const { values, status, match, matchRow, error } = row;
  const origin = matchRow ? t("строка ", "row ") + matchRow : t("в журнале", "in journal");
  return (
    <li className="csv-row">
      <small className="csv-between">
        <span>{t("Строка", "Row")} {row.row}</span>
        {values && <time dateTime={values.date}>{formatDateRu(values.date, 0)}</time>}
      </small>
      {values && <Values values={values} />}
      {error && <p className="csv-error"><strong>{error.field}.</strong> {error.message}</p>}
      {status === "duplicate" && <strong className="csv-skip">{t("Пропустим дубль ·", "Skipping duplicate ·")} {origin}</strong>}
      {status === "possible" && match && <>
        <div className="csv-match">
          <small>{t("Совпали дата и сумма ·", "Same date and amount ·")} {origin}</small>
          <Values values={match} />
        </div>
        <div className="csv-options" role="group" aria-label={`${t("Строка", "Row")} ${row.row}, ${t("возможный дубль", "possible duplicate")}`}>
          {(["skip", "include"] as const).map((option) => (
            <button type="button" key={option} aria-pressed={decisions[row.row] === option}
              onClick={() => onDecide({ ...decisions, [row.row]: option })}>
              {option === "skip" ? t("Пропустить", "Skip") : t("Добавить", "Add")}
            </button>
          ))}
        </div>
      </>}
    </li>
  );
}

export function CsvPreview({ preview, decisions, onDecide }: Props) {
  const [filter, setFilter] = useState<"all" | "invalid" | "possible" | "duplicate">("all");
  const [limit, setLimit] = useState(8);
  const known = preview.columns.filter((col) => col.label).length;
  const blocked = preview.headerErrors.length > 0;
  const possible = preview.rows.filter((row) => row.status === "possible");
  const rows = filter === "all" ? preview.rows : preview.rows.filter((row) => row.status === filter);
  const filters = [
    ["all", t("Начало файла", "File start"), preview.total],
    ["possible", t("Совпадения", "Matches"), preview.possible],
    ["invalid", t("Ошибки", "Errors"), preview.invalid],
    ["duplicate", t("Дубли", "Duplicates"), preview.duplicates],
  ] as const;

  return (
    <>
      {blocked && <div role="alert" className="csv-problems">
        {preview.headerErrors.map((message, i) => <p key={i}>{message}</p>)}
        <p>{t("Исправьте заголовки по образцу и загрузите файл снова.", "Match the sample headers and upload again.")}</p>
      </div>}
      <details className="csv-group csv-columns" open={blocked || preview.needsUnits || known < preview.columns.length}>
        <summary>{t("Распознано колонок ·", "Recognized columns ·")} {known} {t("из", "of")} {preview.columns.length}</summary>
        {preview.columns.map(({ header, label }, i) => (
          <div className="csv-mapping" key={i}>
            <span>{header || `${t("Колонка", "Column")} ${i + 1}`}</span>
            <Icon name="forward" size={16} />
            <strong className={!label ? "csv-error" : ""}>{label || t("Не распознана", "Unrecognized")}</strong>
          </div>
        ))}
        {known < preview.columns.length && !blocked && <p>{t("Данные из нераспознанных колонок не попадут в журнал.", "Unrecognized columns will not be imported.")}</p>}
      </details>

      {!blocked && <>
        {preview.invalid > 0 && <p className="csv-note">{t("Строки с ошибками пропустим. Их можно исправить в таблице и загрузить файл снова.", "Rows with errors will be skipped. Correct them in your spreadsheet and upload it again.")}</p>}
        {preview.duplicates > 0 && <p className="csv-note">{t("Точные дубли пропустим. Старые расходы не изменятся.", "Exact duplicates will be skipped. Existing expenses will stay unchanged.")}</p>}
        {preview.possible > 0 && <p className="csv-note">{t("Совпали дата и сумма. Выберите, какие расходы добавить.", "Same date and amount. Choose which expenses to add.")}</p>}
        <section className="csv-group csv-rows" aria-label={t("Строки файла", "File rows")}>
          {filters.some(([id,,count]) => id !== "all" && count > 0) ?
            <div className="csv-filters" role="group" aria-label={t("Показать строки", "Show rows")}>
              {filters.map(([id, name, count]) => count > 0 && (
                <button type="button" key={id} aria-pressed={filter === id} onClick={() => {
                  setFilter(id);
                  setLimit(8);
                }}>{name}{id !== "all" && " · " + count}</button>
              ))}
            </div> : <h3>{preview.total > 8 ? t("Первые 8 строк", "First 8 rows") : t("Строки файла", "File rows")}</h3>}
          {possible.length > 1 && filter === "possible" && (
            <button className="sheet-nav-btn" type="button"
              onClick={() => onDecide(Object.fromEntries(possible.map((row) => [row.row, "skip" as const])))}>
              {t("Пропустить все совпадения", "Skip all matches")}
            </button>
          )}
          <ul>
            {rows.slice(0, limit).map((row) => (
              <ReviewRow key={row.row} row={row} decisions={decisions} onDecide={onDecide} />
            ))}
          </ul>
          {limit < rows.length && <button className="sheet-nav-btn" type="button" onClick={() => setLimit(limit + 30)}>
            {filter === "all" ? t("Ещё строки для проверки", "Review more rows") : t("Показать ещё", "Show more")} · {rows.length - limit}
          </button>}
        </section>
      </>}
    </>
  );
}
