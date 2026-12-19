import { expect, type APIRequestContext } from "@playwright/test";
import type { SessionResponse } from "../../../shared/types.ts";

export async function loginWithCar(request: APIRequestContext, telegramId: number) {
  const response = await request.post("/api/v1/auth/dev-login", { data: { telegramId } });
  await expect(response).toBeOK();
  const { cars }: SessionResponse = await response.json();
  const car = cars?.find((option) => option.archivedAt === null);
  if (!car) throw new Error("Expected an active car after dev login");
  return `/api/v1/cars/${car.id}`;
}
