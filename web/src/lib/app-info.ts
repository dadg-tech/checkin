import { useQuery } from "@tanstack/react-query";
import type { AppInfoResponse } from "@shared/types";

export function useAppInfo() {
  return useQuery({
    queryKey: ["public-app-info"],
    queryFn: async ({ signal }): Promise<AppInfoResponse> => {
      const response = await fetch("/api/v1/info", { signal, credentials: "omit" });
      if (!response.ok) throw new Error("Не удалось загрузить информацию о приложении");
      return response.json();
    },
    staleTime: Infinity,
    retry: false,
  }).data;
}

