# Move expense history from Fuelio or LubeLogger

Keep your original export. Try a disposable garage first and compare the imported dates, totals and fuel measurements with the original before switching. This transfer creates expenses. It cannot recreate service schedules, task lists, attachments or sharing permissions.

## Guided import

Open **Garage settings → Move, back up or recover data → Move expense history**. Choose **Import a spreadsheet, Fuelio or LubeLogger**. Keep the original export until you have compared the journal with it.

1. Select the source and its units. A Fuelio or LubeLogger CSV is checked locally first. Correct errors and choose categories for unfamiliar Fuelio costs.
2. Check totals and warnings. Confirm the original currency matches the car. Select **Compare with log** to send the converted expenses, including notes, to your Check-in server. Ordinary spreadsheets go directly to the server for preview.
3. Compare dates, inspect possible duplicates and confirm only the rows you want. Cancelling the preview leaves the journal unchanged. Check the first and last months of a long import.

To move a journal between Check-in servers, use **Transfer a Check-in journal → Prepare journal → Download journal JSON**. On the destination vehicle with the same currency, use **Check a file for this car**. Open **Review possible matches** to compare entries with the same date and amount already in your journal. Select **Add** for each one you want to import, then select **Import verified expenses**. Each exact match skips one file row, so repeated expenses carry over to an empty journal. The journal transfer excludes links, external identifiers and attachments. Review omitted records before switching servers.

This flow moves expense history for one vehicle. For encrypted backups and server recovery, see [operator checks](health.md). Never upload server archives or identity files in a spreadsheet form.

## Prepare one vehicle at a time

- **Fuelio**. Use the original UTF-8 export with Vehicle, Log, CostCategories and Costs sections. The vehicle date format must match the selected date order. Fuelio’s [instructions](https://www.fuel.io/en-US/faq/import-from-other-apps/) link to a [sample](https://www.fuel.io/attachments/sample-file.csv) with miles and US gallons. Price is the fill total. VolumePrice is the unit price. Supply a missing total before importing.
- **LubeLogger**. Export separate fuel, service, repair and upgrade CSVs. Choose the record type for each file. [Fuel rows](https://github.com/hargata/lubelog/blob/b515838bf084d5c26a759b1d33ed476df6d93db8/Helper/StaticHelper.cs#L884-L905) include FuelConsumed and Cost. [Service, repair and upgrade rows](https://github.com/hargata/lubelog/blob/b515838bf084d5c26a759b1d33ed476df6d93db8/Helper/StaticHelper.cs#L560-L578) share a header and become service expenses with the description in the note.
- Select the separator, decimal mark, date order, distance unit, volume unit and **original currency**. Use a vehicle with that same ledger currency. No exchange rate is applied. For example, March 4 is 03/04 in month-first exports and 04/03 in day-first exports. Use four-digit years. Remove thousands separators.
- Map unfamiliar Fuelio cost category names explicitly to service, wash, parking, tires, insurance or other. Separate multi-tank, electric and recurring template records before importing. Retain their original exports.
- Check every warning, including any discarded metadata. Vehicle identity, GPS, station details, tags, unit prices, extra fields, fuel economy and reminders are outside the expense transfer. Source notes can still contain personal information. Review them before sharing a garage.
- Preview the normalized file with the standard Check-in expense import. Review duplicate matches, the date range and totals before confirming. A failed parse produces no file. Split oversized inputs at transaction boundaries, preserving the section headers, vehicle and category table in each Fuelio file.

### Integration notes

`migrateVehicleCsv(text, options)` in [vehicle-migration.ts](../web/src/lib/vehicle-migration.ts) takes decoded text and explicit source options. A Fuelio category map is keyed by source name. Use the result only when `csv` is non-null. Check `count` and `totalMinor` against the source. Send the CSV to the existing authenticated preview. Never auto-confirm or render untrusted notes as HTML. Do not open an intermediate CSV directly in a spreadsheet, since a source comment may begin with a formula.

The first row names the amount column with the lowercase ISO currency code. A missing full-tank flag stays unknown. Distances round once to kilometers and volumes to milliliters. Input and normalized output are each limited to 5 MiB and 10,000 transactions. A diagnostic record number counts nonblank CSV records including section titles and headers. A quoted multiline cell stays one record. Zero denotes a file-wide error.

| Diagnostic | Action |
| --- | --- |
| invalid-options, unit-mismatch, date-order-mismatch | Match the source's declared format, including US vs imperial gallons. |
| invalid-header, expected-fuelio-section, missing-header, missing-vehicle, column-count, invalid-csv | Check the chosen source, separator, section order and field counts. |
| explicit-source-currency | Separate files by currency. Confirm each currency before removing a redundant currency column. |
| unsupported-or-repeated-section, multiple-vehicles-or-tanks, electric-vehicle, recurring-template | Keep these records separate. Avoid treating templates or charge percentages as purchases. |
| invalid-category-table, missing-category, unmapped-category | Restore the category table or select an explicit mapping. |
| invalid-date, invalid-total-cost, invalid-odometer, invalid-volume, invalid-fuel-flags, comment-too-long | Correct the source row. Amounts must be positive and have at most two decimal places. |
| invalid-size-or-encoding, too-many-records, too-many-transactions, output-too-large, no-transactions | Check UTF-8 encoding and size. Keep each source file within 12,000 nonblank records including metadata. |
| vehicle-metadata-excluded, metadata-excluded, reminders-excluded, odometer-omitted | Review the excluded information before proceeding. A zero odometer is treated as unknown. |
