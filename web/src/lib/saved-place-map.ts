import { clubMap, mapHeight, mapWidth } from "./club-map.ts";
import { roundSavedPlaceCoordinate } from "./saved-places.ts";

export { mapHeight, mapWidth };

export interface PlacePoint {
  latitude: number;
  longitude: number;
}

export interface PlaceMapFrame {
  width: number;
  height: number;
  zoom: number;
  size: number;
  left: number;
  top: number;
  tiles: { url: string; left: number; top: number }[];
}

export const placeTileSize = 256;
export const minPlaceMapZoom = 9;
export const maxPlaceMapZoom = 17;
export const defaultPlaceMapCenter: PlacePoint = { latitude: 55.7558, longitude: 37.6173 };

function clampLatitude(latitude: number) {
  return Math.max(-85, Math.min(85, latitude));
}

function clampLongitude(longitude: number) {
  return Math.max(-180, Math.min(180, longitude));
}

function projectPoint({ latitude, longitude }: PlacePoint) {
  const phi = clampLatitude(latitude) * Math.PI / 180;
  return { x: (clampLongitude(longitude) + 180) / 360, y: (1 - Math.asinh(Math.tan(phi)) / Math.PI) / 2 };
}

export function savedPlacesMap(points: readonly PlacePoint[], focus?: PlacePoint) {
  if (!points.length) return { pins: [], tiles: [] };
  const visible = points.map(point => ({ latitude: clampLatitude(point.latitude), longitude: clampLongitude(point.longitude) }));
  const target = focus ? { latitude: clampLatitude(focus.latitude), longitude: clampLongitude(focus.longitude) } : undefined;
  return clubMap(visible, target);
}

export function placeMapFrame(center: PlacePoint, zoom = 14, width = mapWidth, height = mapHeight): PlaceMapFrame {
  const safeZoom = Math.max(minPlaceMapZoom, Math.min(maxPlaceMapZoom, Math.round(zoom)));
  const projected = projectPoint(center);
  const size = placeTileSize * 2 ** safeZoom;
  const left = size * projected.x - width / 2;
  const top = size * projected.y - height / 2;
  const tiles: PlaceMapFrame["tiles"] = [];
  for (let col = Math.max(0, Math.floor(left / placeTileSize)); col * placeTileSize < Math.min(size, left + width); col++) {
    for (let row = Math.max(0, Math.floor(top / placeTileSize)); row * placeTileSize < Math.min(size, top + height); row++) {
      tiles.push({
        url: `https://tile.openstreetmap.org/${safeZoom}/${col}/${row}.png`,
        left: col * placeTileSize - left,
        top: row * placeTileSize - top,
      });
    }
  }
  return { width, height, zoom: safeZoom, size, left, top, tiles };
}

export function placeMapPixel(frame: PlaceMapFrame, point: PlacePoint) {
  const projected = projectPoint(point);
  return {
    left: projected.x * frame.size - frame.left,
    top: projected.y * frame.size - frame.top,
  };
}

export function placeMapLocation(frame: PlaceMapFrame, left: number, top: number): PlacePoint {
  const x = Math.max(0, Math.min(1, (frame.left + left) / frame.size));
  const y = Math.max(0, Math.min(1, (frame.top + top) / frame.size));
  const longitude = x * 360 - 180;
  const latitude = Math.atan(Math.sinh(Math.PI * (1 - 2 * y))) * 180 / Math.PI;
  return {
    latitude: roundSavedPlaceCoordinate(latitude),
    longitude: roundSavedPlaceCoordinate(longitude),
  };
}

export type PlaceMapDirection = "up" | "down" | "left" | "right";

export function movePlaceMapPoint(
  frame: PlaceMapFrame,
  point: PlacePoint | null,
  direction: PlaceMapDirection,
  step = 16,
): PlacePoint {
  const origin = point ?? placeMapLocation(frame, frame.width / 2, frame.height / 2);
  const pixel = placeMapPixel(frame, origin);
  const delta = {
    up: { left: 0, top: -step },
    down: { left: 0, top: step },
    left: { left: -step, top: 0 },
    right: { left: step, top: 0 },
  }[direction];
  return placeMapLocation(frame, pixel.left + delta.left, pixel.top + delta.top);
}
