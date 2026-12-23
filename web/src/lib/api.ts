import { language, t } from "./i18n.ts";
import { csvHeaderError, csvImportRowSummary, englishCsvRowMessage } from "./csv-messages.ts";
import { englishValidationMessage, hasCyrillic } from "./validation-messages.ts";
import { generateIdempotencyKey } from "./draft.ts";
import type {
  ParkingExpenseResponse,
  ParkingSession,
  ParkingStateResponse,
  RecordParkingExpenseRequest,
  StartParkingRequest,
  UpdateParkingRequest,
  CarRecallCheck,
  RecallCheckListResponse,
  SaveRecallCheckRequest,
  AssistantRequest,
  AssistantResponse,
  AssistantStatus,
  StudioCoverPreviewResponse,
  StudioCoverStatusResponse,
  StudioLight,
  BmwClubConsent,
  BmwClubMileageConsent,
  BmwClubReport,
  ClubServicesResponse,
  ServiceReviewInput,
  ClubPollResponse,
  ClubVoteRequest,
  EstimateDraft,
  OdometerVisionResult,
  RecognizeOrderFileRequest,
  AgreedEstimate,
  SaveEstimateRequest,
  CommitWorkOrderRequest,
  WorkOrderResult,
  WorkOrderRecord,
  InstalledPart,
  PartCandidate,
  PartCandidateInput,
  PartInput,
  RetrofitProject,
  RetrofitProjectInput,
  WorkshopInput,
  WorkshopSummary,
  WorkshopsResponse,
  AdminOpsResponse,
  ErrorIssueListResponse,
  AdminInvitesResponse,
  AdminSummary,
  AdminUsersResponse,
  ProductAnalyticsResponse,
  RetentionEventRequest,
  ApiErrorBody,
  BankHistory,
  BankItem,
  BankReconciliation,
  BankResult,
  BmwCoverManifest,
  CalendarFeedRequest,
  CalendarFeedResponse,
  CalendarFeedState,
  Attachment,
  AttachmentListResponse,
  UploadAttachmentRequest,
  AutomationTokenListResponse,
  InboundEmailAddressResponse,
  InboundEmailStatusResponse,
  CarHistoryResponse,
  CarIssue,
  CarOwnershipDetails,
  CarPassport,
  CarCheatSheet,
  CarResponse,
  CarsResponse,
  CreateAutomationTokenRequest,
  CreateAutomationTokenResponse,
  CreateCarRequest,
  CreateCarResponse,
  CompareAnalyticsResponse,
  CompleteMaintenanceRequest,
  CompleteMaintenanceResponse,
  CreateInspectionRequest,
  CreateIssueRequest,
  CreateMaintenanceItemRequest,
  CreateExpenseRequest,
  CreateExpenseTemplateRequest,
  ConfirmRecurringTemplateResponse,
  RecurringTemplateActionRequest,
  SkipRecurringTemplateRequest,
  CreateMcpTokenRequest,
  CreateMcpTokenResponse,
  CreateOdometerRequest,
  CreateOdometerResponse,
  CreateReceiptExpensesRequest,
  CreateServiceLogRequest,
  CreateServiceLogResponse,
  CreateSupplyRequest,
  CreateSymptomRequest,
  FinishTripRequest,
  CsvConfirmation,
  CsvImportMode,
  CsvImportReport,
  CsvPreviewResponse,
  CsvImportRowError,
  Expense,
  ExpenseCategory,
  ExpenseListResponse,
  ExpenseSummaryPeriod,
  ExpenseTemplate,
  ExpenseTemplateListResponse,
  FuelHistoryResponse,
  GarageCohortMode,
  GarageOverviewResponse,
  GarageRoleFilter,
  Inspection,
  InspectionTemplate,
  InspectionTemplateInput,
  InsurancePolicy,
  InsurancePolicyInput,
  InterfaceTourRequest,
  InviteStatus,
  FamilyAccess,
  IssuedFamilyInvite,
  IssuedInvite,
  IssueListResponse,
  IssueStatus,
  MaintenanceItem,
  MaintenanceOverviewResponse,
  MarketModel,
  MarketResponse,
  MarketSelection,
  McpTokenListResponse,
  MonthlyAnalyticsResponse,
  MonthlySummaryResponse,
  NotificationSettings,
  OdometerListResponse,
  OnboardingEventRequest,
  OnboardingRequest,
  PostponeMaintenanceRequest,
  QRReceiptDraft,
  ReceiptDraft,
  ReceiptAIRequest,
  ReceiptAIResult,
  EstimateAuditRequest,
  EstimateAuditResult,
  BankCategorizeRequest,
  BankCategorizeResult,
  SaleListingResult,
  RepairVsSellAIRequest,
  RepairVsSellResult,
  PartsCompareAIRequest,
  PartsCompareResult,
  SymptomDraftRequest,
  SymptomDraftResult,
  WorkshopBriefResult,
  Wave2AIConsent,
  RemindersStatusResponse,
  ResolveIssueRequest,
  ResolveIssueResponse,
  SaveCarPassportRequest,
  SearchResponse,
  SearchScope,
  ServiceBookResponse,
  DossierShareRequest,
  ServiceBookLink,
  ServiceBookLinks,
  StoLink,
  StoLinkState,
  CreateStoLinkRequest,
  HistoryTransferRequest,
  HistoryTransferPreview,
  ServiceLogListResponse,
  ServiceMapResponse,
  ZoneAssignment,
  SessionResponse,
  SetWhitelistRequest,
  StartTripRequest,
  PilotBoard,
  PilotConfirm,
  PilotDraft,
  PilotOption,
  PilotRequest,
  PilotRevision,
  SuppliesResponse,
  Supply,
  Symptom,
  TelegramMiniAppLoginRequest,
  TireChangeoverInput,
  TireSeason,
  TireSetDetails,
  TiresResponse,
  Trip,
  TripSplitInput,
  TripSplitReport,
  WarrantyInput,
  WarrantyListResponse,
  UpdateCarRequest,
  UpdateExpenseRequest,
  UpdateExpenseTemplateRequest,
  UpdateIssueRequest,
  UpdateMaintenanceItemRequest,
  VoiceParseResponse,
  VoiceParseTextRequest,
  VoiceStatusResponse,
} from "@shared/types";
import { reportClientError } from "./error-tracker.ts";
import { OFFLINE_STORAGE_UNAVAILABLE_MESSAGE, OfflineStorageUnavailableError } from "./offline-storage-error.ts";

