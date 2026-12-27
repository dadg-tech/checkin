export const HOME_RESERVE_DAYS = 90;

/** The horizon starts today and includes every day through the 90th day. */
export function homeReserveUntil(today: string): string {
  const date = new Date(today + "T00:00:00Z");
  date.setUTCDate(date.getUTCDate() + HOME_RESERVE_DAYS - 1);
  return date.toISOString().slice(0, 10);
}
