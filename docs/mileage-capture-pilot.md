# Quick expense and mileage capture pilot

## Quick expense

The composer offers camera, attachment and dictation controls alongside three category shortcuts. It ranks the shortcuts by frequency in the latest 50 expenses for the selected vehicle and excludes refunds. Repeat opens a review with the category, amount, comment and optional fuel volume from the latest eligible expense in the current ledger currency. It starts a new entry dated today and uses the composer's current trip selection. Receipt files, old dates, old mileage, refund links, fuel tank status and bank identifiers stay with the original record. The existing composer save path handles confirmation, retry and offline queueing.

## Dashboard photo

Choose **Dashboard photo** from mileage review or the vehicle mileage form. Photograph or crop to the total odometer. The browser loads the same bundled OCR engine and language assets as the registration-document reader. Compare the suggestion with the image, confirm it, and then save or edit the mileage in the existing form. Include the distance unit in the photo. If the display has no readable unit, enter the mileage manually. Several possible values, decimal values and readings below the current mileage require manual entry. The image stays in browser memory. Recognition needs the bundled assets to be available. Manual input and offline mileage queueing remain available if the assets or recognition fail.

## Vehicle-source audit

| Source | Repository evidence | Pilot use |
| --- | --- | --- |
| Home Assistant | `web/public/checkin-odometer.yaml` and the existing owner-issued odometer key and revoke flow in `server/internal/httpapi/automation.go` | Supported when the owner already has a sensor that reports total odometer in kilometres |
| OBD2, WiCAN, StarLine and Pandora | Existing diagnostic telemetry labels and authenticated ingest in `server/internal/domain/telemetry.go` and `server/internal/httpapi/telemetry.go` | The web checkout has no device discovery or pairing implementation. Per-vehicle sensor compatibility needs field validation |
| Apple Watch and Shortcuts | The native checkout at `7a7dbf1` accepts typed mileage in `Watch/TripWatch.swift`. The web integration already has Watch and fuel Shortcut keys | Manual capture remains available. The audit found no native CarPlay or Bluetooth odometer reader in these checkouts |

## Connect and verify

1. Record a current odometer reading manually for the chosen car.
2. In the profile's **Shortcuts and smart home** section, select **Home Assistant**, issue an odometer key and download the configuration. Bind `sensor.car_odometer` to the total-kilometres sensor for that car. Keep the key in `secrets.yaml`.
3. The supplied automation waits for a stable integer kilometre reading and sends its value and observation time. Check the latest Home Assistant sample in the car's mileage form. The maintenance forecast uses accepted samples through the existing mileage journal. An active online workspace checks for new samples about once a minute.
4. Continue using manual entry whenever needed. A newer higher manual reading takes precedence. A lower correction to an accepted journal entry uses the existing authorized `update_odometer_reading` record-edit workflow. A corrected journal entry is manual and the original sensor observation stays in telemetry history. Revoke the mileage key to stop future submissions. The latest accepted observation remains visible by its timestamp after disconnect.

The pilot requires an existing journal baseline and rejects a decrease, a sample older than a current manual entry across time zones, an out-of-order observation, a sample older than 24 hours or more than five minutes ahead, and a jump greater than 1,500 km per elapsed calendar day with a one-day floor. The credential ties the source to a selected car. The source label records the integration that submitted it. Each owner must verify which device and sensor supply the total odometer.

## Verification

The repository tests exercise the real hook, vehicle scope, idempotency, abnormal readings, source and time, forecast changes, manual entry and revocation. Composer browser coverage uses a synthetic dashboard image and the bundled OCR assets. Physical sensor accuracy, native hardware integration and Home Assistant deployment remain field checks.
