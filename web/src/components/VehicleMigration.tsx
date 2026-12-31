import { useEffect, useMemo, useRef, useState } from "react";
import { CATEGORIES } from "../lib/categories.ts";
import { t } from "../lib/i18n.ts";
import { formatWrappableKopecks } from "../lib/money.ts";
import { migrateVehicleCsvAsync, type MigrationDiagnostic, type MigrationOptions, type MigrationResult } from "../lib/vehicle-migration.ts";

type Source = MigrationOptions["source"];
export const sources: Record<Source, string> = {
  fuelio: "Fuelio",
  "lubelogger-fuel": t("VehicleMigration.lubeloggerFuel"),
  "lubelogger-service": t("VehicleMigration.lubeloggerService"),
  "lubelogger-repair": t("VehicleMigration.lubeloggerRepairs"),
  "lubelogger-upgrade": t("VehicleMigration.lubeloggerUpgrades"),
};

function explanation(code: string) {
  switch (code) {
    case "vehicle-metadata-excluded": return t("VehicleMigration.vehicleDetailsStayInTheOriginalFile");
    case "metadata-excluded": return t("VehicleMigration.extraColumnsSuchAsGPSAndTagsAre");
    case "reminders-excluded": return t("VehicleMigration.remindersAreOmitted");
    case "odometer-omitted": return t("VehicleMigration.blankOrZeroOdometerReadingsAreOmitted");
    case "invalid-date":
    case "date-order-mismatch": return t("VehicleMigration.checkDatesDayAndMonthOrderAndFour");
    case "invalid-total-cost": return t("VehicleMigration.enterAPositiveTotalWithAtMostTwo");
    case "invalid-odometer":
    case "invalid-volume":
    case "unit-mismatch": return t("VehicleMigration.checkMileageVolumeAndSourceUnits");
    case "invalid-fuel-flags": return t("VehicleMigration.use1Or0ForFillUpFlags");
    case "comment-too-long": return t("VehicleMigration.shortenTheCombinedDescriptionAndNoteTo500");
    case "explicit-source-currency": return t("VehicleMigration.splitByCurrencyRemoveTheCurrencyColumnOnly");
    case "multiple-vehicles-or-tanks":
    case "electric-vehicle":
    case "recurring-template": return t("VehicleMigration.useOneCarWithOneTankRemoveRecurring");
    case "missing-category":
    case "invalid-category-table": return t("VehicleMigration.restoreFuelioSCategoryTableAndIDs");
    case "unmapped-category": return t("VehicleMigration.mapEachExpenseCategory");
    case "too-many-records":
    case "too-many-transactions":
    case "invalid-size-or-encoding":
    case "output-too-large": return t("VehicleMigration.splitTheUTF8ExportIntoSmallerFiles");
    case "no-transactions": return t("VehicleMigration.theExportContainsNoExpenses");
    default: return t("VehicleMigration.checkTheSourceSeparatorHeadersAndColumnCount");
  }
}

function Diagnostics({ items }: { items: MigrationDiagnostic[] }) {
  const groups = new Map<string, number[]>();
  for (const item of items) {
    const numbers = groups.get(item.code) ?? [];
    numbers.push(item.record);
    groups.set(item.code, numbers);
  }
  return <>{[...groups].map(([code, numbers]) =>
    <details key={code}>
      <summary>{explanation(code)} ({numbers.length})</summary>
      <p>{t("VehicleMigration.recordNumbersIncludingHeaders")} · {numbers.join(", ")}</p>
    </details>)}</>;
}

