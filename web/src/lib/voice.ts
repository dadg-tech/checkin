import { language, t } from "./i18n.ts";
import type {
  CreateReceiptExpensesRequest,
  ExpenseCategory,
  VoiceParseResponse,
  VoiceParsedExpenseDraft,
} from "@shared/types";
import { isValidIsoDate, todayIso } from "./date.ts";
import { generateIdempotencyKey } from "./draft.ts";
import {
  kopecksToInputString,
  parseLiters,
  parseOdometerKm,
  parseRublesToKopecks,
} from "./money.ts";

export const MAX_VOICE_RECORDING_MS = 45_000;

export type VoiceParser = "local" | "ai";

export interface VoiceDraftRow {
  id: string;
  category: ExpenseCategory;
  amountInput: string;
  litersInput: string;
  odometerInput: string;
  fullTank: boolean;
  date: string;
  comment: string;
  warnings: string[];
}

export interface VoicePendingAudio {
  blob: Blob;
  filename: string;
}

export interface VoicePendingSubmission {
  body: CreateReceiptExpensesRequest;
  idempotencyKey: string;
  totalKopecks: number;
}

interface VoiceSharedState {
  transcript: string;
  parser: VoiceParser | null;
  useAi: boolean;
  rows: VoiceDraftRow[];
  warnings: string[];
  error: string;
  idempotencyKey: string;
  pendingSubmission: VoicePendingSubmission | null;
}

export type VoiceSheetState = VoiceSharedState & (
  | { phase: "idle"; pendingAudio?: undefined }
  | { phase: "recording"; pendingAudio?: undefined }
  | { phase: "transcribing"; pendingAudio?: VoicePendingAudio }
  | { phase: "consent_required"; pendingAudio: VoicePendingAudio }
  | { phase: "review"; pendingAudio?: undefined }
  | { phase: "saving"; pendingAudio?: undefined }
);

export type VoiceRowPatch = Partial<Omit<VoiceDraftRow, "id" | "warnings">>;

export type VoiceSheetAction =
  | { type: "start_recording" }
  | { type: "stop_recording" }
  | { type: "recording_failed"; error: string }
  | { type: "cancel_recording" }
  | { type: "parse_started" }
  | { type: "parse_succeeded"; response: VoiceParseResponse; idempotencyKey: string }
  | { type: "parse_failed"; error: string }
  | { type: "consent_required"; audio: VoicePendingAudio; error?: string }
  | { type: "consent_declined" }
  | { type: "transcript_changed"; transcript: string }
  | { type: "use_ai_changed"; useAi: boolean }
  | { type: "row_changed"; id: string; patch: VoiceRowPatch; idempotencyKey: string }
  | { type: "row_added"; row: VoiceDraftRow; idempotencyKey: string }
  | { type: "row_removed"; id: string; idempotencyKey: string }
  | { type: "save_started" }
  | { type: "save_failed"; error: string }
  | { type: "save_ambiguous_failed"; error: string; pendingSubmission: VoicePendingSubmission }
  | { type: "discard_pending_submission"; idempotencyKey: string }
  | { type: "error_set"; error: string }
  | { type: "error_cleared" };

export function createInitialVoiceSheetState(initial: { useAi?: boolean } = {}): VoiceSheetState {
  return {
    phase: "idle",
    transcript: "",
    parser: null,
    useAi: initial.useAi ?? false,
    rows: [],
    warnings: [],
    error: "",
    idempotencyKey: generateIdempotencyKey(),
    pendingSubmission: null,
  };
}

function previousReviewPhase(state: VoiceSheetState): "review" | "idle" {
  return state.parser !== null ? "review" : "idle";
}

export function hasUnsavedVoiceInput(state: VoiceSheetState) {
  return Boolean(state.transcript.trim() || state.rows.length || state.pendingAudio || state.pendingSubmission);
}

