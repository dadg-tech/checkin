import { language, t } from "../i18n.ts";
import { csvHeaderError, csvImportRowSummary, englishCsvRowMessage } from "../csv-messages.ts";
import { englishValidationMessage, hasCyrillic } from "../validation-messages.ts";
import { reportClientError } from "../error-tracker.ts";
import { OFFLINE_STORAGE_UNAVAILABLE_MESSAGE, OfflineStorageUnavailableError } from "../offline-storage-error.ts";
import type { ApiErrorBody, CsvImportRowError, RecurringPaymentCandidate } from "@shared/types";

const REQUEST_TIMEOUT_MS = 15_000;
// Uploads can include a QR scan and OCR after the entire file has arrived.
export const UPLOAD_TIMEOUT_MS = 45_000;

export class ApiError extends Error {
  readonly status: number;
  readonly code: string;
  readonly field?: string;
  readonly tributeUrl?: string;
  readonly rowErrors?: CsvImportRowError[];
  readonly paymentCandidates?: RecurringPaymentCandidate[];

  constructor(
    status: number,
    code: string,
    message: string,
    field?: string,
    rowErrors?: CsvImportRowError[],
    tributeUrl?: string,
    paymentCandidates?: RecurringPaymentCandidate[],
  ) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.code = code;
    this.field = field;
    this.rowErrors = rowErrors;
    this.tributeUrl = tributeUrl;
    this.paymentCandidates = paymentCandidates;
  }
}

export class NetworkError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "NetworkError";
  }
}

/** A failed create may be safely retried with the same Idempotency-Key. */
export function isRetryableWriteError(error: unknown): boolean {
  if (error instanceof NetworkError) return true;
  if (error instanceof ApiError) {
    return error.status === 408 || error.status === 429 || (error.status >= 500 && error.status <= 599);
  }
  return false;
}

export function isConnectionError(error: unknown): boolean {
  if (error instanceof NetworkError) {
    return true;
  }
  if (error instanceof ApiError) {
    if (error.code === "miniapp_unavailable" || error.code === "bot_unavailable" || error.code === "access_unavailable") {
      return false;
    }
    if (error.status === 502 || error.status === 503 || error.status === 504) {
      return true;
    }
  }
  return false;
}

function fallbackHttpError(status: number): string {
  if (status === 400 || status === 422) return t("api.checkTheFieldsYouFilledInAndTry");
  if (status === 401) return t("api.yourSessionExpiredSignInAgainToReturn");
  if (status === 403) return t("api.youDonTHavePermissionForThisAction");
  if (status === 404) return t("api.thisRecordMayHaveBeenDeletedRefreshThe");
  if (status === 409) return t("api.theDataHasChangedRefreshThePageAnd");
  if (status === 413) return t("api.theFileIsTooLargeChooseASmaller");
  if (status === 429) return t("api.tooManyAttemptsWaitAFewSecondsAnd");
  if (status >= 500) return t("api.theServerIsTemporarilyUnavailableTryAgainIn");
  return t("api.couldNotCompleteTheActionCheckYourConnection");
}

