import type { SavedPlace, SavedPlaceHistoryResponse, SavedPlacesRequest, SavedPlacesResponse } from "@shared/types";
import { jsonRequest, request } from "./http.ts";

export function createCarPlacesApi(path: string) {
  return {
    getSavedPlaces(signal: AbortSignal): Promise<SavedPlacesResponse> {
      return request<SavedPlacesResponse>(`${path}/saved-places`, { signal });
    },

    getSavedPlaceHistory(signal: AbortSignal): Promise<SavedPlaceHistoryResponse> {
      return request<SavedPlaceHistoryResponse>(`${path}/saved-places/history`, { signal });
    },

    putSavedPlaces(places: SavedPlace[], basePlaces?: SavedPlace[]): Promise<SavedPlacesResponse> {
      const body: SavedPlacesRequest = { places, ...(basePlaces !== undefined ? { basePlaces } : {}) };
      return jsonRequest<SavedPlacesResponse>(`${path}/saved-places`, "PUT", body);
    },
  };
}
