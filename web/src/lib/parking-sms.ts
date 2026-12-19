import { t } from "./i18n.ts";
import type { ParkingCityCode } from "@shared/types";

export const parkingCities = {
  msk: { label: t("parking-sms.moscow7757"), phone: "7757", prefix: "", suffix: "" },
  spb: { label: t("parking-sms.stPetersburg3065"), phone: "3065", prefix: "", suffix: "*B" },
  kzn: { label: t("parking-sms.kazan3116"), phone: "3116", prefix: "Р16*", suffix: "" },
  "": { label: t("parking-sms.custom"), phone: "", prefix: "", suffix: "" },
} satisfies Record<ParkingCityCode, { label: string; phone: string; prefix: string; suffix: string }>;

export type ParkingSmsAction = "start" | "extend" | "stop";

export function normalizeParkingPlate(plate: string) {
  return plate.replace(/\s+/gu, "").toUpperCase();
}

export function buildParkingSms(city: ParkingCityCode, action: ParkingSmsAction, zone: string, plate: string, hours: number) {
  const { phone, prefix, suffix } = parkingCities[city];
  if (!phone) return { phone, body: "" };
  if (action === "stop") return { phone, body: city === "spb" ? "S" : prefix + "С" };
  if (action === "extend") {
    const body = city === "spb" ? `X*${hours}*0` : city === "kzn" ? `Р16*Х*${hours}` : `Х${hours}`;
    return { phone, body };
  }
  const normalizedPlate = normalizeParkingPlate(plate);
  const body = zone.trim() && normalizedPlate ? `${prefix}${zone.trim()}*${normalizedPlate}*${hours}${suffix}` : "";
  return { phone, body };
}

export function cleanSmsPhone(phone: string) {
  return phone.trim().replace(/[^\d+]/g, "").replace(/(?!^)\+/g, "");
}

export function buildSmsHref(phone: string, body: string) {
  return `sms:${cleanSmsPhone(phone)}?body=${encodeURIComponent(body)}`;
}

type ShareOptions = {
  phone?: string;
  body?: string;
  carName?: string;
  spot?: string;
  timer?: string;
  mapUrl?: string;
};

export function buildMessengerShareText({ phone, body, carName, spot, timer, mapUrl }: ShareOptions) {
  return [
    carName && t("parking-sms.parkingCarName", { carName: carName }),
    spot,
    timer,
    mapUrl,
    phone && body && t("parking-sms.smsToPhoneBody", { phone: phone, body: body }),
  ].filter(Boolean).join("\n");
}

export function buildTelegramShareUrl(text: string, shareUrl = typeof window !== "undefined" ? window.location.origin : "") {
  return `https://t.me/share/url?url=${encodeURIComponent(shareUrl)}&text=${encodeURIComponent(text)}`;
}

export function buildParkingMapLinks(lat: number, lon: number) {
  return {
    yandex: `https://yandex.ru/maps/?pt=${lon},${lat}&z=17&l=map`,
    twoGis: `https://2gis.ru/geo/${lon},${lat}`,
  };
}

type ParkingTime = string | number | Date;
const milliseconds = (time: ParkingTime) => typeof time === "number" ? time : new Date(time).getTime();

export function estimateParkingCostKopecks(startedAt: ParkingTime, nowOrExpiresAt: ParkingTime, hourlyRateKopecks: number) {
  const elapsed = milliseconds(nowOrExpiresAt) - milliseconds(startedAt);
  if (!(elapsed > 0 && hourlyRateKopecks > 0)) return 0;
  return Math.ceil(elapsed * hourlyRateKopecks / 360_000_000) * 100;
}

function formatClock(seconds: number) {
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor(seconds / 60) % 60;
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${hours ? `${hours}:` : ""}${pad(minutes)}:${pad(seconds % 60)}`;
}

export function formatParkingCountdown(expiresAt: ParkingTime, nowMs: number) {
  const remainingMs = Math.max(0, milliseconds(expiresAt) - nowMs || 0);
  return {
    remainingMs,
    label: formatClock(Math.ceil(remainingMs / 1000)),
    isWarning: remainingMs <= 600_000,
    isExpired: remainingMs === 0,
  };
}

export function formatParkingElapsed(startedAt: ParkingTime, nowMs: number) {
  return formatClock(Math.floor(Math.max(0, nowMs - milliseconds(startedAt) || 0) / 1000));
}