function localizedApiDetail(error: ApiError): string | undefined {
  // Keep the server payload on ApiError for inspection.
  if (language === "ru") return error.message;
  if (error.rowErrors?.length) return csvImportRowSummary(error.rowErrors);
  if (error.code === "invalid_csv") {
    return englishCsvRowMessage(error.message) ?? csvHeaderError(error.message, undefined);
  }
  if (!hasCyrillic(error.message)) return error.message;
  switch (error.code) {
    case "init_data_expired":
      return t("api.yourTelegramSignInHasExpiredReopenThe");
    case "invalid_init_data":
      return t("api.couldNotVerifyYourTelegramSignInReopen");
    case "miniapp_unavailable":
      return t("api.telegramSignInIsTemporarilyUnavailableTryAgain");
    case "market_unavailable":
      return t("api.vehiclePricingDataIsTemporarilyUnavailableTryAgain");
    case "photo_too_large":
      return t("api.theMaximumPhotoSizeIs8MB");
    case "attachment_too_large":
      return t("api.theMaximumAttachmentSizeIs10MB");
    case "csv_too_large":
      return t("api.theFileExceeds5MBSplitTheSpreadsheet");
    case "family_limit":
      return t("api.allThreeFamilyPlacesAreTakenRevokeAn");
    case "invite_revoked":
      return t("api.thisInvitationWasRevoked");
    case "invite_redeemed":
      return t("api.thisInvitationHasAlreadyBeenAccepted");
    case "draft_closed":
      return t("api.thisReceiptDraftHasAlreadyBeenProcessedOr");
  }

  // The same validation code can describe different field constraints.
  if (error.status === 400 || error.status === 422 || error.field) {
    return englishValidationMessage(error.message);
  }
  return undefined;
}

export function getErrorMessage(error: unknown): string {
  if (error instanceof OfflineStorageUnavailableError) {
    return error.message === OFFLINE_STORAGE_UNAVAILABLE_MESSAGE
      ? t(OFFLINE_STORAGE_UNAVAILABLE_MESSAGE, "Could not save to this device because browser storage is unavailable. Reconnect to the internet and try again.")
      : error.message;
  }
  if (error instanceof NetworkError) {
    return error.message;
  }
  if (error instanceof ApiError) {
    if (error.status === 401) {
      if (error.code === "init_data_expired" || error.code === "invalid_init_data") {
        return localizedApiDetail(error) || t("api.yourTelegramSignInHasExpiredReopenThe2");
      }
      return fallbackHttpError(401);
    }
    if (error.code === "reauth_required") {
      return language === "ru" && error.message ? error.message : t("api.freshLoginRequired");
    }
    if (error.code === "access_unavailable") return t("api.couldNotVerifyYourTelegramSubscriptionTryAgain");
    if (error.code === "invites_unavailable") return t("api.invitationsAreTemporarilyUnavailableTryAgainLater");
    if (error.code === "invite_quota") return t("api.youVeReachedTheInvitationLimit");
    if (error.status === 413) {
      return localizedApiDetail(error) || t("api.theFileIsTooLargeChooseASmaller2");
    }
    if (error.code === "bot_unavailable") {
      return t("api.botRemindersArenTSetUpRightNow");
    }
    if (error.status >= 500 && error.code !== "miniapp_unavailable" && error.code !== "market_unavailable") {
      return fallbackHttpError(error.status);
    }
    return localizedApiDetail(error) || fallbackHttpError(error.status);
  }
  return t("api.somethingWentWrongTryAgainYourInputWill");
}

type UnauthorizedHandler = () => void;
let unauthorizedHandler: UnauthorizedHandler | null = null;

export function setUnauthorizedHandler(handler: UnauthorizedHandler | null): void {
  unauthorizedHandler = handler;
}

let adminSessionHandler: ((seconds: number) => void) | undefined;

export function onAdminSession(handler: (seconds: number) => void) {
  adminSessionHandler = handler;
  return () => { if (adminSessionHandler === handler) adminSessionHandler = undefined; };
}

interface RequestOptions {
  method?: string;
  body?: BodyInit;
  headers?: Record<string, string>;
  skipAuthRedirect?: boolean;
  timeoutMs?: number;
  signal?: AbortSignal;
}

