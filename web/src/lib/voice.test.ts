import assert from "node:assert/strict";
import test from "node:test";
import type { VoiceParseResponse, VoiceParsedExpenseDraft } from "@shared/types";
import {
  buildVoiceBatchRequest,
  clearVoiceConsentForUser,
  createBlankVoiceRow,
  createInitialVoiceSheetState,
  draftsToVoiceRows,
  formatVoiceDuration,
  hasUnsavedVoiceInput,
  hasVoiceConsent,
  pickSupportedAudioMimeType,
  rememberVoiceConsent,
  VOICE_CONSENT_PREFIX,
  voiceRecordsWord,
  voiceSheetReducer,
  type VoiceSheetState,
} from "./voice.ts";

test("audio mime type prefers webm opus on Chrome and Android", () => {
  const chrome = pickSupportedAudioMimeType((mime) =>
    ["audio/webm;codecs=opus", "audio/webm", "audio/ogg;codecs=opus", "audio/ogg"].includes(mime),
  );
  assert.deepEqual(chrome, { mimeType: "audio/webm;codecs=opus", extension: "webm" });

  const webmOnly = pickSupportedAudioMimeType((mime) => mime === "audio/webm");
  assert.deepEqual(webmOnly, { mimeType: "audio/webm", extension: "webm" });
});

test("audio mime type picks mp4 on iOS Safari and ogg as fallback", () => {
  const ios = pickSupportedAudioMimeType((mime) => mime === "audio/mp4");
  assert.deepEqual(ios, { mimeType: "audio/mp4", extension: "mp4" });

  const ogg = pickSupportedAudioMimeType((mime) => mime.startsWith("audio/ogg"));
  assert.deepEqual(ogg, { mimeType: "audio/ogg;codecs=opus", extension: "ogg" });
});

test("audio mime type returns null when recording is unsupported", () => {
  assert.equal(pickSupportedAudioMimeType(() => false), null);
  assert.equal(pickSupportedAudioMimeType(() => {
    throw new Error("unsupported");
  }), null);

  const descriptor = Object.getOwnPropertyDescriptor(globalThis, "MediaRecorder");
  Object.defineProperty(globalThis, "MediaRecorder", { value: undefined, configurable: true, writable: true });
  try {
    assert.equal(pickSupportedAudioMimeType(), null);
  } finally {
    if (descriptor) Object.defineProperty(globalThis, "MediaRecorder", descriptor);
    else delete (globalThis as { MediaRecorder?: unknown }).MediaRecorder;
  }
});

const parsedItems: VoiceParsedExpenseDraft[] = [
  {
    category: "fuel",
    amountKopecks: 340_000,
    litersMl: 52_000,
    odometerKm: 91_200,
    fullTank: true,
    date: "2026-12-16",
    comment: "Лукойл",
    warnings: [],
  },
  {
    category: "wash",
    amountKopecks: 90_000,
    date: "2026-12-16",
    comment: "Мойка",
  },
];

test("closing a voice batch protects typed text and reviewed rows independently", () => {
  const blank = createInitialVoiceSheetState();
  assert.equal(hasUnsavedVoiceInput(blank), false);
  const edited = voiceSheetReducer(blank, { type: "transcript_changed", transcript: "Мойка 900" });
  assert.equal(hasUnsavedVoiceInput(edited), true);
  const cleared = voiceSheetReducer(edited, { type: "transcript_changed", transcript: " " });
  assert.equal(hasUnsavedVoiceInput(cleared), false);
  assert.equal(hasUnsavedVoiceInput({ ...cleared, rows: draftsToVoiceRows(parsedItems) }), true);
});

test("drafts convert to editable rows and a validated voice batch request", () => {
  const rows = draftsToVoiceRows(parsedItems);
  assert.equal(rows.length, 2);
  assert.deepEqual(rows.map((row) => ({
    category: row.category,
    amountInput: row.amountInput,
    litersInput: row.litersInput,
    odometerInput: row.odometerInput,
    fullTank: row.fullTank,
    date: row.date,
    comment: row.comment,
  })), [
    {
      category: "fuel",
      amountInput: "3400",
      litersInput: "52",
      odometerInput: "91200",
      fullTank: true,
      date: "2026-12-16",
      comment: "Лукойл",
    },
    {
      category: "wash",
      amountInput: "900",
      litersInput: "",
      odometerInput: "",
      fullTank: false,
      date: "2026-12-16",
      comment: "Мойка",
    },
  ]);

  const result = buildVoiceBatchRequest(rows);
  assert.ok(result.ok);
  assert.equal(result.totalKopecks, 430_000);
  assert.deepEqual(result.body.items, [
    {
      category: "fuel",
      amountKopecks: 340_000,
      date: "2026-12-16",
      liters: 52,
      odometerKm: 91_200,
      comment: "Лукойл",
      source: "voice",
      isFullTank: true,
    },
    {
      category: "wash",
      amountKopecks: 90_000,
      date: "2026-12-16",
      liters: null,
      odometerKm: null,
      comment: "Мойка",
      source: "voice",
    },
  ]);
});

