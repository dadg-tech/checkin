import {
  ApiError,
  NetworkError,
  getErrorMessage,
  isConnectionError,
  isRetryableWriteError,
  jsonRequest,
  request,
  setUnauthorizedHandler,
  UPLOAD_TIMEOUT_MS,
} from "./api/http.ts";
import type {
  BenchmarkConsentRequest,
  BenchmarkReport,
  IncidentCase,
  IncidentCaseFile,
  IncidentCaseInput,
  IncidentDossier,
  FamilyBudget,
  FamilyBudgetInput,
  FamilySettlement,
} from "@shared/types";
import { api } from "./api/account.ts";
import { createCarCoreApi, getCarCheatSheet, saveCarCheatSheet } from "./api/car-core.ts";
import { createCarExpensesApi } from "./api/car-expenses.ts";
import { createCarMaintenanceApi } from "./api/car-maintenance.ts";
import { createCarOwnershipApi } from "./api/car-ownership.ts";
import { createCarMobilityApi } from "./api/car-mobility.ts";
import { createCarPlacesApi } from "./api/car-places.ts";
import { createCarFinesTaxApi } from "./api/fines-tax.ts";
import { createCarTelemetryApi } from "./api/telemetry.ts";
import { createCarFuelCheckoutApi } from "./api/fuel-checkout.ts";
import { webhooksApi } from "./api/webhooks.ts";
import { getFXRate } from "./api/fx.ts";

export {
  ApiError,
  NetworkError,
  getErrorMessage,
  isConnectionError,
  isRetryableWriteError,
  setUnauthorizedHandler,
  api,
  getCarCheatSheet,
  saveCarCheatSheet,
  getFXRate,
  webhooksApi,
};

export function createCarApi(carId: number) {
  const base = `/api/v1/cars/${carId}`;
  return {
    ...createCarCoreApi(base),
    ...createCarExpensesApi(base),
    ...createCarMaintenanceApi(base),
    ...createCarOwnershipApi(base),
    ...createCarMobilityApi(base),
    ...createCarPlacesApi(base),
    ...createCarFinesTaxApi(base),
    ...createCarTelemetryApi(base),

    getBenchmarks(signal?: AbortSignal): Promise<BenchmarkReport> {
      return request<BenchmarkReport>(`${base}/benchmarks`, { signal });
    },
    joinBenchmarks(body: BenchmarkConsentRequest): Promise<void> {
      return jsonRequest<void>(`${base}/benchmarks`, "PUT", body);
    },
    leaveBenchmarks(): Promise<void> {
      return request<void>(`${base}/benchmarks`, { method: "DELETE" });
    },
    getIncidentCases(signal?: AbortSignal): Promise<{ items: IncidentCase[] }> {
      return request<{ items: IncidentCase[] }>(`${base}/incidents`, { signal });
    },
    getIncidentCase(id: number, signal?: AbortSignal): Promise<IncidentCase> {
      return request<IncidentCase>(`${base}/incidents/${id}`, { signal });
    },
    createIncidentCase(body: IncidentCaseInput): Promise<IncidentCase> {
      return jsonRequest<IncidentCase>(`${base}/incidents`, "POST", body);
    },
    updateIncidentCase(id: number, body: IncidentCaseInput): Promise<IncidentCase> {
      return jsonRequest<IncidentCase>(`${base}/incidents/${id}`, "PUT", body);
    },
    deleteIncidentCase(id: number): Promise<void> {
      return request<void>(`${base}/incidents/${id}`, { method: "DELETE" });
    },
    getIncidentCaseFiles(id: number, signal?: AbortSignal): Promise<{ items: IncidentCaseFile[] }> {
      return request<{ items: IncidentCaseFile[] }>(`${base}/incidents/${id}/files`, { signal });
    },
    uploadIncidentCaseFile(id: number, file: File): Promise<IncidentCaseFile> {
      const formData = new FormData();
      formData.append("file", file);
      return request<IncidentCaseFile>(`${base}/incidents/${id}/files`, {
        method: "POST",
        body: formData,
        timeoutMs: UPLOAD_TIMEOUT_MS,
      });
    },
    incidentCaseFileUrl(id: number, fileId: number): string {
      return `${base}/incidents/${id}/files/${fileId}`;
    },
    deleteIncidentCaseFile(id: number, fileId: number): Promise<void> {
      return request<void>(`${base}/incidents/${id}/files/${fileId}`, { method: "DELETE" });
    },
    exportIncidentCase(id: number, signal?: AbortSignal): Promise<IncidentDossier> {
      return request<IncidentDossier>(`${base}/incidents/${id}/export`, { signal });
    },
    getFamilyBudget(signal?: AbortSignal): Promise<FamilyBudget> {
      return request<FamilyBudget>(`${base}/family/budget`, { signal });
    },
    saveFamilyBudget(body: FamilyBudgetInput): Promise<FamilyBudget> {
      return jsonRequest<FamilyBudget>(`${base}/family/budget`, "PUT", body);
    },
    getFamilySettlement(from: string, to: string, signal?: AbortSignal): Promise<FamilySettlement> {
      const query = `?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`;
      return request<FamilySettlement>(`${base}/family/settlement${query}`, { signal });
    },
    ...createCarFuelCheckoutApi(base),
  };
}