export async function request<T>(path: string, options: RequestOptions = {}): Promise<T> {
  if (options.signal?.aborted) throw options.signal.reason;
  if (typeof navigator !== "undefined" && navigator.onLine === false) {
    throw new NetworkError(t("api.youReOfflineCheckYourConnectionAndTry"));
  }

  const controller = new AbortController();
  const cancel = () => controller.abort(options.signal?.reason);
  options.signal?.addEventListener("abort", cancel, { once: true });
  const timeoutMs = options.timeoutMs ?? (options.body instanceof FormData ? UPLOAD_TIMEOUT_MS : REQUEST_TIMEOUT_MS);
  const timeoutId = setTimeout(() => {
    controller.abort(new NetworkError(t("api.theServerTookTooLongToRespondTry")));
  }, timeoutMs);

  // Keep one deadline through the body, even if a stalled stream ignores abort.
  const interrupted = new Promise<never>((_, reject) => {
    controller.signal.addEventListener("abort", () => reject(controller.signal.reason), { once: true });
  });
  try {
    return await Promise.race([fetchJson<T>(path, options, controller.signal), interrupted]);
  } finally {
    clearTimeout(timeoutId);
    options.signal?.removeEventListener("abort", cancel);
  }
}

async function fetchJson<T>(path: string, options: RequestOptions, signal: AbortSignal): Promise<T> {
  let response: Response;
  try {
    response = await fetch(path, {
      method: options.method ?? "GET",
      credentials: "same-origin",
      cache: "no-store",
      headers: options.headers,
      body: options.body,
      signal,
    });
  } catch {
    throw new NetworkError(t("api.couldNotReachTheServerCheckYourConnection"));
  }

  if (response.status === 401 && !options.skipAuthRedirect && !signal.aborted) {
    unauthorizedHandler?.();
  }

  const admin = path.startsWith("/api/v1/admin/") && !signal.aborted;
  if (admin && response.ok) {
    const ttl = response.headers.get("X-Checkin-Admin-Seconds");
    if (ttl !== null && Number.isFinite(Number(ttl))) adminSessionHandler?.(Number(ttl));
  }

  if (!response.ok) {
    let parsed: (ApiErrorBody & { rowErrors?: CsvImportRowError[] }) | null = null;
    try {
      parsed = (await response.json()) as ApiErrorBody & { rowErrors?: CsvImportRowError[] };
    } catch {
      parsed = null;
    }

    if (response.status >= 500 && !path.startsWith("/api/v1/client-errors")) {
      reportClientError("api_5xx");
    }

    if (parsed?.error) {
      if (admin && response.status === 403 && parsed.error.code === "reauth_required") {
        adminSessionHandler?.(0);
      }
      if (response.status === 403 && !signal.aborted &&
          ["admin_required", "READ_ONLY", "access_read_only"].includes(parsed.error.code)) {
        unauthorizedHandler?.();
      }
      throw new ApiError(
        response.status,
        parsed.error.code,
        parsed.error.message,
        parsed.error.field,
        parsed.rowErrors,
        parsed.error.tributeUrl,
        parsed.paymentCandidates,
      );
    }

    throw new ApiError(
      response.status,
      `http_${response.status}`,
      fallbackHttpError(response.status),
    );
  }

  if (response.status === 204) {
    return undefined as T;
  }

  try {
    return (await response.json()) as T;
  } catch (error) {
    if (error instanceof TypeError || error instanceof SyntaxError) {
      throw new NetworkError(t("api.theResponseWasIncompleteTryAgain"));
    }
    throw error;
  }
}

export function jsonRequest<T>(
  path: string,
  method: "POST" | "PATCH" | "PUT",
  payload: unknown,
  extraHeaders?: Record<string, string>,
  signal?: AbortSignal,
  timeoutMs?: number,
): Promise<T> {
  return request<T>(path, {
    method,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      ...extraHeaders,
    },
    body: JSON.stringify(payload),
    signal,
    timeoutMs,
  });
}

export function postWithAttachment<T>(path: string, payload: unknown, key: string | undefined, file?: File | null): Promise<T> {
  const headers = key ? { "Idempotency-Key": key } : undefined;
  if (!file) return jsonRequest(path, "POST", payload, headers);
  const body = new FormData();
  body.append("payload", JSON.stringify(payload));
  body.append("file", file);
  return request(path, { method: "POST", body, headers });
}
