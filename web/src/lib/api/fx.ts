import { request } from "./http.ts";
import type { FXRateResponse } from "@shared/types";

export function getFXRate(params: { from: string; to: string; date: string }, signal?: AbortSignal): Promise<FXRateResponse> {
  const query = new URLSearchParams({ from: params.from, to: params.to, date: params.date });
  return request<FXRateResponse>(`/api/v1/fx/rate?${query}`, { signal });
}
