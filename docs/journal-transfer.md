# Transfer one vehicle’s Check-in expenses

Use this when moving your own expense history to a car on another Check-in server. Use HTTPS or localhost on both servers and sign in as the vehicle owner with write access. Sync offline entries on every device first. For a complete garage, including files, accounts, settings and service history, ask the operator to use encrypted server backup and restore.

1. On the source vehicle, open **Garage settings → Transfer a Check-in journal → Prepare journal**. Check the number of included expenses and exclusions before selecting **Download journal JSON**. Keep the original server and backup until you have verified the destination.
2. On the destination server, create or select the correct vehicle with the same accounting currency. Open **Transfer a Check-in journal** and select the JSON file. The app checks the file locally and sends the supported entries to the authenticated preview endpoint. Preview does not write expenses.
3. Review the period, counts and amount. Each existing exact match covers one source entry. Repeated purchases in the source stay separate, even if they have identical details. Expand **Review possible matches** to compare entries that share a date and amount with a destination record. Select **Add** for each distinct purchase you want to keep. Leave uncertain entries unchecked until you can verify them. Reconciled months require explicit permission to remove their reconciliation marks.
4. Select **Import verified expenses**. If the connection drops, check the journal and preview the file again. Compare monthly totals and sample odometer readings, receipts and foreign-currency amounts before removing your old installation. Delete temporary copies of the download when finished.

## What moves

The file contains the signed-in owner’s expenses with dates and date precision, categories, subcategories, amounts, fuel volumes and tank status, odometer readings, notes, receipt line items, recorded source, original currency and historical rates. Amounts use minor units. Measurements use milliliters and kilometers regardless of display preferences. The destination assigns new record IDs, creation times and authorship to the importing account.

Other authors and records without a known author are excluded. Refunds and their related purchases are excluded together, including partially refunded purchases. Downloading a journal never carries over attachment contents, links, banking identifiers, record IDs, account details or vehicle metadata. Receipt text and notes can still contain personal information. Service logs, maintenance schedules, standalone odometer readings, vehicle documents and all other non-expense records require a separate migration.

## File safety and limits

The v1 JSON envelope stores a SHA-256 checksum of the UTF-8 serialized payload. This detects accidental changes. It provides neither encryption nor proof of origin. Anyone with the file can read or change it and recompute the checksum. Use only files you control. Editing or reformatting the payload can invalidate it.

The app accepts up to 10,000 expenses, an 8 MiB JSON file and a 5 MiB generated CSV request. It rejects incompatible versions, unsupported fields, mismatched ledgers and any failed preview rows. For larger journals, use the operator migration route. The transfer never restores relationships by looking up IDs from another server.
