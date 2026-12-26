import { jsonRequest, postWithAttachment, request } from "./http.ts";
import { generateIdempotencyKey } from "../draft.ts";
import type {
  ParkingExpenseResponse,
  ParkingSession,
  ParkingStateResponse,
  RecordParkingExpenseRequest,
  StartParkingRequest,
  UpdateParkingRequest,
  AutomationTokenListResponse,
  InboundEmailAddressResponse,
  InboundEmailStatusResponse,
  CreateAutomationTokenRequest,
  CreateAutomationTokenResponse,
  FinishTripRequest,
  Expense,
  ExpenseListResponse,
  StartTripRequest,
  Trip,
  TripSplitInput,
  TripSplitReport
} from "@shared/types";

export function createCarMobilityApi(path: string) {
  return {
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