export function voiceSheetReducer(state: VoiceSheetState, action: VoiceSheetAction): VoiceSheetState {
  switch (action.type) {
    case "start_recording":
      if (
        state.phase === "saving" || state.phase === "transcribing" || state.phase === "recording" ||
        state.pendingSubmission !== null
      ) return state;
      return {
        ...state,
        phase: "recording",
        error: "",
        pendingAudio: undefined,
      };
    case "stop_recording":
      if (state.phase !== "recording") return state;
      return {
        ...state,
        phase: "transcribing",
        error: "",
        pendingAudio: undefined,
      };
    case "recording_failed":
      if (state.phase === "recording") {
        return { ...state, phase: previousReviewPhase(state), error: action.error, pendingAudio: undefined };
      }
      return { ...state, error: action.error };
    case "cancel_recording":
      if (state.phase !== "recording") return state;
      return { ...state, phase: previousReviewPhase(state), error: "", pendingAudio: undefined };
    case "parse_started":
      if (
        state.phase === "saving" || state.phase === "recording" || state.pendingSubmission !== null
      ) return state;
      return {
        ...state,
        phase: "transcribing",
        error: "",
        pendingAudio: state.phase === "consent_required" || state.pendingAudio ? state.pendingAudio : undefined,
      };
    case "parse_succeeded":
      if (state.pendingSubmission !== null) return state;
      return {
        ...state,
        phase: "review",
        transcript: action.response.transcript || state.transcript,
        parser: action.response.parser,
        rows: draftsToVoiceRows(action.response.items),
        warnings: [...(action.response.warnings ?? [])],
        error: "",
        idempotencyKey: action.idempotencyKey,
        pendingAudio: undefined,
      };
    case "parse_failed":
      if (state.pendingSubmission !== null) return state;
      if (state.pendingAudio) {
        return {
          ...state,
          phase: "consent_required",
          error: action.error,
          pendingAudio: state.pendingAudio,
        };
      }
      return {
        ...state,
        phase: previousReviewPhase(state),
        error: action.error,
        pendingAudio: undefined,
      };
    case "consent_required":
      if (state.phase === "saving") return state;
      return {
        ...state,
        phase: "consent_required",
        error: action.error ?? "",
        pendingAudio: action.audio,
      };
    case "consent_declined":
      return {
        ...state,
        phase: previousReviewPhase(state),
        error: "",
        pendingAudio: undefined,
      };
    case "transcript_changed":
      if (state.pendingSubmission !== null) return state;
      return { ...state, transcript: action.transcript, error: "" };
    case "use_ai_changed":
      if (state.pendingSubmission !== null) return state;
      return { ...state, useAi: action.useAi };
    case "row_changed":
      if (state.phase !== "review" || state.pendingSubmission !== null) return state;
      return {
        ...state,
        rows: state.rows.map((row) => row.id === action.id ? { ...row, ...action.patch } : row),
        error: "",
        idempotencyKey: action.idempotencyKey,
      };
    case "row_added":
      if (state.phase !== "review" || state.pendingSubmission !== null) return state;
      return {
        ...state,
        rows: [...state.rows, action.row],
        error: "",
        idempotencyKey: action.idempotencyKey,
      };
    case "row_removed":
      if (state.phase !== "review" || state.pendingSubmission !== null) return state;
      return {
        ...state,
        rows: state.rows.filter((row) => row.id !== action.id),
        error: "",
        idempotencyKey: action.idempotencyKey,
      };
    case "save_started":
      if (state.phase !== "review") return state;
      return { ...state, phase: "saving", error: "", pendingAudio: undefined };
    case "save_failed":
      if (state.phase !== "saving" && state.phase !== "review") return state;
      return { ...state, phase: "review", error: action.error, pendingAudio: undefined, pendingSubmission: null };
    case "save_ambiguous_failed":
      if (state.phase !== "saving" && state.phase !== "review") return state;
      return {
        ...state,
        phase: "review",
        error: action.error,
        pendingAudio: undefined,
        idempotencyKey: action.pendingSubmission.idempotencyKey,
        pendingSubmission: action.pendingSubmission,
      };
    case "discard_pending_submission":
      if (state.pendingSubmission === null) return state;
      return {
        ...state,
        error: "",
        idempotencyKey: action.idempotencyKey,
        pendingSubmission: null,
      };
    case "error_set":
      return { ...state, error: action.error };
    case "error_cleared":
      return { ...state, error: "" };
  }
}

