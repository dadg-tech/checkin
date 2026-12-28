import { jsonRequest, request } from "./http.ts";
import type {
  AmortizationSchedule,
  CarFinancing,
  CarValuation,
  EarlyPayoffSimulation,
  EarlyPayoffSimulationRequest,
  FinancingInput,
  FinancingResponse,
  ValuationInput,
  ValuationsResponse,
} from "@shared/types";

export function createCarValuationsFinancingApi(path: string) {
  return {
    getValuations(signal?: AbortSignal): Promise<ValuationsResponse> {
      return request<ValuationsResponse>(`${path}/valuations`, { signal });
    },

    createValuation(body: ValuationInput): Promise<CarValuation> {
      return jsonRequest<CarValuation>(`${path}/valuations`, "POST", body);
    },

    deleteValuation(id: number): Promise<void> {
      return request<void>(`${path}/valuations/${id}`, { method: "DELETE" });
    },

    getFinancing(signal?: AbortSignal): Promise<FinancingResponse> {
      return request<FinancingResponse>(`${path}/financing`, { signal });
    },

    saveFinancing(body: FinancingInput): Promise<FinancingResponse> {
      return jsonRequest<FinancingResponse>(`${path}/financing`, "PUT", body);
    },

    deleteFinancing(): Promise<void> {
      return request<void>(`${path}/financing`, { method: "DELETE" });
    },

    simulateEarlyPayoff(body: EarlyPayoffSimulationRequest): Promise<EarlyPayoffSimulation> {
      return jsonRequest<EarlyPayoffSimulation>(`${path}/financing/simulate`, "POST", body);
    },
  };
}

export type { AmortizationSchedule, CarFinancing, FinancingResponse };
