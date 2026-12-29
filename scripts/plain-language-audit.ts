#!/usr/bin/env node
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import process from "node:process";

const ROOT = process.cwd();

function walk(dir: string, exts: string[], out: string[] = []): string[] {
  if (!existsSync(dir)) return out;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (["node_modules", "dist", "assets", "testdata", "migrations"].includes(entry.name)) continue;
      walk(full, exts, out);
    } else if (
      exts.some((ext) => entry.name.endsWith(ext)) &&
      !entry.name.includes(".test.") &&
      !entry.name.endsWith("_test.go")
    ) {
      out.push(full);
    }
  }
  return out;
}

const TARGET_FILES = [
  ...walk(join(ROOT, "web/src"), [".ts", ".tsx"]),
  ...walk(join(ROOT, "server/internal/httpapi"), [".go"]),
  ...walk(join(ROOT, "server/internal/botchat"), [".go"]),
  join(ROOT, "server/internal/store/estimate_review.go"),
  join(ROOT, "server/internal/httpapi/checkin-expenses-example.csv"),
].filter((file) => existsSync(file));

// Patterns forbidden in user-facing Russian copy.
// Technical protocol strings in advanced/manual-only instructions or non-UI code are excluded below.
const RULES = [
  { id: "raw-dossier-path", re: /\/v\/\{token\}/, message: "Raw URL template /v/{token} in user text" },
  { id: "whitelist", re: /\bwhitelist\b/i, message: "English jargon Whitelist in user text" },
  { id: "utf8", re: /\bUTF-8\b/i, message: "Encoding jargon UTF-8 in user text" },
  { id: "raw-csv-flags", re: /\b(is_full_tank|missed_previous)\b/, message: "Raw DB/CSV column name in user text" },
  { id: "raw-status-error", re: /Ошибка \$\{/, message: "Raw HTTP status code error in user text" },
  { id: "tco-acronym", re: /\bTCO\b/, message: "Accounting acronym TCO in user text" },
  { id: "p25-p75", re: /P25[–-]P75/, message: "Statistical jargon P25-P75 in user text" },
  { id: "give-to-get", re: /give-to-get/i, message: "English jargon give-to-get in user text" },
  { id: "club-services-slug", re: /\bclub-services\b/, message: "Internal filename club-services in user text" },
  { id: "bank-notice-slug", re: /\bbank_notice\b/, message: "Internal permission flag bank_notice in user text" },
  { id: "json-object-error", re: /JSON-объект/, message: "Technical JSON-объект in user error" },
  { id: "webhook-jargon", re: /вебхук/i, message: "Technical jargon вебхук in user text" },
  { id: "bank-import-old", re: /Импорт из банка/, message: "Old label Импорт из банка (use Выписка из банка / Загрузить выписку)" },
  { id: "csv-import-old", re: /(Импорт CSV|Проверка CSV|Скачать пример CSV|Импортировать расходы \(CSV\)|Выгрузить все расходы \(CSV\))/, message: "Raw CSV jargon in primary UI label" },
  { id: "invite-anglicism", re: /инвайт/i, message: "Anglicism инвайт (use приглашение)" },
  { id: "feature-flag-jargon", re: /флагом конфигурации/i, message: "Engineering jargon about feature flags in user text" },
];

// Protocol and wire-format lines that are never user-facing copy.
const CODE_ONLY_EXCLUSIONS = [
  /<\?xml version="1\.0" encoding="UTF-8"/,
  /header = \["date", "category"/,
  /header := \[\]string\{"date", "category"/,
  /rows\.push\("date,category,amount_/,
  /\[\]byte\("date,category,amount_/,
  /case "(?:is_full_tank|missed_previous)"/,
  /filename\*=UTF-8''/i,
];

const CSV_EXPORT_HELP_FILES = new Set([
  "web/src/components/CsvImportSheet.tsx",
  "server/internal/httpapi/csv_parser.go",
]);

function extractUserStrings(file: string, line: string): string[] {
  if (file.endsWith(".csv")) return [line];
  const trimmed = line.trim();
  if (trimmed.startsWith("//") || trimmed.startsWith("*") || trimmed.startsWith("import ")) return [];
  const results: string[] = [];
  for (const match of line.matchAll(/(["`])((?:\\.|(?!\1)[^\\])*)\1/g)) {
    results.push(match[2]);
  }
  for (const match of line.matchAll(/>([^<>{]+)</g)) {
    const text = match[1].trim();
    if (text) results.push(text);
  }
  return results;
}

interface Finding {
  file: string;
  line: number;
  rule: string;
  message: string;
  text: string;
}

const findings: Finding[] = [];
for (const file of TARGET_FILES) {
  const rel = relative(ROOT, file);
  const lines = readFileSync(file, "utf8").split("\n");
  let csvHeaderBlock = false;
  lines.forEach((line, index) => {
    if (rel === "web/src/lib/journal-transfer.ts" && /header = \["date", "category"/.test(line)) csvHeaderBlock = true;
    if (csvHeaderBlock || CODE_ONLY_EXCLUSIONS.some((re) => re.test(line))) {
      if (csvHeaderBlock && /\]/.test(line)) csvHeaderBlock = false;
      return;
    }
    const chunks = extractUserStrings(file, line);
    if (!chunks.length) return;
    for (const chunk of chunks) {
      // Only evaluate strings that contain Cyrillic or explicit raw UI artifacts.
      if (!/[А-Яа-яЁё]/.test(chunk) && !/\/v\/\{token\}|UTF-8|is_full_tank|missed_previous|P25[–-]P75|\bTCO\b/.test(chunk)) {
        continue;
      }
      const copy = CSV_EXPORT_HELP_FILES.has(rel) ? chunk.replaceAll("«CSV UTF-8»", "") : chunk;
      for (const rule of RULES) {
        if (rule.re.test(copy)) {
          findings.push({ file: rel, line: index + 1, rule: rule.id, message: rule.message, text: chunk.slice(0, 140) });
        }
      }
    }
  });
}

if (findings.length === 0) {
  console.log("Plain-language audit passed: 0 violations.");
  process.exit(0);
}

console.log(`Plain-language audit found ${findings.length} violation(s):`);
for (const f of findings) {
  console.log(`  ${f.file}:${f.line} [${f.rule}] ${f.text}`);
}
process.exit(1);