export function VehicleMigration({ source, currency, preview, onEdit }: {
  source: Source; currency: string; preview: (file: File) => void; onEdit: () => void;
}) {
  const [options, setOptions] = useState<MigrationOptions>({
    source, currency, decimal: ".", delimiter: ",", distance: "km", volume: "l",
    dateOrder: source === "fuelio" ? "ymd" : "mdy",
  });
  const [data, setData] = useState<string>();
  const [error, setError] = useState("");
  const [reading, setReading] = useState(false);
  const [checked, setChecked] = useState(false);
  const [map, setMap] = useState<Record<string, string>>({});
  const [initial, setInitial] = useState<MigrationResult | null>(null);
  const [mapped, setMapped] = useState<MigrationResult | null>(null);
  const [migratingInitial, setMigratingInitial] = useState(false);
  const [migratingMapped, setMigratingMapped] = useState(false);
  const initialRev = useRef(0);
  const mappedRev = useRef(0);
  const hasMap = Object.keys(map).length > 0;

  useEffect(() => {
    const rev = ++initialRev.current;
    if (data === undefined) {
      setInitial(null);
      setMigratingInitial(false);
      return;
    }
    const controller = new AbortController();
    setInitial(null);
    setMigratingInitial(true);
    void migrateVehicleCsvAsync(data, options, controller.signal)
      .then((next) => {
        if (controller.signal.aborted || initialRev.current !== rev) return;
        setInitial(next);
        setMigratingInitial(false);
      })
      .catch(() => {
        if (controller.signal.aborted || initialRev.current !== rev) return;
        setMigratingInitial(false);
      });
    return () => controller.abort();
  }, [data, options]);

  useEffect(() => {
    const rev = ++mappedRev.current;
    if (data === undefined || !hasMap) {
      setMapped(null);
      setMigratingMapped(false);
      return;
    }
    const controller = new AbortController();
    setMapped(null);
    setMigratingMapped(true);
    void migrateVehicleCsvAsync(data, { ...options, categoryMap: map }, controller.signal)
      .then((next) => {
        if (controller.signal.aborted || mappedRev.current !== rev) return;
        setMapped(next);
        setMigratingMapped(false);
      })
      .catch(() => {
        if (controller.signal.aborted || mappedRev.current !== rev) return;
        setMigratingMapped(false);
      });
    return () => controller.abort();
  }, [data, options, map, hasMap]);

  const names = useMemo(
    () => [...new Set(initial?.diagnostics.flatMap(d => d.categoryName ? [d.categoryName] : []))],
    [initial],
  );
  const result = hasMap ? mapped : initial;
  const busy = reading || migratingInitial || migratingMapped;
  const csv = result?.csv;
  const fuel = source === "fuelio" || source === "lubelogger-fuel";

  async function read(file: File) {
    setData(undefined);
    setMap({});
    setChecked(false);
    setError("");
    if (!/\.csv$/i.test(file.name) || file.size > 5 * 1024 * 1024) {
      setError(t("VehicleMigration.chooseACSVFileUpTo5MB"));
      return;
    }
    setReading(true);
    try {
      setData(new TextDecoder("utf-8", { fatal: true }).decode(await file.arrayBuffer()));
    } catch {
      setError(t("VehicleMigration.couldNotReadThisFileExportAUTF"));
    } finally {
      setReading(false);
    }
  }
  function field<K extends "dateOrder" | "decimal" | "delimiter" | "distance" | "volume">(
    key: K, label: string, values: Array<[MigrationOptions[K], string]>,
  ) {
    return <label>{label}
      <select value={options[key]} onChange={event => {
        const choice = values.find(([value]) => value === event.target.value);
        if (!choice) return;
        setOptions({ ...options, [key]: choice[0] });
        setChecked(false);
      }}>
        {values.map(([value, text]) => <option key={value} value={value}>{text}</option>)}
      </select>
    </label>;
  }
  return <div className="csv-group migration-controls" onChangeCapture={onEdit}>
    <strong>{t("VehicleMigration.1CheckTheExportFormat")}</strong>
    <p>{source === "fuelio"
      ? t("VehicleMigration.useOneVehicleKeepVehicleLogCostCategoriesAnd")
      : fuel ? t("VehicleMigration.exportOneVehicleSFillUpsIncludingFuelConsumed")
      : t("VehicleMigration.exportOneRecordTypeWithDateDescriptionAnd")}</p>
    {field("dateOrder", t("VehicleMigration.dateOrder"), [["ymd", "2025-12-31"], ["mdy", "12/31/2025"], ["dmy", "31/12/2025"]])}
    {field("delimiter", t("VehicleMigration.columnSeparator"), [[",", t("VehicleMigration.comma")], [";", t("VehicleMigration.semicolon")], ["\t", t("VehicleMigration.tab")]])}
    {field("decimal", t("VehicleMigration.decimalMark"), [[".", "1.25"], [",", "1,25"]])}
    {field("distance", t("VehicleMigration.fileDistance"), [["km", "km"], ["mi", "mi"]])}
    {fuel && field("volume", t("VehicleMigration.fileVolume"), [["l", t("VehicleMigration.liters")], ["us-gal", t("VehicleMigration.usGallons")], ["imp-gal", t("VehicleMigration.imperialGallons")]])}
    <strong>{t("VehicleMigration.2CheckTheFileOnThisDevice")}</strong>
    <p>{t("VehicleMigration.upTo5MBAnd10000Records")}</p>
    <label>{t("VehicleMigration.sourceCSV")}
      <input type="file" accept=".csv,text/csv" disabled={reading} onChange={event => {
        const file = event.target.files?.[0];
        if (file) void read(file);
      }} />
    </label>
    {error && <p role="alert">{error}</p>}
    {busy && <span role="status">{t("VehicleMigration.readingFile")}</span>}
    {names.slice(0, 100).map(name => <label key={name}>{name}
      <select value={Object.hasOwn(map, name) ? map[name] : ""} onChange={event => {
        setMap({ ...map, [name]: event.target.value });
        setChecked(false);
      }}>
        <option value="">{t("VehicleMigration.chooseACategory")}</option>
        {CATEGORIES.filter(c => c.id !== "fuel").map(c => <option key={c.id} value={c.id}>{c.label}</option>)}
      </select>
    </label>)}
    {names.length > 100 && <p role="alert">{t("VehicleMigration.splitTheFileIntoGroupsOfUpTo")}</p>}
    {result && <>
      <Diagnostics items={result.diagnostics} />
      {!csv && <p role="alert">{t("VehicleMigration.fixTheErrorsBeforeSending")}</p>}
      {csv && <>
        <strong>{t("VehicleMigration.3CompareTotals")}</strong>
        <span role="status">{result.count} · {formatWrappableKopecks(result.totalMinor, { currency })}</span>
        <p>{t("VehicleMigration.onlyConvertedExpensesIncludingNotesGoToCheck")}</p>
        <label className="csv-choice flex gap-3 items-center min-h-tap"><input type="checkbox" checked={checked} onChange={e => setChecked(e.target.checked)} />
          <span>{t("VehicleMigration.iCheckedTheFormatWarningsAndSourceCurrency")} · {currency}</span>
        </label>
        <button type="button" className="sheet-primary-btn" disabled={!checked}
          onClick={() => preview(new File([csv], source + ".csv", { type: "text/csv" }))}>
          {t("VehicleMigration.compareWithLog")}
        </button>
      </>}
    </>}
  </div>;
}
