import { jsonRequest, request } from "./http.ts";
import type {
  ApplyMaintenanceTemplateRequest,
  ApplyMaintenanceTemplateResponse,
  MaintenanceTemplatesResponse,
  PartComparisonResponse,
  PartCrossRef,
  PartCrossRefInput,
  PartCrossRefListResponse,
  PartPriceQuote,
  PartQuoteInput,
  PartQuoteListResponse,
  VINDecodeResponse,
} from "@shared/types";

export function getMaintenanceTemplates(make?: string, signal?: AbortSignal): Promise<MaintenanceTemplatesResponse> {
  const query = make ? `?make=${encodeURIComponent(make)}` : "";
  return request<MaintenanceTemplatesResponse>(`/api/v1/maintenance-templates${query}`, { signal });
}

export function decodeVIN(vin: string, signal?: AbortSignal): Promise<VINDecodeResponse> {
  return request<VINDecodeResponse>(`/api/v1/vin/decode?vin=${encodeURIComponent(vin)}`, { signal });
}

export function createMultibrandPartsApi(path: string) {
  return {
    applyMaintenanceTemplate(body: ApplyMaintenanceTemplateRequest): Promise<ApplyMaintenanceTemplateResponse> {
      return jsonRequest<ApplyMaintenanceTemplateResponse>(`${path}/maintenance/apply-template`, "POST", body);
    },

    getPartQuotes(signal?: AbortSignal): Promise<PartQuoteListResponse> {
      return request<PartQuoteListResponse>(`${path}/parts/quotes`, { signal });
    },

    createPartQuote(body: PartQuoteInput): Promise<PartPriceQuote> {
      return jsonRequest<PartPriceQuote>(`${path}/parts/quotes`, "POST", body);
    },

    deletePartQuote(id: number): Promise<void> {
      return request<void>(`${path}/parts/quotes/${id}`, { method: "DELETE" });
    },

    getPartCrossRefs(signal?: AbortSignal): Promise<PartCrossRefListResponse> {
      return request<PartCrossRefListResponse>(`${path}/parts/cross-refs`, { signal });
    },

    createPartCrossRef(body: PartCrossRefInput): Promise<PartCrossRef> {
      return jsonRequest<PartCrossRef>(`${path}/parts/cross-refs`, "POST", body);
    },

    deletePartCrossRef(id: number): Promise<void> {
      return request<void>(`${path}/parts/cross-refs/${id}`, { method: "DELETE" });
    },

    comparePartQuotes(oem: string, signal?: AbortSignal): Promise<PartComparisonResponse> {
      return request<PartComparisonResponse>(`${path}/parts/compare?oem=${encodeURIComponent(oem)}`, { signal });
    },
  };
}
