import { jsonRequest, request } from "./http.ts";
import type {
  DismissDTCDraftResponse,
  DTCDraftListResponse,
  PromoteDTCDraftResponse,
  TelemetryConnector,
  TelemetryConnectorInput,
  TelemetryConnectorListResponse,
  TelemetryConnectorSyncResponse,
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

    getTelemetryConnectors(signal?: AbortSignal): Promise<TelemetryConnectorListResponse> {
      return request<TelemetryConnectorListResponse>(`${path}/telemetry-connectors`, { signal });
    },

    createTelemetryConnector(input: TelemetryConnectorInput): Promise<TelemetryConnector> {
      return jsonRequest<TelemetryConnector>(`${path}/telemetry-connectors`, "POST", input);
    },

    deleteTelemetryConnector(id: number): Promise<void> {
      return request(`${path}/telemetry-connectors/${id}`, { method: "DELETE" });
    },

    syncTelemetryConnector(id: number): Promise<TelemetryConnectorSyncResponse> {
      return request<TelemetryConnectorSyncResponse>(`${path}/telemetry-connectors/${id}/sync`, { method: "POST" });
    },
  };
}
