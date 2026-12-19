import messages from "./locales/validation.en.json" with { type: "json" };

export function hasCyrillic(message: string): boolean {
  return /\p{Script=Cyrillic}/u.test(message);
}

// These templates accept only server-generated numbers. Exact lookup keeps
// field values and other user text out of the translation rules.
const templates = [
  [/^(?:Максимальная длина —|Максимум) (\d+) символов\.$/u,
    (max: string) => `Use no more than ${max} characters.`],
  [/^Укажите целое число от (-?\d+) до (-?\d+)\.$/u,
    (min: string, max: string) => `Enter a whole number from ${min} to ${max}.`],
  [/^Укажите сумму в копейках от 0 до (\d+)\.$/u,
    (max: string) => `Enter an amount from 0 to ${max} kopecks.`],
  [/^Укажите от 1 до (\d+) расходов\.$/u,
    (max: string) => `Include 1 to ${max} expenses.`],
  [/^Пробег должен быть больше ([\d\u202f]+) км\.$/u,
    (km: string) => `The odometer reading must be greater than ${km.replaceAll("\u202f", ",")} km.`],
  [/^Пробег должен быть меньше ([\d\u202f]+) км\.$/u,
    (km: string) => `The odometer reading must be less than ${km.replaceAll("\u202f", ",")} km.`],
  [/^Строка (\d+) не прочиталась\. Проверьте кавычки и разделители в этой строке\.$/u,
    (row: string) => `Could not read row ${row}. Check its quotes and delimiters.`],
  [/^В строке (\d+) больше 128 колонок\. Проверьте лишние разделители в этой строке\.$/u,
    (row: string) => `Row ${row} has more than 128 columns. Check for extra delimiters.`],
] as const;

export function englishValidationMessage(message: string): string | undefined {
  if (Object.hasOwn(messages, message)) return messages[message as keyof typeof messages];
  for (const [pattern, format] of templates) {
    const match = pattern.exec(message);
    if (match) return format(match[1]!, match[2]!);
  }
}