const VOICE_AUDIO_CANDIDATES: ReadonlyArray<{ mimeType: string; extension: string }> = [
  { mimeType: "audio/webm;codecs=opus", extension: "webm" },
  { mimeType: "audio/webm", extension: "webm" },
  { mimeType: "audio/mp4", extension: "mp4" },
  { mimeType: "audio/ogg;codecs=opus", extension: "ogg" },
  { mimeType: "audio/ogg", extension: "ogg" },
];

export function pickSupportedAudioMimeType(
  isTypeSupported?: (mimeType: string) => boolean,
): { mimeType: string; extension: string } | null {
  let check = isTypeSupported;
  if (!check) {
    if (typeof MediaRecorder === "undefined" || typeof MediaRecorder.isTypeSupported !== "function") {
      return null;
    }
    check = (mimeType) => MediaRecorder.isTypeSupported(mimeType);
  }
  for (const candidate of VOICE_AUDIO_CANDIDATES) {
    try {
      if (check(candidate.mimeType)) return { ...candidate };
    } catch {
      // A browser can throw for a container it does not know; try the next one.
    }
  }
  return null;
}

function litersInputFromMilliLiters(litersMl: number | undefined): string {
  if (!litersMl || litersMl <= 0) return "";
  const liters = litersMl / 1000;
  return Number.isInteger(liters) ? String(liters) : String(liters).replace(".", ",");
}

export function draftsToVoiceRows(items: VoiceParsedExpenseDraft[]): VoiceDraftRow[] {
  return items.map((item, index) => ({
    id: `voice-draft-${index + 1}`,
    category: item.category,
    amountInput: item.amountKopecks > 0 ? kopecksToInputString(item.amountKopecks) : "",
    litersInput: litersInputFromMilliLiters(item.litersMl),
    odometerInput: item.odometerKm && item.odometerKm > 0 ? String(item.odometerKm) : "",
    fullTank: item.fullTank ?? false,
    date: isValidIsoDate(item.date) ? item.date : todayIso(),
    comment: item.comment ?? "",
    warnings: [...(item.warnings ?? [])],
  }));
}

export function createBlankVoiceRow(takenIds: readonly string[], date: string = todayIso()): VoiceDraftRow {
  const taken = new Set(takenIds);
  let index = 1;
  while (taken.has(`voice-row-${index}`)) index += 1;
  return {
    id: `voice-row-${index}`,
    category: "other",
    amountInput: "",
    litersInput: "",
    odometerInput: "",
    fullTank: false,
    date: isValidIsoDate(date) ? date : todayIso(),
    comment: "",
    warnings: [],
  };
}

const ODOMETER_CATEGORIES: ReadonlySet<ExpenseCategory> = new Set(["fuel", "service", "tires"]);

