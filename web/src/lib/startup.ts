import { queryOptions } from "@tanstack/react-query";

// Cache only modules here. A warm import must never mount the garage or
// start vehicle requests before SessionGate has verified the current user.
export const garageScreen = queryOptions({
  queryKey: ["garage-screen"],
  queryFn: () => import("../App.tsx"),
  staleTime: Infinity,
  networkMode: "always",
  retry: false,
});