test("missing amount from speech becomes an editable row with a warning", () => {
  const rows = draftsToVoiceRows([{
    category: "other",
    amountKopecks: 0,
    date: "2026-12-16",
    comment: "Что-то",
    warnings: ["Сумма не распознана — укажите вручную"],
  }]);
  assert.equal(rows[0]?.amountInput, "");
  assert.deepEqual(rows[0]?.warnings, ["Сумма не распознана — укажите вручную"]);
  const result = buildVoiceBatchRequest(rows);
  assert.equal(result.ok, false);
  if (!result.ok) assert.match(result.error, /Сумма|сумму/);
});

test("batch validation rejects empty rows, bad amounts, dates, liters and odometer", () => {
  assert.equal(buildVoiceBatchRequest([]).ok, false);

  const valid = draftsToVoiceRows(parsedItems)[0]!;
  assert.equal(buildVoiceBatchRequest([{ ...valid, amountInput: "0" }]).ok, false);
  assert.equal(buildVoiceBatchRequest([{ ...valid, amountInput: "-5" }]).ok, false);
  assert.equal(buildVoiceBatchRequest([{ ...valid, amountInput: "" }]).ok, false);
  assert.equal(buildVoiceBatchRequest([{ ...valid, date: "2026-02-31" }]).ok, false);
  assert.equal(buildVoiceBatchRequest([{ ...valid, litersInput: "abc" }]).ok, false);
  assert.equal(buildVoiceBatchRequest([{ ...valid, odometerInput: "12.5" }]).ok, false);

  const decimal = buildVoiceBatchRequest([{ ...valid, amountInput: "3400,50", litersInput: "52,5" }]);
  assert.ok(decimal.ok);
  assert.equal(decimal.body.items[0]?.amountKopecks, 340_050);
  assert.equal(decimal.body.items[0]?.liters, 52.5);
});

test("non-fuel rows drop hidden liters and odometer values", () => {
  const wash = { ...createBlankVoiceRow([], "2026-12-16"), category: "wash" as const, amountInput: "900", litersInput: "10", odometerInput: "91200", comment: " Мойка " };
  const result = buildVoiceBatchRequest([wash]);
  assert.ok(result.ok);
  assert.deepEqual(result.body.items[0], {
    category: "wash",
    amountKopecks: 90_000,
    date: "2026-12-16",
    liters: null,
    odometerKm: null,
    comment: "Мойка",
    source: "voice",
  });
});

test("voice sheet reducer walks recording to saving and keeps the retry key", () => {
  const initial = createInitialVoiceSheetState();
  assert.equal(initial.phase, "idle");
  assert.equal(initial.useAi, false);
  assert.equal(initial.pendingSubmission, null);

  const recording = voiceSheetReducer(initial, { type: "start_recording" });
  assert.equal(recording.phase, "recording");

  const transcribing = voiceSheetReducer(recording, { type: "stop_recording" });
  assert.equal(transcribing.phase, "transcribing");

  const response: VoiceParseResponse = {
    transcript: "заправка 3400 52л пробег 91200 и мойка 900",
    parser: "local",
    items: parsedItems,
    warnings: ["Часть фразы не распознана и пропущена."],
  };
  const review = voiceSheetReducer(transcribing, {
    type: "parse_succeeded",
    response,
    idempotencyKey: "review-key-1",
  });
  assert.equal(review.phase, "review");
  assert.equal(review.parser, "local");
  assert.equal(review.transcript, response.transcript);
  assert.equal(review.rows.length, 2);
  assert.deepEqual(review.warnings, response.warnings);
  assert.equal(review.idempotencyKey, "review-key-1");

  const saving = voiceSheetReducer(review, { type: "save_started" });
  assert.equal(saving.phase, "saving");
  assert.equal(saving.idempotencyKey, "review-key-1");

  const failed = voiceSheetReducer(saving, { type: "save_failed", error: "Повторите отправку" });
  assert.equal(failed.phase, "review");
  assert.equal(failed.error, "Повторите отправку");
  assert.equal(failed.idempotencyKey, "review-key-1");
});