export function buildVoiceBatchRequest(rows: VoiceDraftRow[]):
  | { ok: true; body: CreateReceiptExpensesRequest; totalKopecks: number }
  | { ok: false; error: string } {
  if (rows.length === 0) {
    return { ok: false, error: t("voice.addAtLeastOneEntry") };
  }
  if (rows.length > 50) {
    return { ok: false, error: t("voice.saveUpTo50EntriesAtOnce") };
  }
  const items: CreateReceiptExpensesRequest["items"] = [];
  let totalKopecks = 0;
  for (const [index, row] of rows.entries()) {
    const prefix = t("voice.rowValue", { value: index + 1 });
    const amountKopecks = parseRublesToKopecks(row.amountInput);
    if (amountKopecks === null) {
      return { ok: false, error: t("voice.prefixEnterAnAmountGreaterThanZero", { prefix: prefix }) };
    }
    if (!isValidIsoDate(row.date)) {
      return { ok: false, error: t("voice.prefixCheckTheDate", { prefix: prefix }) };
    }
    let liters: number | null = null;
    if (row.category === "fuel" && row.litersInput.trim() !== "") {
      liters = parseLiters(row.litersInput);
      if (liters === null) {
        return { ok: false, error: t("voice.prefixCheckFuelVolume", { prefix: prefix }) };
      }
    }
    let odometerKm: number | null = null;
    if (ODOMETER_CATEGORIES.has(row.category) && row.odometerInput.trim() !== "") {
      odometerKm = parseOdometerKm(row.odometerInput);
      if (odometerKm === null) {
        return { ok: false, error: t("voice.prefixCheckTheOdometerReading", { prefix: prefix }) };
      }
    }
    const comment = row.comment.trim();
    if (comment.length > 500) {
      return { ok: false, error: t("voice.prefixCommentMustBe500CharactersOrLess", { prefix: prefix }) };
    }
    items.push({
      category: row.category,
      amountKopecks,
      date: row.date,
      liters,
      odometerKm,
      comment,
      source: "voice",
      ...(row.category === "fuel" ? { isFullTank: row.fullTank } : {}),
    });
    totalKopecks += amountKopecks;
  }
  return { ok: true, body: { items }, totalKopecks };
}

export function voiceRecordsWord(count: number): string {
  if (language === "en") return count === 1 ? t("voice.entry") : t("voice.entries");
  const mod100 = Math.abs(count) % 100;
  const mod10 = mod100 % 10;
  if (mod100 >= 11 && mod100 <= 14) return "записей";
  if (mod10 === 1) return "запись";
  if (mod10 >= 2 && mod10 <= 4) return "записи";
  return "записей";
}

export function formatVoiceDuration(ms: number): string {
  const totalSeconds = Math.max(0, Math.floor(ms / 1000));
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return `${minutes}:${String(seconds).padStart(2, "0")}`;
}

export const VOICE_CONSENT_PREFIX = "checkin.voice.consent.";

function voiceConsentUserPrefix(userId: number): string {
  return `${VOICE_CONSENT_PREFIX}${userId}:`;
}

function consentStorageKey(userId: number, consentKey: string): string {
  return `${voiceConsentUserPrefix(userId)}${consentKey}`;
}

function isValidConsentUser(userId: number | null | undefined): userId is number {
  return typeof userId === "number" && Number.isSafeInteger(userId) && userId > 0;
}

function defaultConsentStorage(): Storage | null {
  try {
    if (typeof localStorage === "undefined") return null;
    return localStorage;
  } catch {
    return null;
  }
}

export function hasVoiceConsent(
  userId: number | null | undefined,
  consentKey: string | null | undefined,
  storage: Pick<Storage, "getItem"> | null = defaultConsentStorage(),
): boolean {
  if (!isValidConsentUser(userId) || !consentKey) return false;
  try {
    return storage?.getItem(consentStorageKey(userId, consentKey)) === "1";
  } catch {
    return false;
  }
}

export function rememberVoiceConsent(
  userId: number | null | undefined,
  consentKey: string | null | undefined,
  storage: Pick<Storage, "setItem"> | null = defaultConsentStorage(),
): boolean {
  if (!isValidConsentUser(userId) || !consentKey) return false;
  try {
    if (!storage) return false;
    storage.setItem(consentStorageKey(userId, consentKey), "1");
    return true;
  } catch {
    return false;
  }
}

export function clearVoiceConsentForUser(
  userId: number,
  storage: Pick<Storage, "length" | "key" | "removeItem"> | null = defaultConsentStorage(),
): void {
  if (!isValidConsentUser(userId) || !storage) return;
  const prefix = voiceConsentUserPrefix(userId);
  try {
    const keys: string[] = [];
    for (let index = 0; index < storage.length; index++) {
      const key = storage.key(index);
      if (key?.startsWith(prefix)) keys.push(key);
    }
    for (const key of keys) storage.removeItem(key);
  } catch {
    // Ignore storage access errors in restricted environments.
  }
}
