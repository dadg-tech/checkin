import { jsonRequest, postWithAttachment, request, UPLOAD_TIMEOUT_MS } from "./http.ts";
import type {
  CarNote,
  CreateCarNoteRequest,
  DocumentInboxResponse,
  MobileRecords,
  CarRecallCheck,
  RecallCheckListResponse,
  SaveRecallCheckRequest,
  StudioCoverPreviewResponse,
  StudioCoverStatusResponse,
  StudioLight,
  OdometerVisionResult,
  RetentionEventRequest,
  CarHistoryResponse,
  CarOwnershipDetails,
  CarPassport,
  CarCheatSheet,
  CarResponse,
  CreateOdometerRequest,
  CreateOdometerResponse,
  InsurancePolicy,
  InsurancePolicyInput,
  FamilyMemberRole,
  IssuedFamilyInvite,
  OdometerListResponse,
  OnboardingRequest,
  SaveCarPassportRequest,
  UpdateCarRequest
} from "@shared/types";

export function getCarCheatSheet(carId: number, signal?: AbortSignal): Promise<CarCheatSheet> {
  return request<CarCheatSheet>(`/api/v1/cars/${carId}/cheat-sheet`, { signal });
}

export function saveCarCheatSheet(carId: number, sheet: CarCheatSheet): Promise<CarCheatSheet> {
  return jsonRequest<CarCheatSheet>(`/api/v1/cars/${carId}/cheat-sheet`, "PUT", sheet);
}

export function createCarCoreApi(path: string) {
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

    getDocumentInbox(signal: AbortSignal): Promise<DocumentInboxResponse> {
      return request<DocumentInboxResponse>(`${path}/mobile-records/inbox`, { signal });
    },

    getMobileRecords(signal?: AbortSignal): Promise<MobileRecords> {
      return request<MobileRecords>(`${path}/mobile-records`, { signal });
    },

    createCarNote(body: CreateCarNoteRequest, idempotencyKey: string, file?: File | null): Promise<CarNote> {
      return postWithAttachment<CarNote>(`${path}/mobile-records/notes`, body, idempotencyKey, file);
    },

    noteFileUrl(id: number): string {
      return `${path}/mobile-records/notes/${id}/file`;
    },

    saveDocumentExpiry(kind: "license" | "osago", expiry: string | null): Promise<void> {
      return jsonRequest<void>(`${path}/mobile-records/expiry/${kind}`, "PUT", { expiry });
    },

    markEventsRead(keys: string[]): Promise<void> {
      return jsonRequest<void>(`${path}/mobile-records/events/read`, "POST", { keys });
    },

    createFamilyInvite(key: string, role: FamilyMemberRole = "editor"): Promise<IssuedFamilyInvite> {
      return jsonRequest<IssuedFamilyInvite>(`${path}/family/invites`, "POST", { role }, { "Idempotency-Key": key });
    },

    updateFamilyMemberRole(userId: number, role: FamilyMemberRole): Promise<void> {
      return jsonRequest<void>(`${path}/family/members/${userId}`, "PATCH", { role });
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
      return request<CarCheatSheet>(`${path}/cheat-sheet`, { signal });
    },

    saveCarCheatSheet(sheet: CarCheatSheet): Promise<CarCheatSheet> {
      return jsonRequest<CarCheatSheet>(`${path}/cheat-sheet`, "PUT", sheet);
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

    recognizeOdometerVision(file: File, signal: AbortSignal): Promise<OdometerVisionResult> {
      const body = new FormData();
      body.append("file", file);
      body.append("consent", "1");
      return request(`${path}/odometer/recognize-vision`, { method: "POST", body, timeoutMs: UPLOAD_TIMEOUT_MS, signal });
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

    getHistory(year: string, signal: AbortSignal): Promise<CarHistoryResponse> {
      const query = year ? `?year=${encodeURIComponent(year)}` : "";
      return request(`${path}/history${query}`, { signal });
    },
  };
}
