import { jsonRequest, request } from "./http.ts";
import type {
  Fine,
  FineChanges,
  FineInput,
  FineListResponse,
  FinesSyncResponse,
  PayFineResponse,
  TaxProfileInput,
  TaxProfileResponse,
} from "@shared/types";

export function createCarFinesTaxApi(path: string) {
  return {
    getFines(signal?: AbortSignal): Promise<FineListResponse> {
      return request<FineListResponse>(`${path}/fines`, { signal });
    },

    createFine(input: FineInput): Promise<Fine> {
      return jsonRequest<Fine>(`${path}/fines`, "POST", input);
    },

    updateFine(id: number, changes: FineChanges): Promise<Fine> {
      return jsonRequest<Fine>(`${path}/fines/${id}`, "PATCH", changes);
    },

    deleteFine(id: number): Promise<void> {
      return request(`${path}/fines/${id}`, { method: "DELETE" });
    },

    payFine(id: number): Promise<PayFineResponse> {
      return request<PayFineResponse>(`${path}/fines/${id}/pay`, { method: "POST" });
    },

    syncFines(): Promise<FinesSyncResponse> {
      return request<FinesSyncResponse>(`${path}/fines-import`, { method: "POST" });
    },

    getTaxProfile(signal?: AbortSignal): Promise<TaxProfileResponse> {
      return request<TaxProfileResponse>(`${path}/tax-profile`, { signal });
    },

    saveTaxProfile(input: TaxProfileInput): Promise<TaxProfileResponse> {
      return jsonRequest<TaxProfileResponse>(`${path}/tax-profile`, "PUT", input);
    },
  };
}
