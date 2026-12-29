import { jsonRequest, request } from "./http.ts";
import type {
  AnnualWrappedReport,
  BillingAction,
  BillingDuration,
  BillingResponse,
  ClubServicesResponse,
  ServiceReviewInput,
  ClubPollResponse,
  ClubVoteRequest,
  AdminOpsResponse,
  ErrorIssueListResponse,
  AdminInvitesResponse,
  AdminSummary,
  AdminUsersResponse,
  ProductAnalyticsResponse,
  BmwCoverManifest,
  CalendarFeedRequest,
  CalendarFeedResponse,
  CalendarFeedState,
  CarsResponse,
  CreateCarRequest,
  CreateCarResponse,
  CreateMcpTokenRequest,
  CreateMcpTokenResponse,
  GarageCohortMode,
  GarageOverviewResponse,
  GarageRoleFilter,
  InterfaceTourRequest,
  InviteStatus,
  FamilyAccess,
  FleetOverviewResponse,
  FleetProfile,
  FleetProfileInput,
  IssuedInvite,
  McpTokenListResponse,
  NotificationSettings,
  OnboardingEventRequest,
  HistoryTransferRequest,
  HistoryTransferPreview,
  TransferOfferAcceptResponse,
  TransferOfferPreview,
  SessionResponse,
  SetWhitelistRequest,
  TelegramMiniAppLoginRequest
} from "@shared/types";

export const api = {
  billingStatus(signal: AbortSignal): Promise<BillingResponse> {
    return request<BillingResponse>("/api/v1/billing", { signal });
  },

  billing(action: BillingAction, key?: string, checkoutScope?: string, duration?: BillingDuration, priceKopecks?: number): Promise<BillingResponse> {
    return jsonRequest<BillingResponse>("/api/v1/billing", "POST", { action, checkoutScope, duration, priceKopecks }, key ? { "Idempotency-Key": key } : undefined);
  },

  getSession(signal: AbortSignal): Promise<SessionResponse> {
    return request<SessionResponse>("/api/v1/auth/session", { skipAuthRedirect: true, signal });
  },

  getWrappedCard(token: string, signal?: AbortSignal): Promise<AnnualWrappedReport> {
    return request<AnnualWrappedReport>(`/api/v1/wrapped/${encodeURIComponent(token)}`, { skipAuthRedirect: true, signal });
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

  previewTransferOffer(token: string, signal?: AbortSignal) {
    return jsonRequest<TransferOfferPreview>("/api/v1/transfer-offers/preview", "POST", { token }, undefined, signal);
  },

  acceptTransferOffer(token: string) {
    return jsonRequest<TransferOfferAcceptResponse>("/api/v1/transfer-offers/accept", "POST", { token }, undefined, undefined, 30_000);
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

  getFleetOverview(signal?: AbortSignal): Promise<FleetOverviewResponse> {
    return request<FleetOverviewResponse>("/api/v1/fleet/overview", { signal });
  },

  getFleetProfile(signal?: AbortSignal): Promise<FleetProfile> {
    return request<FleetProfile>("/api/v1/fleet/profile", { signal });
  },

  saveFleetProfile(body: FleetProfileInput): Promise<FleetProfile> {
    return jsonRequest<FleetProfile>("/api/v1/fleet/profile", "PUT", body);
  },

  fleetExportCsvUrl(params?: { from?: string; to?: string; carId?: number }): string {
    const query = new URLSearchParams();
    if (params?.from) query.set("from", params.from);
    if (params?.to) query.set("to", params.to);
    if (params?.carId !== undefined) query.set("carId", String(params.carId));
    const qs = query.toString();
    return `/api/v1/fleet/export.csv${qs ? `?${qs}` : ""}`;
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
