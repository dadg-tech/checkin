# Apple Watch & iPhone Shortcuts, Home Assistant

Select a car in Check-in and open **Профиль → Команды и вебхуки** over HTTPS. The shortcut and YAML files are shared across all users; the token binds the integration to the selected car and defines which records it can create.

## Add «Записать в Чек-ин» to Apple Watch

1. On iPhone, select **Apple Watch** and tap **Создать токен Apple Watch**.
2. Copy **Настройку для Apple Watch** and download [«Записать в Чек-ин»](../web/public/checkin-watch.shortcut). Open it in Shortcuts and paste the setup string on import.
3. Open shortcut details and enable **Show on Apple Watch** (**Показывать на Apple Watch**). In watch-face settings, add a Shortcuts complication and assign «Записать в Чек-ин». [Apple guide](https://support.apple.com/guide/shortcuts/apd5888b0858/ios).
4. Launch the shortcut from the watch face. Allow network access to your server if prompted. Requires internet and system dictation (enable dictation in Watch settings if disabled).
5. Speak a single phrase, review the car and parsed fields, then choose **Исправить**, **Сохранить**, or **Отменить**. If any required data is missing, the shortcut prompts only for the missing fields.

Example Russian phrases: «Мойка шестьсот», «Залил 45 литров на 2800, пробег 91 200», «Пробег 84 720», or «Справа стучит на кочках». You can specify fill-up type directly (e.g., «до полного бака»). Uses standard Apple Russian dictation and server-side text parsing; Apple Intelligence is not required.

After saving, wait for **Записано**. If connectivity drops earlier, the outcome is unknown — run the shortcut again to check the pending submission and either view the result or retry with the same idempotency key. The same phrase can be logged again as a new entry once the previous submission is closed.

Expenses and fuel entries appear in transactions, mileage in odometer history, and text symptoms in the symptoms diary.

## Add the iOS Shortcut

1. Select **Команда iOS** and tap **Создать токен заправок**.
2. Copy **Настройка для команды iOS** (contains server URL and token separated by a space).
3. Tap **Добавить команду iOS**. If Safari downloads [the shortcut file](../web/public/checkin-fuel.shortcut), open it from Files.
4. Paste the copied setup string on import and allow the shortcut to connect to your server on first run.
5. After fueling, enter liters, amount in the car’s ledger currency, and odometer in km. Review the numbers and choose **До полного бака** or **Частичная заправка**. The shortcut displays the server response.

You can add the shortcut to the Home Screen or trigger it via a [personal automation in Shortcuts](https://support.apple.com/guide/shortcuts/add-automations-apdfbdbd7123/ios) (arriving at a gas station, disconnecting CarPlay, or Bluetooth connection). Entry and confirmation remain manual.

Requires internet. If the response is lost, re-enter the same numbers and fill-up type on the same day — the shortcut computes the same idempotency key. Two identical fill-ups with the same odometer on the same day are treated as one. If the date has rolled over, check the journal before retrying.

Never share a configured shortcut or token string. Issue a separate token for another phone and import the clean shared file.

## Send bank purchase notifications

1. Select **Банковские уведомления** and create a notice token.
2. Copy the iOS configuration (server URL and token separated by a space) and download [checkin-notice.shortcut](../web/public/checkin-notice.shortcut) or add [checkin-notice.cherri](checkin-notice.cherri) to Shortcuts after building it.
3. Pass the notification text from an SMS or push via Shortcut Input, or launch the shortcut manually and paste it. Only a parsed purchase becomes a pending draft in the electronic receipts inbox; codes, card numbers, balances, transfers and statements are ignored or rejected by parsing and never stored. Confirm or hide the draft in the profile like an email receipt.

## Show a quick summary

1. Select **Сводка по авто** and create a summary token.
2. Copy the iOS configuration and download [«Сводка по авто»](../web/public/checkin-widget.shortcut) or add [checkin-widget.cherri](checkin-widget.cherri) to Shortcuts after building it.
3. The shortcut fetches car name, latest odometer, current month spend, and the next due maintenance or recurring payment. It is read-only and omits VIN, plate, contacts, comments and private notes.

## Record fill-ups from Home Assistant

Install the [fuel package](home-assistant/README.md) to send confirmed purchases in the selected car’s ledger currency. Use a separate fuel token for this script.

## Send odometer from Home Assistant

Requires a **total odometer sensor in kilometers**. For ELM327, use an app or integration that reads vehicle data into Home Assistant. Verify the value against the instrument cluster; trip distance is not suitable.

1. Select **Home Assistant**, create an odometer token, and download [the sample YAML](../web/public/checkin-odometer.yaml).
2. Add the URL from **URL вебхука пробега** and the token with `Bearer ` prefix to `secrets.yaml`, replacing both placeholders:

   ```yaml
   checkin_odometer_url: "https://garage.example/api/v1/hooks/odometer"
   checkin_odometer_auth: "Bearer <odometer token>"
   ```

3. Replace `sensor.car_odometer` with your sensor entity ID. Add the [rest_command](https://www.home-assistant.io/integrations/rest_command/) and automation to your config (merge if those sections already exist; if using `automations.yaml`, add only the list item under `automation:`).
4. Validate configuration and restart Home Assistant. After a value change, the automation waits 5 minutes for stability and sends integer kilometers. Verify in odometer history. Requests are skipped if the sensor is unavailable or uses another unit.

## Rotate or revoke access

Tokens expire after 90 days; secrets are shown once at creation. To rotate, issue a new token, update the integration, and revoke the old one in **Активных токенах**. Revoke immediately on leak. Archiving a car suspends access; restoring the DB from a backup resets all tokens.

After a new release, re-download the file from Profile: re-import the iOS shortcut, or merge YAML changes in Home Assistant while keeping your sensor and secrets. Updating the site does not update already-installed copies.

## Rebuild shortcuts on macOS

Install [Cherri CLI 2.4.0](https://github.com/electrikmilk/cherri/releases/tag/v2.4.0) and run from the repository root. Server and web builds use the pre-signed files and do not require macOS.

```sh
sh integrations/build-shortcut.sh
```

Pass `checkin-fuel`, `checkin-watch`, `checkin-notice`, or `checkin-widget` to rebuild a single shortcut.

Keep the import setup empty in the [Apple Watch](checkin-watch.cherri) and [iPhone](checkin-fuel.cherri) sources. [Apple's signing tool](https://support.apple.com/en-gb/guide/shortcuts-mac/apd455c82f02/mac) submits the template for notarization. After rebuilding, test import and bump the version number in Profile.

On Apple Watch, test launching from the watch face while the iPhone is locked: dictate all four phrase types, edit an amount, and cancel another draft. To test retry recovery, drop connectivity after tapping **Сохранить**, restore connectivity, and run the shortcut again — verify only one entry was created.
