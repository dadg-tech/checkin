import { jsonRequest, request } from "./http.ts";
import type {
  Webhook,
  WebhookCreateResponse,
  WebhookDeliveryListResponse,
  WebhookInput,
  WebhookListResponse,
  WebhookPatch,
} from "@shared/types";

export const webhooksApi = {
  listWebhooks(signal?: AbortSignal): Promise<WebhookListResponse> {
    return request<WebhookListResponse>("/api/v1/webhooks", { signal });
  },

  createWebhook(body: WebhookInput): Promise<WebhookCreateResponse> {
    return jsonRequest<WebhookCreateResponse>("/api/v1/webhooks", "POST", body);
  },

  updateWebhook(id: number, body: WebhookPatch): Promise<Webhook> {
    return jsonRequest<Webhook>(`/api/v1/webhooks/${id}`, "PATCH", body);
  },

  deleteWebhook(id: number): Promise<void> {
    return request(`/api/v1/webhooks/${id}`, { method: "DELETE" });
  },

  getWebhookDeliveries(id: number, signal?: AbortSignal): Promise<WebhookDeliveryListResponse> {
    return request<WebhookDeliveryListResponse>(`/api/v1/webhooks/${id}/deliveries`, { signal });
  },
};
