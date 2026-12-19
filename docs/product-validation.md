# Product validation

The baseline was [v0.3.0](https://github.com/dadg-tech/checkin/tree/v0.3.0). Independent agents exercised disposable instances using fictional records. These are automated observations and product hypotheses. No interviews, novice installation times, switching rates or longitudinal retention data were collected.

## Why switch from LubeLogger?

[LubeLogger](https://docs.lubelogger.com/) already supports cost tracking, maintenance, reminders and reports. A driver could trial Check-in for Telegram capture, offline entry, bank statement review, scoped assistant access or sharing service history. Compare one real workflow on test data before moving. Drivers who depend on equipment-specific logs or need every attachment should keep the source installation until they verify those records separately.

## Can a new user install in five minutes?

Three runs on an ARM64 Mac with Docker, Compose, jq, OpenSSL, Chromium and the release image already installed took 8.06, 8.37 and 8.13 seconds. Each run used a new volume and browser context. The timer covered the installer, personal-key login, naming a car, saving a wash and checking the entry after reload. Automation entered the choices and key. Downloads, setup, reading time and HTTPS configuration were excluded.

A five-minute claim still needs first-time users. Time Docker-ready and clean machines separately. Start at the public guide and finish when the first expense survives reload. Record where people need help without recording their keys.

## Can five years of records move?

A synthetic file covered January 2021 through December 2025 with two fill-ups and one service expense per month. The baseline accepted zero raw transactions from either [Fuelio](https://www.fuel.io/attachments/sample-file.csv) or [LubeLogger](https://github.com/hargata/lubelog/blob/b515838bf084d5c26a759b1d33ed476df6d93db8/Helper/StaticHelper.cs#L884-L905) layouts. Its normalized CSV imported 180 entries totaling RUB 655,170.00. Replaying confirmation wrote nothing more. A new preview detected all 180 duplicates. Checks included dates, categories, rounded volume, odometer readings, notes and fuel flags.

This measures expense fidelity. Files, reminders, linked maintenance jobs and multi-vehicle exports require separate comparisons. Keep the source and review any skipped fields.

## Can an English speaker follow the workflows?

The baseline used “Edit car” for initial setup and left ownership shortcuts in Russian. The new flow says “Set up car”. Mobile browser tests exercised language switching, setup, entry, currency conversion, regional settings and reload. A native speaker should still try importing a malformed file, finding a maintenance explanation and recovering after an offline entry without coaching. Some original reference content and server details can appear in Russian.

## What would keep a driver for three years?

Thirty-six monthly parking entries dated 2023–2025 survived an app container replacement with its original volume. This checks persistence only. Test whether drivers return for the next fill-up, service reminder, annual review and eventual sale. Use opt-in feedback and distinguish later manual entries from a single bulk import. Preserve the ability to export and recover data regardless of how often the driver signs in.

## What changed in v0.5.0?

Mobile and desktop browser tests recorded three linked services, checked the forecast and score explanation, then verified the scheduled mileage stayed unchanged. Separate tests covered the annual report preview, sharing with spending hidden, and a fuel history with partial and missed fills. A synthetic service history with 98 unrelated journal entries retained the older linked completion. These checks exercise the workflows. They cannot establish whether a forecast is accurate for a particular vehicle or whether drivers return next year.