const REQUEST_TIMEOUT_MS = 15_000;
// Uploads can include a QR scan and OCR after the entire file has arrived.
const UPLOAD_TIMEOUT_MS = 45_000;

export class ApiError extends Error {
  readonly status: number;
  readonly code: string;
  readonly field?: string;
  readonly tributeUrl?: string;
  readonly rowErrors?: CsvImportRowError[];

  constructor(
    status: number,
    code: string,
    message: string,
    field?: string,
    rowErrors?: CsvImportRowError[],
    tributeUrl?: string,
  ) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.code = code;
    this.field = field;
    this.rowErrors = rowErrors;
    this.tributeUrl = tributeUrl;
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

interface RequestOptions {
  method?: string;
  body?: BodyInit;
  headers?: Record<string, string>;
  skipAuthRedirect?: boolean;
  timeoutMs?: number;
  signal?: AbortSignal;
}

async function request<T>(path: string, options: RequestOptions = {}): Promise<T> {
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

function jsonRequest<T>(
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

function postWithAttachment<T>(path: string, payload: unknown, key: string | undefined, file?: File | null): Promise<T> {
  const headers = key ? { "Idempotency-Key": key } : undefined;
  if (!file) return jsonRequest(path, "POST", payload, headers);
  const body = new FormData();
  body.append("payload", JSON.stringify(payload));
  body.append("file", file);
  return request(path, { method: "POST", body, headers });
}

export const api = {
  getSession(signal: AbortSignal): Promise<SessionResponse> {
    return request<SessionResponse>("/api/v1/auth/session", { skipAuthRedirect: true, signal });
  },

  recordOnboardingEvent(body: OnboardingEventRequest): Promise<void> {
    return jsonRequest<void>("/api/v1/onboarding/events", "POST", body);
  },

  markInterfaceTourSeen(body: InterfaceTourRequest): Promise<void> {
    return jsonRequest<void>("/api/v1/onboarding/tour", "PUT", body);
  },

  updateNotifications(changes: Partial<NotificationSettings> & { cityCode?: string }): Promise<NotificationSettings> {
    return jsonRequest<NotificationSettings>("/api/v1/settings/notifications", "PATCH", changes);
  },

  getInviteStatus(signal: AbortSignal): Promise<InviteStatus> {
    return request<InviteStatus>("/api/v1/invites", { signal });
  },

  createInvite(key: string): Promise<IssuedInvite> {
    return request<IssuedInvite>("/api/v1/invites", { method: "POST", headers: { "Idempotency-Key": key } });
  },

  getFamily(signal: AbortSignal): Promise<FamilyAccess> {
    return request<FamilyAccess>("/api/v1/family", { signal });
  },

  revokeFamilyInvite(id: number): Promise<void> {
    return request<void>(`/api/v1/family/invites/${id}`, { method: "DELETE" });
  },

  redeemFamilyInvite(code: string): Promise<void> {
    return jsonRequest<void>("/api/v1/family/redeem", "POST", { code });
  },

  adminOps(signal: AbortSignal) {
    return request<AdminOpsResponse>("/api/v1/admin/ops", { signal });
  },

  adminErrors(signal: AbortSignal) {
    return request<ErrorIssueListResponse>("/api/v1/admin/errors?status=open&limit=200", { signal });
  },

  adminSummary(signal: AbortSignal) {
    return request<AdminSummary>("/api/v1/admin/summary", { signal });
  },

  productAnalytics(filters: { from: string; to: string; source: string; segment: string }, signal: AbortSignal) {
    const params = new URLSearchParams(filters);
    return request<ProductAnalyticsResponse>(`/api/v1/admin/analytics?${params}`, { signal });
  },

  adminUsers(q: string, offset: number, signal: AbortSignal) {
    const params = new URLSearchParams({ q, offset: String(offset) });
    return request<AdminUsersResponse>(`/api/v1/admin/users?${params}`, { signal });
  },

  setUserWhitelist(id: number, body: SetWhitelistRequest) {
    return jsonRequest<void>(`/api/v1/admin/users/${id}/whitelist`, "PUT", body);
  },

  refreshAccess(): Promise<SessionResponse> {
    return request<SessionResponse>("/api/v1/access/recheck", { method: "POST" });
  },

  clubServices(signal: AbortSignal) {
    return request<ClubServicesResponse>("/api/v1/club/services", { signal });
  },

  reviewService(id: string, review: ServiceReviewInput | null) {
    const path = `/api/v1/club/services/${encodeURIComponent(id)}/review`;
    return review ? jsonRequest<ClubServicesResponse>(path, "PUT", review)
      : request<ClubServicesResponse>(path, { method: "DELETE" });
  },

  clubPoll(signal: AbortSignal) {
    return request<ClubPollResponse>("/api/v1/club/poll", { signal });
  },

  voteForFeature(body: ClubVoteRequest) {
    return jsonRequest<ClubPollResponse>("/api/v1/club/poll", "POST", body);
  },

  adminInvites(offset: number, signal: AbortSignal) {
    return request<AdminInvitesResponse>(`/api/v1/admin/invites?offset=${offset}`, { signal });
  },

  revokeInvite(id: number) {
    return request<void>(`/api/v1/admin/invites/${id}`, { method: "DELETE" });
  },

  previewHistoryTransfer(input: HistoryTransferRequest, signal: AbortSignal) {
    return jsonRequest<HistoryTransferPreview>("/api/v1/history-transfers/preview", "POST", input, undefined, signal);
  },

  acceptHistoryTransfer(input: HistoryTransferRequest) {
    return jsonRequest<CreateCarResponse>("/api/v1/history-transfers/accept", "POST", input);
  },

  miniAppLogin(initData: string, transfer = false): Promise<SessionResponse> {
    const payload: TelegramMiniAppLoginRequest = { initData, transfer: transfer || undefined };
    return request<SessionResponse>("/api/v1/auth/telegram/miniapp", {
      method: "POST",
      headers: {
        "Content-Type": "application/json; charset=utf-8",
      },
      body: JSON.stringify(payload),
      skipAuthRedirect: true,
    });
  },

  startDadgLink(returnTo?: string, handoff?: boolean): Promise<{ url: string }> {
    return jsonRequest<{ url: string }>("/api/v1/auth/dadg/link", "POST", { returnTo, handoff });
  },

  localLogin(key: string): Promise<SessionResponse> {
    return request<SessionResponse>("/api/v1/auth/local-login", {
      method: "POST",
      headers: { "Content-Type": "application/json; charset=utf-8" },
      body: JSON.stringify({ key }),
      skipAuthRedirect: true,
    });
  },

  devLogin(): Promise<SessionResponse> {
    return request<SessionResponse>("/api/v1/auth/dev-login", {
      method: "POST",
      skipAuthRedirect: true,
    });
  },

  logout(allDevices = false): Promise<void> {
    return request<void>(allDevices ? "/api/v1/auth/logout-all" : "/api/v1/auth/logout", {
      method: "POST",
      skipAuthRedirect: true,
    });
  },

  getCars(signal: AbortSignal): Promise<CarsResponse> {
    return request<CarsResponse>("/api/v1/cars", { signal });
  },

  getGarageOverview(
    params: { month?: string; role?: GarageRoleFilter; cohort?: GarageCohortMode },
    signal?: AbortSignal,
  ): Promise<GarageOverviewResponse> {
    const query = new URLSearchParams();
    if (params.month) query.set("month", params.month);
    if (params.role) query.set("role", params.role);
    if (params.cohort) query.set("cohort", params.cohort);
    const qs = query.toString();
    return request<GarageOverviewResponse>(`/api/v1/garage/overview${qs ? `?${qs}` : ""}`, { signal });
  },

  getBmwCovers(signal?: AbortSignal): Promise<BmwCoverManifest> {
    return request<BmwCoverManifest>("/api/v1/bmw-covers", { signal });
  },

  createCar(body: CreateCarRequest): Promise<CreateCarResponse> {
    return jsonRequest<CreateCarResponse>("/api/v1/cars", "POST", body);
  },

  setCarArchived(carId: number, archive: boolean): Promise<void> {
    return request<void>(`/api/v1/cars/${carId}/${archive ? "archive" : "unarchive"}`, { method: "POST" });
  },

  getCalendarFeed(signal?: AbortSignal): Promise<CalendarFeedState> {
    return request<CalendarFeedState>("/api/v1/calendar/feed", { signal });
  },

  createCalendarFeed(body: CalendarFeedRequest = {}): Promise<CalendarFeedResponse> {
    return jsonRequest<CalendarFeedResponse>("/api/v1/calendar/feed", "POST", body);
  },

  updateCalendarFeed(body: CalendarFeedRequest): Promise<CalendarFeedState> {
    return jsonRequest<CalendarFeedState>("/api/v1/calendar/feed", "PATCH", body);
  },

  deleteCalendarFeed(): Promise<void> {
    return request<void>("/api/v1/calendar/feed", { method: "DELETE" });
  },

  getMcpTokens(signal?: AbortSignal): Promise<McpTokenListResponse> {
    return request<McpTokenListResponse>("/api/v1/settings/mcp-tokens", { signal });
  },

  createMcpToken(body: CreateMcpTokenRequest): Promise<CreateMcpTokenResponse> {
    return jsonRequest<CreateMcpTokenResponse>("/api/v1/settings/mcp-tokens", "POST", body);
  },

  deleteMcpToken(id: number): Promise<void> {
    return request<void>(`/api/v1/settings/mcp-tokens/${id}`, { method: "DELETE" });
  },
};

export function getCarCheatSheet(carId: number, signal?: AbortSignal): Promise<CarCheatSheet> {
  return request<CarCheatSheet>(`/api/v1/cars/${carId}/cheat-sheet`, { signal });
}

export function saveCarCheatSheet(carId: number, sheet: CarCheatSheet): Promise<CarCheatSheet> {
  return jsonRequest<CarCheatSheet>(`/api/v1/cars/${carId}/cheat-sheet`, "PUT", sheet);
}

export function createCarApi(carId: number) {
  const path = `/api/v1/cars/${carId}`;

  return {
    recordRetentionEvent(body: RetentionEventRequest): void {
      // Telemetry should not change login, form errors or navigation.
      void fetch(`${path}/analytics/events`, {
        method: "POST",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
        keepalive: true,
      }).catch(() => {});
    },

    getCar(signal: AbortSignal): Promise<CarResponse> {
      return request<CarResponse>(path, { signal });
    },

    voiceStatus(signal?: AbortSignal): Promise<VoiceStatusResponse> {
      return request<VoiceStatusResponse>(`${path}/voice/status`, { signal });
    },

    parseVoiceText(body: VoiceParseTextRequest): Promise<VoiceParseResponse> {
      return jsonRequest<VoiceParseResponse>(`${path}/voice/parse`, "POST", body);
    },

    parseVoiceAudio(
      audio: Blob,
      filename: string,
      opts?: { consentKey?: string },
    ): Promise<VoiceParseResponse> {
      // Audio uploads always parse locally first; AI parsing is an explicit text follow-up.
      const body = new FormData();
      body.append("audio", audio, filename);
      if (opts?.consentKey) body.append("consentKey", opts.consentKey);
      return request<VoiceParseResponse>(`${path}/voice/parse`, { method: "POST", body });
    },

    createFamilyInvite(key: string): Promise<IssuedFamilyInvite> {
      return request<IssuedFamilyInvite>(`${path}/family/invites`, { method: "POST", headers: { "Idempotency-Key": key } });
    },

    removeFamilyMember(userId: number): Promise<void> {
      return request<void>(`${path}/family/members/${userId}`, { method: "DELETE" });
    },

    getCarPassport(signal: AbortSignal): Promise<CarPassport> {
      return request<CarPassport>(`${path}/passport`, { signal });
    },

    saveCarPassport(body: SaveCarPassportRequest): Promise<CarPassport> {
      return jsonRequest<CarPassport>(`${path}/passport`, "PUT", body);
    },

    getRecallChecks(signal: AbortSignal): Promise<RecallCheckListResponse> {
      return request<RecallCheckListResponse>(`${path}/recall-checks`, { signal });
    },

    saveRecallCheck(id: string, body: SaveRecallCheckRequest): Promise<CarRecallCheck> {
      return jsonRequest<CarRecallCheck>(`${path}/recall-checks/${encodeURIComponent(id)}`, "PUT", body);
    },

    deleteRecallCheck(id: string): Promise<void> {
      return request<void>(`${path}/recall-checks/${encodeURIComponent(id)}`, { method: "DELETE" });
    },

    getCarCheatSheet(signal: AbortSignal): Promise<CarCheatSheet> {
      return getCarCheatSheet(carId, signal);
    },

    saveCarCheatSheet(sheet: CarCheatSheet): Promise<CarCheatSheet> {
      return saveCarCheatSheet(carId, sheet);
    },

    saveCarOwnership(body: CarOwnershipDetails): Promise<CarOwnershipDetails> {
      return jsonRequest<CarOwnershipDetails>(`${path}/passport/ownership`, "PUT", body);
    },

    createInsurancePolicy(body: InsurancePolicyInput): Promise<InsurancePolicy> {
      return jsonRequest<InsurancePolicy>(`${path}/insurance-policies`, "POST", body);
    },

    updateInsurancePolicy(id: number, body: InsurancePolicyInput): Promise<InsurancePolicy> {
      return jsonRequest<InsurancePolicy>(`${path}/insurance-policies/${id}`, "PUT", body);
    },

    getWorkshops(signal: AbortSignal): Promise<WorkshopsResponse> {
      return request(`${path}/workshops`, { signal });
    },

    createWorkshop(body: WorkshopInput): Promise<WorkshopSummary> {
      return jsonRequest(`${path}/workshops`, "POST", body);
    },

    updateWorkshop(id: number, body: Partial<WorkshopInput>): Promise<WorkshopSummary> {
      return jsonRequest(`${path}/workshops/${id}`, "PATCH", body);
    },

    deleteWorkshop(id: number): Promise<void> {
      return request(`${path}/workshops/${id}`, { method: "DELETE" });
    },

    getRetrofitProjects(signal: AbortSignal): Promise<{ items: RetrofitProject[] }> {
      return request(`${path}/retrofit-projects`, { signal });
    },

    createRetrofitProject(body: RetrofitProjectInput, key: string): Promise<RetrofitProject> {
      return jsonRequest(`${path}/retrofit-projects`, "POST", body, { "Idempotency-Key": key });
    },

    updateRetrofitProject(id: number, body: RetrofitProjectInput & { version: number }): Promise<RetrofitProject> {
      return jsonRequest(`${path}/retrofit-projects/${id}`, "PUT", body);
    },

    deleteRetrofitProject(id: number): Promise<void> {
      return request(`${path}/retrofit-projects/${id}`, { method: "DELETE" });
    },

    getParts(signal: AbortSignal): Promise<{ items: InstalledPart[] }> {
      return request(`${path}/parts`, { signal });
    },

    savePart(id: string, body: PartInput): Promise<void> {
      return jsonRequest(`${path}/parts/${encodeURIComponent(id)}`, "PUT", body);
    },

    deletePart(id: string): Promise<void> {
      return request(`${path}/parts/${encodeURIComponent(id)}`, { method: "DELETE" });
    },

    getPartsPlan(signal: AbortSignal): Promise<{ items: PartCandidate[] }> {
      return request(`${path}/parts-plan`, { signal });
    },

    savePartCandidate(id: string, body: PartCandidateInput): Promise<void> {
      return jsonRequest(`${path}/parts-plan/${encodeURIComponent(id)}`, "PUT", body);
    },

    deletePartCandidate(id: string): Promise<void> {
      return request(`${path}/parts-plan/${encodeURIComponent(id)}`, { method: "DELETE" });
    },

    getAssistant(signal: AbortSignal): Promise<AssistantStatus> {
      return request(`${path}/assistant`, { signal });
    },

    askAssistant(body: AssistantRequest, signal: AbortSignal): Promise<AssistantResponse> {
      return request(`${path}/assistant`, {
        method: "POST", body: JSON.stringify(body), headers: { "Content-Type": "application/json" },
        signal, timeoutMs: 30_000,
      });
    },

    getEstimates(signal: AbortSignal): Promise<{ items: AgreedEstimate[] }> {
      return request(`${path}/estimates`, { signal });
    },

    saveEstimate(body: SaveEstimateRequest, key: string): Promise<AgreedEstimate> {
      return jsonRequest(`${path}/estimates`, "POST", body, { "Idempotency-Key": key });
    },

    commitWorkOrder(body: CommitWorkOrderRequest, key: string): Promise<WorkOrderResult> {
      return jsonRequest(`${path}/work-orders`, "POST", body, { "Idempotency-Key": key });
    },

    getWorkOrder(expenseId: number, signal: AbortSignal): Promise<WorkOrderRecord> {
      return request(`${path}/work-orders/${expenseId}`, { signal });
    },

    recognizeOrderFile(target: Extract<RecognizeOrderFileRequest, { expenseId: number }>, signal: AbortSignal): Promise<EstimateDraft> {
      return request(`${path}/estimates/recognize`, {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(target),
        timeoutMs: UPLOAD_TIMEOUT_MS, signal,
      });
    },

    parseEstimateWithAI(text: string, signal: AbortSignal): Promise<EstimateDraft> {
      const body: RecognizeOrderFileRequest = { text, useAi: true };
      return request(`${path}/estimates/recognize`, {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
        timeoutMs: UPLOAD_TIMEOUT_MS, signal,
      });
    },

    recognizeEstimate(file: File, signal: AbortSignal): Promise<EstimateDraft> {
      const body = new FormData();
      body.append("file", file);
      return request(`${path}/estimates/recognize`, { method: "POST", body, signal });
    },

    recognizeEstimateVision(file: File, signal: AbortSignal): Promise<EstimateDraft> {
      const body = new FormData();
      body.append("file", file);
      body.append("consent", "1");
      return request(`${path}/estimates/recognize-vision`, { method: "POST", body, timeoutMs: UPLOAD_TIMEOUT_MS, signal });
    },

    recognizeOdometerVision(file: File, signal: AbortSignal): Promise<OdometerVisionResult> {
      const body = new FormData();
      body.append("file", file);
      body.append("consent", "1");
      return request(`${path}/odometer/recognize-vision`, { method: "POST", body, timeoutMs: UPLOAD_TIMEOUT_MS, signal });
    },

    getClub(signal: AbortSignal): Promise<BmwClubReport> {
      return request(`${path}/bmw-club`, { signal });
    },

    joinClub(body: BmwClubConsent): Promise<void> {
      return jsonRequest(`${path}/bmw-club`, "PUT", body);
    },

    setClubIssueMileage(body: BmwClubMileageConsent | null): Promise<void> {
      const endpoint = `${path}/bmw-club/issue-mileage`;
      return body ? jsonRequest(endpoint, "PUT", body) : request(endpoint, { method: "DELETE" });
    },

    leaveClub(): Promise<void> {
      return request(`${path}/bmw-club`, { method: "DELETE" });
    },

    getMarket(signal: AbortSignal): Promise<MarketResponse> {
      return request(`${path}/market`, { signal });
    },

    getMarketModels(signal: AbortSignal): Promise<{ items: MarketModel[] }> {
      return request(`${path}/market/models`, { signal });
    },

    async setMarket(selection: MarketSelection | null): Promise<MarketResponse> {
      if (selection) return jsonRequest(`${path}/market`, "PUT", selection);
      await request<void>(`${path}/market`, { method: "DELETE" });
      return { watch: null };
    },

    finishOnboarding(body: OnboardingRequest): Promise<void> {
      return jsonRequest<void>(`${path}/onboarding`, "PUT", body);
    },

    updateCar(body: UpdateCarRequest): Promise<CarResponse> {
      return jsonRequest<CarResponse>(path, "PATCH", body);
    },

    uploadCarPhoto(file: File): Promise<CarResponse> {
      const formData = new FormData();
      formData.append("file", file);
      return request<CarResponse>(`${path}/photo`, {
        method: "POST",
        body: formData,
      });
    },

    deleteCarPhoto(): Promise<CarResponse> {
      return request<CarResponse>(`${path}/photo`, { method: "DELETE" });
    },

    getStudioCoverStatus(signal?: AbortSignal): Promise<StudioCoverStatusResponse> {
      return request<StudioCoverStatusResponse>(`${path}/photo/studio/status`, { signal });
    },

    generateStudioCoverPreview(file?: File): Promise<StudioCoverPreviewResponse> {
      if (file) {
        const formData = new FormData();
        formData.append("file", file);
        return request<StudioCoverPreviewResponse>(`${path}/photo/studio/preview`, {
          method: "POST",
          body: formData,
          timeoutMs: UPLOAD_TIMEOUT_MS,
        });
      }
      return request<StudioCoverPreviewResponse>(`${path}/photo/studio/preview`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: "{}",
        timeoutMs: UPLOAD_TIMEOUT_MS,
      });
    },

    applyStudioCover(previewId: string, studioLights?: StudioLight[]): Promise<CarResponse> {
      return jsonRequest<CarResponse>(`${path}/photo/studio/apply`, "POST", {
        previewId,
        ...(studioLights !== undefined ? { studioLights } : {}),
      });
    },

    carPhotoDownloadUrl: `${path}/photo?download=1`,

    getOdometer(signal: AbortSignal): Promise<OdometerListResponse> {
      return request<OdometerListResponse>(`${path}/odometer`, { signal });
    },

    createOdometer(body: CreateOdometerRequest, idempotencyKey?: string): Promise<CreateOdometerResponse> {
      return jsonRequest<CreateOdometerResponse>(`${path}/odometer`, "POST", body,
        idempotencyKey ? { "Idempotency-Key": idempotencyKey } : undefined);
    },

    getActiveParking(signal: AbortSignal): Promise<ParkingStateResponse> {
      return request(`${path}/parking`, { signal });
    },

    startParking(payload: StartParkingRequest, file?: File | null): Promise<ParkingSession> {
      return postWithAttachment(`${path}/parking`, payload, undefined, file);
    },

    updateParking(id: number, body: UpdateParkingRequest): Promise<ParkingSession> {
      return jsonRequest(`${path}/parking/${id}`, "PATCH", body);
    },

    uploadParkingPhoto(id: number, file: File): Promise<ParkingSession> {
      const body = new FormData();
      body.append("file", file);
      return request(`${path}/parking/${id}/photo`, { method: "POST", body });
    },

    recordParkingExpense(id: number, body: RecordParkingExpenseRequest, key = generateIdempotencyKey()): Promise<ParkingExpenseResponse> {
      return jsonRequest(`${path}/parking/${id}/expense`, "POST", body, { "Idempotency-Key": key });
    },

    finishParking(id: number): Promise<ParkingSession> {
      return request(`${path}/parking/${id}/finish`, { method: "POST" });
    },

    getTrips(activeOnly: boolean, signal: AbortSignal): Promise<{ items: Trip[] }> {
      return request(`${path}/trips${activeOnly ? "?active=1" : ""}`, { signal });
    },

    getTripExpenses(id: number, signal: AbortSignal): Promise<ExpenseListResponse> {
      return request(`${path}/trips/${id}/expenses`, { signal });
    },

    getTripSplit(id: number, signal: AbortSignal): Promise<TripSplitReport> {
      return request(`${path}/trips/${id}/split`, { signal });
    },

    saveTripSplit(id: number, body: TripSplitInput): Promise<TripSplitReport> {
      return jsonRequest(`${path}/trips/${id}/split`, "PUT", body);
    },

    startTrip(body: StartTripRequest, key: string): Promise<Trip> {
      return jsonRequest(`${path}/trips`, "POST", body, { "Idempotency-Key": key });
    },

    finishTrip(id: number, body: FinishTripRequest): Promise<Trip> {
      return jsonRequest(`${path}/trips/${id}/finish`, "POST", body);
    },

    getTires(signal?: AbortSignal): Promise<TiresResponse> {
      return request<TiresResponse>(`${path}/tires`, { signal });
    },

    updateTireSet(season: TireSeason, body: TireSetDetails): Promise<void> {
      return jsonRequest(`${path}/tires/sets/${season}`, "PUT", body);
    },

    saveTireChangeover(body: TireChangeoverInput, id?: number): Promise<void> {
      return id === undefined
        ? jsonRequest(`${path}/tires/changeovers`, "POST", body)
        : jsonRequest(`${path}/tires/changeovers/${id}`, "PUT", body);
    },

    getHistory(year: string, signal: AbortSignal): Promise<CarHistoryResponse> {
      const query = year ? `?year=${encodeURIComponent(year)}` : "";
      return request(`${path}/history${query}`, { signal });
    },

    getExpenses(month: string, signal: AbortSignal): Promise<ExpenseListResponse> {
      const query = month ? `?month=${encodeURIComponent(month)}` : "";
      return request<ExpenseListResponse>(`${path}/expenses${query}`, { signal });
    },

    getAllExpenses(signal: AbortSignal): Promise<ExpenseListResponse> {
      return request<ExpenseListResponse>(`${path}/expenses/export/all`, { signal });
    },

    getExpense(id: number, signal: AbortSignal): Promise<Expense> {
      return request<Expense>(`${path}/expenses/${id}`, { signal });
    },

    bankHistory(signal: AbortSignal, range?: { from: string; to: string }): Promise<BankHistory> {
      const query = range ? "?" + new URLSearchParams(range) : "";
      return request(`${path}/bank-imports${query}`, { signal });
    },

    importBank(items: BankItem[], idempotencyKey: string, reconciliation?: BankReconciliation): Promise<BankResult> {
      return jsonRequest(`${path}/bank-imports`, "POST", { items, reconciliation }, { "Idempotency-Key": idempotencyKey });
    },

    undoBank(id: number): Promise<void> {
      return request(`${path}/bank-imports/${id}`, { method: "DELETE" });
    },

    createExpense(body: CreateExpenseRequest, idempotencyKey: string, file?: File | null): Promise<Expense> {
      return postWithAttachment(`${path}/expenses`, body, idempotencyKey, file);
    },

    createReceiptExpenses(body: CreateReceiptExpensesRequest, idempotencyKey: string): Promise<ExpenseListResponse> {
      return jsonRequest<ExpenseListResponse>(`${path}/receipts/expenses`, "POST", body, {
        "Idempotency-Key": idempotencyKey,
      });
    },

    updateExpense(id: number, body: UpdateExpenseRequest): Promise<Expense> {
      return jsonRequest<Expense>(`${path}/expenses/${id}`, "PATCH", body);
    },

    deleteExpense(id: number): Promise<void> {
      return request<void>(`${path}/expenses/${id}`, { method: "DELETE" });
    },

    getSummary(month: string, period: ExpenseSummaryPeriod = "month", signal?: AbortSignal): Promise<MonthlySummaryResponse> {
      const params = new URLSearchParams({ month });
      if (period !== "month") params.set("period", period);
      return request<MonthlySummaryResponse>(`${path}/summary?${params}`, { signal });
    },

    getMaintenance(signal: AbortSignal): Promise<MaintenanceOverviewResponse> {
      return request<MaintenanceOverviewResponse>(`${path}/maintenance`, { signal });
    },

    getPilot(signal: AbortSignal): Promise<PilotBoard> {
      return request(`${path}/pilot`, { signal });
    },

    createPilot(body: PilotDraft, key: string): Promise<PilotRequest> {
      return jsonRequest(`${path}/pilot`, "POST", body, { "Idempotency-Key": key });
    },

    pilotAction(id: number, action: "book" | "confirm" | "cancel" | "reject" | "agree", body?: PilotOption | PilotConfirm | { revision: PilotRevision }): Promise<PilotRequest> {
      return jsonRequest(`${path}/pilot/${id}/${action}`, "POST", body ?? {});
    },

    getSupplies(signal: AbortSignal): Promise<SuppliesResponse> {
      return request<SuppliesResponse>(`${path}/supplies`, { signal });
    },

    createSupply(body: CreateSupplyRequest, idempotencyKey: string): Promise<Supply> {
      return jsonRequest<Supply>(`${path}/supplies`, "POST", body, { "Idempotency-Key": idempotencyKey });
    },

    createMaintenanceItem(body: CreateMaintenanceItemRequest): Promise<MaintenanceItem> {
      return jsonRequest<MaintenanceItem>(`${path}/maintenance`, "POST", body);
    },

    updateMaintenanceItem(id: number, body: UpdateMaintenanceItemRequest): Promise<MaintenanceItem> {
      return jsonRequest<MaintenanceItem>(`${path}/maintenance/${id}`, "PATCH", body);
    },

    deleteMaintenanceItem(id: number): Promise<void> {
      return request<void>(`${path}/maintenance/${id}`, { method: "DELETE" });
    },

    completeMaintenanceItem(
      id: number,
      body: CompleteMaintenanceRequest,
      idempotencyKey: string,
      file: File | null,
    ): Promise<CompleteMaintenanceResponse> {
      return postWithAttachment(`${path}/maintenance/${id}/complete`, body, idempotencyKey, file);
    },

    postponeMaintenanceItem(id: number, body: PostponeMaintenanceRequest): Promise<MaintenanceItem> {
      return jsonRequest<MaintenanceItem>(`${path}/maintenance/${id}/postpone`, "POST", body);
    },

    getIssues(status: IssueStatus | "all", signal: AbortSignal): Promise<IssueListResponse> {
      return request<IssueListResponse>(`${path}/issues?status=${status}`, { signal });
    },

    getInspectionTemplates(signal: AbortSignal): Promise<{ items: InspectionTemplate[] }> {
      return request(`${path}/inspection-templates`, { signal });
    },

    saveInspectionTemplate(body: InspectionTemplateInput, key: string, id?: number): Promise<InspectionTemplate> {
      return id === undefined
        ? jsonRequest(`${path}/inspection-templates`, "POST", body, { "Idempotency-Key": key })
        : jsonRequest(`${path}/inspection-templates/${id}`, "PUT", body);
    },

    deleteInspectionTemplate(id: number): Promise<void> {
      return request(`${path}/inspection-templates/${id}`, { method: "DELETE" });
    },

    getInspections(signal: AbortSignal): Promise<{ items: Inspection[] }> {
      return request(`${path}/inspections`, { signal });
    },

    createInspection(body: CreateInspectionRequest, key: string): Promise<Inspection> {
      return jsonRequest(`${path}/inspections`, "POST", body, { "Idempotency-Key": key });
    },

    getSymptoms(signal: AbortSignal): Promise<{ items: Symptom[] }> {
      return request(`${path}/symptoms`, { signal });
    },

    createSymptom({ note, file, zones, date, odometerKm }: CreateSymptomRequest, key: string): Promise<Symptom> {
      const body = new FormData();
      body.set("note", note);
      for (const zone of zones ?? []) body.append("zone", zone);
      if (date) body.set("date", date);
      if (odometerKm != null) body.set("odometerKm", String(odometerKm));
      if (file) body.set("file", file);
      return request(`${path}/symptoms`, { method: "POST", body, headers: { "Idempotency-Key": key } });
    },

    deleteSymptom(id: number): Promise<void> {
      return request(`${path}/symptoms/${id}`, { method: "DELETE" });
    },

    symptomReportUrl: `${path}/symptom-report`,
    attachmentDownloadUrl: (id: number) => `${path}/attachments/${id}/file?download=1`,

    createIssue(body: CreateIssueRequest): Promise<CarIssue> {
      return jsonRequest<CarIssue>(`${path}/issues`, "POST", body);
    },

    updateIssue(id: number, body: UpdateIssueRequest): Promise<CarIssue> {
      return jsonRequest<CarIssue>(`${path}/issues/${id}`, "PATCH", body);
    },

    deleteIssue(id: number): Promise<void> {
      return request<void>(`${path}/issues/${id}`, { method: "DELETE" });
    },

    resolveIssue(
      id: number,
      body: ResolveIssueRequest,
      idempotencyKey: string,
    ): Promise<ResolveIssueResponse> {
      return jsonRequest<ResolveIssueResponse>(`${path}/issues/${id}/resolve`, "POST", body, {
        "Idempotency-Key": idempotencyKey,
      });
    },

    getServiceLogs(signal: AbortSignal): Promise<ServiceLogListResponse> {
      return request<ServiceLogListResponse>(`${path}/service-logs`, { signal });
    },

    getServiceMap(signal: AbortSignal): Promise<ServiceMapResponse> {
      return request(`${path}/service-map`, { signal });
    },

    setZones({ target, id, zones }: ZoneAssignment): Promise<void> {
      return jsonRequest(`${path}/service-map/${target}/${id}`, "PUT", { zones });
    },

    createServiceLog(body: CreateServiceLogRequest, key: string): Promise<CreateServiceLogResponse> {
      return jsonRequest(`${path}/service-logs`, "POST", body, { "Idempotency-Key": key });
    },

    getServiceBook(signal: AbortSignal): Promise<ServiceBookResponse> {
      return request<ServiceBookResponse>(`${path}/service-book`, { signal });
    },
    getBookLinks(signal: AbortSignal) {
      return request<ServiceBookLinks>(`${path}/service-book/links`, { signal });
    },
    shareDossier(body: DossierShareRequest) {
      return jsonRequest<ServiceBookLink>(`${path}/service-book/share`, "POST", body);
    },
    revokeDossier() {
      return request<void>(`${path}/service-book/share`, { method: "DELETE" });
    },
    createHistoryTransfer() {
      return request<ServiceBookLink>(`${path}/service-book/transfer`, { method: "POST" });
    },
    revokeHistoryTransfer() {
      return request<void>(`${path}/service-book/transfer`, { method: "DELETE" });
    },
    getStoLink(signal: AbortSignal) {
      return request<StoLinkState>(`${path}/sto-link`, { signal });
    },
    createStoLink(body: CreateStoLinkRequest) {
      return jsonRequest<StoLink>(`${path}/sto-link`, "POST", body);
    },
    revokeStoLink() {
      return request<void>(`${path}/sto-link`, { method: "DELETE" });
    },

    deleteServiceLog(id: number): Promise<void> {
      return request<void>(`${path}/service-logs/${id}`, { method: "DELETE" });
    },

    getReminders(signal: AbortSignal): Promise<RemindersStatusResponse> {
      return request<RemindersStatusResponse>(`${path}/reminders`, { signal });
    },

    getWarranties(signal: AbortSignal): Promise<WarrantyListResponse> {
      return request(`${path}/warranties`, { signal });
    },

    saveWarranty(id: string, body: WarrantyInput): Promise<void> {
      return jsonRequest(`${path}/warranties/${id}`, "PUT", body);
    },

    deleteWarranty(id: string): Promise<void> {
      return request(`${path}/warranties/${id}`, { method: "DELETE" });
    },

    getAttachments(target: { expenseId: number } | { serviceLogId: number }, signal: AbortSignal): Promise<AttachmentListResponse> {
      const query = "expenseId" in target
        ? `expenseId=${target.expenseId}`
        : `serviceLogId=${target.serviceLogId}`;
      return request<AttachmentListResponse>(`${path}/attachments?${query}`, { signal });
    },

    recognizeReceipt(file: File, signal: AbortSignal, includeOcrText = false): Promise<ReceiptDraft> {
      const body = new FormData();
      body.append("file", file);
      if (includeOcrText) body.append("includeOcrText", "true");
      return request<ReceiptDraft>(`${path}/receipts/recognize`, { method: "POST", body, signal });
    },

    recognizeReceiptAI(body: ReceiptAIRequest, signal: AbortSignal): Promise<ReceiptAIResult> {
      return jsonRequest(`${path}/receipts/recognize-ai`, "POST", body, undefined, signal, 20_000);
    },

    auditEstimate(body: EstimateAuditRequest, signal: AbortSignal): Promise<EstimateAuditResult> {
      return jsonRequest(`${path}/estimates/audit`, "POST", body, undefined, signal, 30_000);
    },

    draftSymptomAI(body: SymptomDraftRequest): Promise<SymptomDraftResult> {
      return jsonRequest(`${path}/symptoms/draft-ai`, "POST", body, undefined, undefined, 30_000);
    },

    workshopBriefAI(body: Wave2AIConsent): Promise<WorkshopBriefResult> {
      return jsonRequest(`${path}/symptoms/workshop-brief-ai`, "POST", body, undefined, undefined, 30_000);
    },

    categorizeBankAI(body: BankCategorizeRequest): Promise<BankCategorizeResult> {
      return jsonRequest(`${path}/bank-imports/categorize-ai`, "POST", body, undefined, undefined, 30_000);
    },

    saleListingAI(body: Wave2AIConsent): Promise<SaleListingResult> {
      return jsonRequest(`${path}/service-book/sale-listing-ai`, "POST", body, undefined, undefined, 30_000);
    },

    repairVsSellAI(body: RepairVsSellAIRequest): Promise<RepairVsSellResult> {
      return jsonRequest(`${path}/analytics/repair-vs-sell-ai`, "POST", body, undefined, undefined, 30_000);
    },

    comparePartsAI(body: PartsCompareAIRequest): Promise<PartsCompareResult> {
      return jsonRequest(`${path}/parts-plan/compare-ai`, "POST", body, undefined, undefined, 30_000);
    },

    parseReceiptQr(text: string, signal: AbortSignal): Promise<QRReceiptDraft> {
      return jsonRequest<QRReceiptDraft>(`${path}/receipts/parse-qr`, "POST", { text }, undefined, signal);
    },

    uploadAttachment(file: File, target: UploadAttachmentRequest["target"], idempotencyKey?: string): Promise<Attachment> {
      const formData = new FormData();
      formData.append("file", file);
      if ("expenseId" in target) {
        formData.append("expenseId", String(target.expenseId));
      } else {
        formData.append("serviceLogId", String(target.serviceLogId));
      }
      return request<Attachment>(`${path}/attachments`, {
        method: "POST",
        headers: idempotencyKey ? { "Idempotency-Key": idempotencyKey } : undefined,
        body: formData,
      });
    },

    deleteAttachment(id: number): Promise<void> {
      return request<void>(`${path}/attachments/${id}`, { method: "DELETE" });
    },

    search(params: {
      q?: string;
      category?: ExpenseCategory;
      from?: string;
      to?: string;
      type?: SearchScope;
    }, signal: AbortSignal): Promise<SearchResponse> {
      const qs = new URLSearchParams();
      if (params.q?.trim()) qs.set("q", params.q.trim());
      if (params.category) qs.set("category", params.category);
      if (params.from) qs.set("from", params.from);
      if (params.to) qs.set("to", params.to);
      if (params.type) qs.set("type", params.type);
      const suffix = qs.toString() ? `?${qs.toString()}` : "";
      return request<SearchResponse>(`${path}/search${suffix}`, { signal });
    },

    monthlyAnalytics(month: string, signal: AbortSignal): Promise<MonthlyAnalyticsResponse> {
      return request(`${path}/analytics/monthly?${new URLSearchParams({ month })}`, { signal });
    },

    fuelHistory(month: string, signal: AbortSignal): Promise<FuelHistoryResponse> {
      return request(`${path}/analytics/fuel?${new URLSearchParams({ month })}`, { signal });
    },

    compareAnalytics(params: {
      from: string;
      to: string;
      compareFrom?: string;
      compareTo?: string;
      category?: ExpenseCategory;
    }, signal: AbortSignal): Promise<CompareAnalyticsResponse> {
      const qs = new URLSearchParams({ from: params.from, to: params.to });
      if (params.compareFrom) qs.set("compareFrom", params.compareFrom);
      if (params.compareTo) qs.set("compareTo", params.compareTo);
      if (params.category) qs.set("category", params.category);
      return request<CompareAnalyticsResponse>(`${path}/analytics/compare?${qs.toString()}`, { signal });
    },

    exportExpensesCsvUrl(params?: {
      month?: string;
      from?: string;
      to?: string;
      category?: ExpenseCategory;
    }): string {
      const qs = new URLSearchParams();
      if (params?.month) qs.set("month", params.month);
      if (params?.from) qs.set("from", params.from);
      if (params?.to) qs.set("to", params.to);
      if (params?.category) qs.set("category", params.category);
      const suffix = qs.toString() ? `?${qs.toString()}` : "";
      return `${path}/expenses/csv/export${suffix}`;
    },

    previewExpensesCsv(file: File, signal: AbortSignal, mode: CsvImportMode = "csv"): Promise<CsvPreviewResponse> {
      const body = new FormData();
      body.append("file", file);
      const query = mode === "journal-transfer" ? "?mode=journal-transfer" : "";
      return request<CsvPreviewResponse>(`${path}/expenses/csv/preview${query}`, { method: "POST", body, signal });
    },

    confirmExpensesCsv(file: File, confirmation: CsvConfirmation, mode: CsvImportMode = "csv"): Promise<CsvImportReport> {
      const body = new FormData();
      body.append("file", file);
      body.append("confirmation", JSON.stringify(confirmation));
      const query = mode === "journal-transfer" ? "?mode=journal-transfer" : "";
      return request<CsvImportReport>(`${path}/expenses/csv/confirm${query}`, { method: "POST", body });
    },

    getTemplates(signal: AbortSignal): Promise<ExpenseTemplateListResponse> {
      return request<ExpenseTemplateListResponse>(`${path}/templates`, { signal });
    },

    createTemplate(body: CreateExpenseTemplateRequest, idempotencyKey: string): Promise<ExpenseTemplate> {
      return jsonRequest<ExpenseTemplate>(`${path}/templates`, "POST", body, {
        "Idempotency-Key": idempotencyKey,
      });
    },

    updateTemplate(id: number, body: UpdateExpenseTemplateRequest): Promise<ExpenseTemplate> {
      return jsonRequest<ExpenseTemplate>(`${path}/templates/${id}`, "PATCH", body);
    },

    confirmRecurringTemplate(id: number, body: RecurringTemplateActionRequest, idempotencyKey: string) {
      return jsonRequest<ConfirmRecurringTemplateResponse>(`${path}/templates/${id}/confirm`, "POST", body, {
        "Idempotency-Key": idempotencyKey,
      });
    },

    skipRecurringTemplate(id: number, body: SkipRecurringTemplateRequest) {
      return jsonRequest<ExpenseTemplate>(`${path}/templates/${id}/skip`, "POST", body);
    },

    deleteTemplate(id: number): Promise<void> {
      return request<void>(`${path}/templates/${id}`, { method: "DELETE" });
    },

    getAutomationTokens(signal?: AbortSignal): Promise<AutomationTokenListResponse> {
      return request<AutomationTokenListResponse>(`${path}/automation-tokens`, { signal });
    },

    createAutomationToken(body: CreateAutomationTokenRequest): Promise<CreateAutomationTokenResponse> {
      return jsonRequest<CreateAutomationTokenResponse>(`${path}/automation-tokens`, "POST", body);
    },

    deleteAutomationToken(id: number): Promise<void> {
      return request<void>(`${path}/automation-tokens/${id}`, { method: "DELETE" });
    },

    getInboundEmail(signal?: AbortSignal): Promise<InboundEmailStatusResponse> {
      return request<InboundEmailStatusResponse>(`${path}/inbound-email`, { signal });
    },

    createInboundEmailAddress(): Promise<InboundEmailAddressResponse> {
      return jsonRequest<InboundEmailAddressResponse>(`${path}/inbound-email`, "POST", {});
    },

    deleteInboundEmailAddress(): Promise<void> {
      return request<void>(`${path}/inbound-email`, { method: "DELETE" });
    },

    confirmInboundEmailDraft(id: number): Promise<Expense> {
      return jsonRequest<Expense>(`${path}/inbound-email/drafts/${id}/confirm`, "POST", {});
    },

    dismissInboundEmailDraft(id: number): Promise<void> {
      return request<void>(`${path}/inbound-email/drafts/${id}`, { method: "DELETE" });
    },
  };
}