test("voice sheet reducer holds audio for external speech consent and clears it after", () => {
  const audio = { blob: new Blob(["audio"], { type: "audio/webm" }), filename: "voice.webm" };
  let state: VoiceSheetState = createInitialVoiceSheetState();
  state = voiceSheetReducer(state, { type: "start_recording" });
  state = voiceSheetReducer(state, { type: "stop_recording" });
  state = voiceSheetReducer(state, { type: "consent_required", audio });
  assert.equal(state.phase, "consent_required");
  assert.equal(state.pendingAudio, audio);

  const retrying = voiceSheetReducer(state, { type: "parse_started" });
  assert.equal(retrying.phase, "transcribing");
  assert.equal(retrying.pendingAudio, audio);

  const failed = voiceSheetReducer(retrying, { type: "parse_failed", error: "Сеть недоступна" });
  assert.equal(failed.phase, "consent_required");
  assert.equal(failed.pendingAudio, audio);
  assert.equal(failed.error, "Сеть недоступна");

  const declined = voiceSheetReducer(failed, { type: "consent_declined" });
  assert.equal(declined.phase, "idle");
  assert.equal(declined.pendingAudio, undefined);

  const response: VoiceParseResponse = { transcript: "мойка 900", parser: "local", items: [parsedItems[1]!], warnings: [] };
  const review = voiceSheetReducer(retrying, {
    type: "parse_succeeded",
    response,
    idempotencyKey: "review-key-2",
  });
  assert.equal(review.phase, "review");
  assert.equal(review.pendingAudio, undefined);
});

test("editing rows or parsing a new batch regenerates the idempotency key", () => {
  const response: VoiceParseResponse = { transcript: "заправка 3400 и мойка 900", parser: "local", items: parsedItems, warnings: [] };
  let state: VoiceSheetState = createInitialVoiceSheetState();
  state = voiceSheetReducer(state, {
    type: "parse_succeeded",
    response,
    idempotencyKey: "key-1",
  });
  assert.equal(state.idempotencyKey, "key-1");

  const rowId = state.rows[0]!.id;
  state = voiceSheetReducer(state, {
    type: "row_changed",
    id: rowId,
    patch: { amountInput: "3500" },
    idempotencyKey: "key-2",
  });
  assert.equal(state.idempotencyKey, "key-2");
  assert.equal(state.rows[0]?.amountInput, "3500");

  const added = createBlankVoiceRow(state.rows.map((row) => row.id), "2026-12-16");
  state = voiceSheetReducer(state, { type: "row_added", row: added, idempotencyKey: "key-3" });
  assert.equal(state.idempotencyKey, "key-3");
  assert.equal(state.rows.length, 3);

  state = voiceSheetReducer(state, { type: "row_removed", id: added.id, idempotencyKey: "key-4" });
  assert.equal(state.idempotencyKey, "key-4");
  assert.equal(state.rows.length, 2);

  state = voiceSheetReducer(state, { type: "save_started" });
  assert.equal(state.phase, "saving");
  const frozen = voiceSheetReducer(state, {
    type: "row_changed",
    id: rowId,
    patch: { amountInput: "9999" },
    idempotencyKey: "key-should-not-apply",
  });
  assert.equal(frozen.idempotencyKey, "key-4");
  assert.equal(frozen.rows[0]?.amountInput, "3500");

  state = voiceSheetReducer(state, { type: "save_failed", error: "Повторите" });
  state = voiceSheetReducer(state, {
    type: "parse_succeeded",
    response,
    idempotencyKey: "key-5",
  });
  assert.equal(state.idempotencyKey, "key-5");
});

