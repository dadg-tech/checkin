import { request } from "./http.ts";
import type {
  DismissDTCDraftResponse,
  DTCDraftListResponse,
  PromoteDTCDraftResponse,
} from "@shared/types";

export function createCarTelemetryApi(path: string) {
  return {
    getDTCDrafts(signal?: AbortSignal): Promise<DTCDraftListResponse> {
      return request<DTCDraftListResponse>(`${path}/dtc-drafts`, { signal });
    },

    promoteDTCDraft(id: number): Promise<PromoteDTCDraftResponse> {
      return request<PromoteDTCDraftResponse>(`${path}/dtc-drafts/${id}/promote`, { method: "POST" });
    },

    dismissDTCDraft(id: number): Promise<DismissDTCDraftResponse> {
      return request<DismissDTCDraftResponse>(`${path}/dtc-drafts/${id}/dismiss`, { method: "POST" });
    },
  };
}
