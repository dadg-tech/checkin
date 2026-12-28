import {
  ApiError,
  NetworkError,
  getErrorMessage,
  isConnectionError,
  isRetryableWriteError,
  setUnauthorizedHandler,
} from "./api/http.ts";
import { jsonRequest, request } from "./api/http.ts";
import { api } from "./api/account.ts";
import { createCarCoreApi, getCarCheatSheet, saveCarCheatSheet } from "./api/car-core.ts";
import { createCarExpensesApi } from "./api/car-expenses.ts";
import { createCarMaintenanceApi } from "./api/car-maintenance.ts";
import { createCarOwnershipApi } from "./api/car-ownership.ts";
import { createCarMobilityApi } from "./api/car-mobility.ts";
import { createCarPlacesApi } from "./api/car-places.ts";
import { createCarFinesTaxApi } from "./api/fines-tax.ts";
import { createCarTelemetryApi } from "./api/telemetry.ts";
import { getFXRate } from "./api/fx.ts";
import type {
  FamilyBudget,
  FamilyBudgetInput,
  FamilySettlement,
} from "@shared/types";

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
  };
}
