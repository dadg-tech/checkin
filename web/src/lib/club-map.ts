import type { ClubService } from "@shared/types";

// Web Mercator, normalized to one world. The server limits latitude to ±85°.
function project({ latitude, longitude }: ClubService["location"]) {
  const phi = latitude * Math.PI / 180;
  return { x: (longitude + 180) / 360, y: (1 - Math.asinh(Math.tan(phi)) / Math.PI) / 2 };
}

export const mapWidth = 340;
export const mapHeight = 240;
const tileSize = 256;

// Fit all markers with room for their hit areas, or center the selected street.
export function clubMap(locations: ClubService["location"][], focus?: ClubService["location"]) {
  if (!locations.length) throw new Error("Cannot map an empty directory");
  const points = locations.map(project);
  const x = points.map(p => p.x);
  const y = points.map(p => p.y);
  const dx = Math.max(...x) - Math.min(...x);
  const dy = Math.max(...y) - Math.min(...y);
  const center = focus ? project(focus) : { x: Math.min(...x) + dx / 2, y: Math.min(...y) + dy / 2 };
  const zoom = focus ? 16 : Math.max(0, Math.min(14, Math.floor(Math.log2(
    Math.min((mapWidth - 68) / dx, (mapHeight - 80) / dy) / tileSize,
  ))));
  const size = tileSize * 2 ** zoom;
  const left = size * center.x - mapWidth / 2;
  const top = size * center.y - mapHeight / 2;
  const pins = points.map(p => ({ left: p.x * size - left, top: p.y * size - top }));
  const tiles = [];
  for (let col = Math.max(0, Math.floor(left / tileSize)); col * tileSize < Math.min(size, left + mapWidth); col++) {
    for (let row = Math.max(0, Math.floor(top / tileSize)); row * tileSize < Math.min(size, top + mapHeight); row++) {
      tiles.push({
        url: `https://tile.openstreetmap.org/${zoom}/${col}/${row}.png`,
        left: col * tileSize - left, top: row * tileSize - top,
      });
    }
  }
  return { pins, tiles };
}
