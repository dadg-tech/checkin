# Translate Check-in

The web app defaults to Russian. Switch languages on the sign-in screen or in Profile. The preference is stored on this device. Language controls interface text. Region and measurement preferences control how the app displays data.

## Edit existing copy

1. Search [English](../web/src/lib/locales/en.json) or [Russian](../web/src/lib/locales/ru.json) for the label. Search for its key in the web source to see the context.
2. Change the value in the appropriate file. Keep the same key in both dictionaries. Preserve units, punctuation and intentional spaces.
3. Check the screen in both languages. Include empty and error states, confirmation buttons and accessible names. Never translate a person's text, a registration number or a file format's required column name.

## Add a message

Use a stable feature and intent for a key, such as `language.allowStorage`. Add the same key to both dictionaries. Import `t` from the web app's [language module](../web/src/lib/i18n.ts) and use `t("language.allowStorage")` where the string is needed. TypeScript catches misspelled keys. Avoid concatenating words that other languages need in a different order.

For bulk migrations, write static `t("Гараж", "Garage")` pairs and run the extractor once. It rewrites only calls to the imported translator, preserves whitespace inside strings and generates module-prefixed keys. Review those names in the diff and keep them stable when updating copy. When both templates use matching expressions, the extractor turns them into named fields. For example, `t("example.distance", { distance: formatted })` can render `Distance: {{distance}}`. The same fields must appear in each language. Reorder them freely. Avoid embedding units in field names. Language-specific plural rules still require human review.

## Verify

From the repository root, install web dependencies with `npm ci --prefix web`. Work on a clean branch before running the extractor, which edits source and both dictionaries.

```sh
node web/scripts/i18n.mjs --audit
node web/scripts/i18n.mjs --audit components/CalendarFeedSection.tsx
node web/scripts/i18n.mjs --write
node web/scripts/i18n.mjs --check
npm run typecheck --prefix web
npm test --prefix web
(cd web && npm run build && npx playwright test language.spec --project chromium-320)
```

The audit reports Cyrillic strings and template fragments outside static translation calls. It includes reference data and parser vocabulary. Review these candidates in context. A passing dictionary check means all keys have values in both languages and no static inline pairs remain. It cannot establish that all screens, backend messages or generated documents are translated.

## Propose another language

Start with a copy of the English dictionary. Preserve the keys. Add the language to the type, dictionary registry, preference validation and switcher in the same change. Choose a default formatting locale in [regional settings](../web/src/lib/regional.ts). Cover the switch, reload, fallback behavior and plural forms in tests. Use fictional data for screenshots and include a reviewer fluent in the language.

## Translate validation feedback

For a fixed Russian error returned by the server, add its exact text and English equivalent to [validation.en.json](../web/src/lib/locales/validation.en.json). Preserve limits and accepted formats. For a variable row number or range, use a narrowly matched numeric template in [validation-messages.ts](../web/src/lib/validation-messages.ts). Include a regression in [api-validation.test.ts](../web/src/lib/api-validation.test.ts) or [csv-messages.test.ts](../web/src/lib/csv-messages.test.ts). Check that user-entered text is unchanged and that a person reviewing a spreadsheet can inspect the original diagnostic.