test("ambiguous save failure locks the pending submission and preserves the idempotency key on retry", () => {
  const response: VoiceParseResponse = {
    transcript: "заправка 3400 и мойка 900",
    parser: "local",
    items: parsedItems,
    warnings: [],
  };
  const review = voiceSheetReducer(createInitialVoiceSheetState(), {
    type: "parse_succeeded",
    response,
    idempotencyKey: "lock-key-1",
  });
  const built = buildVoiceBatchRequest(review.rows);
  assert.ok(built.ok);
  const pendingSubmission = {
    body: built.body,
    idempotencyKey: "lock-key-1",
    totalKopecks: built.totalKopecks,
  };

  const saving = voiceSheetReducer(review, { type: "save_started" });
  const locked = voiceSheetReducer(saving, {
    type: "save_ambiguous_failed",
    error: "Нет подтверждения от сервера. Повторите отправку, дублей не будет.",
    pendingSubmission,
  });
  assert.equal(locked.phase, "review");
  assert.equal(locked.error, "Нет подтверждения от сервера. Повторите отправку, дублей не будет.");
  assert.deepEqual(locked.pendingSubmission, pendingSubmission);
  assert.equal(locked.idempotencyKey, "lock-key-1");

  const rowId = locked.rows[0]!.id;
  const blockedEdit = voiceSheetReducer(locked, {
    type: "row_changed",
    id: rowId,
    patch: { amountInput: "9999" },
    idempotencyKey: "rotated-key",
  });
  assert.equal(blockedEdit, locked);
  assert.equal(blockedEdit.rows[0]?.amountInput, "3400");
  assert.equal(blockedEdit.idempotencyKey, "lock-key-1");

  const added = createBlankVoiceRow(locked.rows.map((row) => row.id), "2026-12-16");
  assert.equal(
    voiceSheetReducer(locked, { type: "row_added", row: added, idempotencyKey: "rotated-key" }),
    locked,
  );
  assert.equal(
    voiceSheetReducer(locked, { type: "row_removed", id: rowId, idempotencyKey: "rotated-key" }),
    locked,
  );
  assert.equal(voiceSheetReducer(locked, { type: "parse_started" }), locked);
  assert.equal(
    voiceSheetReducer(locked, { type: "parse_succeeded", response, idempotencyKey: "rotated-key" }),
    locked,
  );
  assert.equal(voiceSheetReducer(locked, { type: "start_recording" }), locked);
  assert.equal(
    voiceSheetReducer(locked, { type: "transcript_changed", transcript: "другой текст" }),
    locked,
  );

  const retrying = voiceSheetReducer(locked, { type: "save_started" });
  assert.equal(retrying.phase, "saving");
  assert.deepEqual(retrying.pendingSubmission, pendingSubmission);
  assert.equal(retrying.idempotencyKey, "lock-key-1");

  const unlocked = voiceSheetReducer(locked, {
    type: "discard_pending_submission",
    idempotencyKey: "fresh-key-1",
  });
  assert.equal(unlocked.pendingSubmission, null);
  assert.equal(unlocked.idempotencyKey, "fresh-key-1");
  assert.equal(unlocked.error, "");

  const edited = voiceSheetReducer(unlocked, {
    type: "row_changed",
    id: rowId,
    patch: { amountInput: "3500" },
    idempotencyKey: "fresh-key-2",
  });
  assert.equal(edited.rows[0]?.amountInput, "3500");
  assert.equal(edited.idempotencyKey, "fresh-key-2");
});

test("external STT consent is scoped per user account and cleared on account cleanup", () => {
  const values = new Map<string, string>();
  const storage = {
    get length() {
      return values.size;
    },
    key: (index: number) => Array.from(values.keys())[index] ?? null,
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => {
      values.set(key, value);
    },
    removeItem: (key: string) => {
      values.delete(key);
    },
  };
  // Legacy unscoped provider key must not grant consent to any account.
  values.set(`${VOICE_CONSENT_PREFIX}consent-1`, "1");
  assert.equal(hasVoiceConsent(101, "consent-1", storage), false);

  assert.equal(rememberVoiceConsent(101, "consent-1", storage), true);
  assert.equal(hasVoiceConsent(101, "consent-1", storage), true);
  assert.equal(hasVoiceConsent(202, "consent-1", storage), false);
  assert.equal(hasVoiceConsent(101, "consent-2", storage), false);
  assert.equal(hasVoiceConsent(0, "consent-1", storage), false);
  assert.equal(rememberVoiceConsent(null, "consent-1", storage), false);

  assert.equal(rememberVoiceConsent(202, "consent-1", storage), true);
  clearVoiceConsentForUser(101, storage);
  assert.equal(hasVoiceConsent(101, "consent-1", storage), false);
  assert.equal(hasVoiceConsent(202, "consent-1", storage), true);

  const broken = {
    get length(): number {
      throw new Error("private mode");
    },
    key: () => {
      throw new Error("private mode");
    },
    getItem: () => {
      throw new Error("private mode");
    },
    setItem: () => {
      throw new Error("quota");
    },
    removeItem: () => {
      throw new Error("quota");
    },
  };
  assert.equal(hasVoiceConsent(101, "consent-1", broken), false);
  assert.equal(rememberVoiceConsent(101, "consent-1", broken), false);
  assert.equal(hasVoiceConsent(101, "consent-1", null), false);
  assert.doesNotThrow(() => clearVoiceConsentForUser(101, broken));
});

test("small voice formatting helpers stay stable", () => {
  assert.equal(voiceRecordsWord(1), "запись");
  assert.equal(voiceRecordsWord(2), "записи");
  assert.equal(voiceRecordsWord(5), "записей");
  assert.equal(voiceRecordsWord(11), "записей");
  assert.equal(voiceRecordsWord(21), "запись");
  assert.equal(formatVoiceDuration(0), "0:00");
  assert.equal(formatVoiceDuration(12_400), "0:12");
  assert.equal(formatVoiceDuration(45_000), "0:45");
});
