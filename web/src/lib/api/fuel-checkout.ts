import { jsonRequest, request } from "./http.ts";
import type {
  FuelCheckoutInitRequest,
  FuelCheckoutOrder,
  FuelCheckoutOrderListResponse,
  FuelCheckoutReconcileRequest,
} from "@shared/types";

export function createCarFuelCheckoutApi(path: string) {
  return {
    initFuelCheckout(body: FuelCheckoutInitRequest, key: string): Promise<FuelCheckoutOrder> {
      return jsonRequest<FuelCheckoutOrder>(`${path}/fuel-checkout/init`, "POST", body, { "Idempotency-Key": key });
    },

    getFuelCheckoutOrders(signal?: AbortSignal): Promise<FuelCheckoutOrderListResponse> {
      return request<FuelCheckoutOrderListResponse>(`${path}/fuel-checkout/orders`, { signal });
    },

    reconcileFuelCheckout(id: number, body: FuelCheckoutReconcileRequest = {}): Promise<FuelCheckoutOrder> {
      return jsonRequest<FuelCheckoutOrder>(`${path}/fuel-checkout/orders/${id}/reconcile`, "POST", body);
    },
  };
}
