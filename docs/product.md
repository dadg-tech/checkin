# Working with your vehicle history

## Move expenses between Check-in and a spreadsheet

In garage settings, open **Данные машины**. **Скачать расходы таблицей** downloads CSV. Under **Для продвинутых**, choose **Скачать расходы в Excel** for an XLSX workbook or **Загрузить расходы из таблицы** to import either format.

1. Download the sample CSV from the import screen to see the column names. A simple sheet needs `date`, `category` and `amount_rub`. Use dates such as `2026-03-08`, categories such as `fuel`, and amounts in rubles such as `1250.50`.
2. Use one worksheet with headers in the first row. Paste formulas as values and keep identifiers as text. Use the standard 1900 date system or ISO date text. Legacy XLS files are unsupported.
3. Keep imports to 10,000 records and 5 MiB per file, including the CSV generated from a workbook. For larger exports use CSV. Split large imports into files with the same header.
4. Review invalid rows and potential duplicates before confirming. Check-in converts a workbook in your browser and sends the expense table for preview. Only confirmation adds records.

For bank statements, use the separate statement importer. Expense exports omit garage settings, attachments and access permissions. Use the operator backup command to protect an entire instance.

## What the numbers mean

- The garage tracks rubles, kilometers and liters. For a new expense, open the mileage and note section, expand **Foreign currency**, enter the amount and the number of rubles per unit, then choose **Apply**. Check-in rounds once to kopecks and appends the original amount and manual rate to your editable note. It does not fetch rates or maintain separate balances. Convert foreign purchases before importing them.
- Check-in calculates running costs per kilometer and day, and fuel consumption in liters per 100 kilometers. Missing readings can leave a result blank. Record odometer readings and mark partial tanks and missed refuels accurately.
- Maintenance estimates use recorded driving pace to project when a mileage threshold will be reached. With too little history the estimated date may be unavailable.

## Offline use and reminders

Open the app online before using it offline. A minimal garage and a queue for supported entries remain available when connectivity drops. Reconnect to sync, inspect failed entries and retry them. Full history, spreadsheet transfers and some attachments require a connection.

A [personal calendar subscription](../shared/api-contract.md#personal-calendar-feed) can deliver alerts through a calendar app. Creating the feed requires a fresh login with Telegram or your personal key. Keep the subscription URL private. Your calendar client controls synchronization and alerts. Check-in includes reminder alarms seven days and one day before the event. There is no separate browser push service.
