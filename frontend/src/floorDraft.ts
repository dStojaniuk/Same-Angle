import { limitToPhoto, MAX_OUTLINE_POINTS, type PhotoSize, type Point } from "./outline";
import { projectFloor } from "./perspective";
import type { RoomSurface, RoomGeometry, DepthPreview } from "./roomRedesign";

export type FloorDraft = { outline: Point[]; corners: Point[] | null; edited?: boolean };

export function detectedFloorDraft(
  geometry: RoomGeometry,
  photo: PhotoSize,
): FloorDraft | undefined {
  const floor = geometry.surfaces.find((surface) => surface.kind === "floor");
  // A convex hull can hide occlusions, and the editor only accepts one visible contour.
  if (floor?.contours?.length !== 1) return;
  const [ring] = floor.contours;
  if (ring.length < 3) return;
  const count = Math.min(ring.length, MAX_OUTLINE_POINTS);
  const outline = Array.from({ length: count }, (_, i) => {
    const [x, y] = ring[Math.floor((i * ring.length) / count)];
    return limitToPhoto({ x: x * photo.width, y: y * photo.height }, photo);
  }).filter((point, i, points) => {
    const next = points[(i + 1) % points.length];
    return point.x !== next.x || point.y !== next.y;
  });
  if (outline.length < 3) return;
  return {
    outline,
    corners: geometry.depthPreview ? floorGrid(floor, ring, geometry.depthPreview, photo) : null,
  };
}

type Vector = [number, number, number];
function cross([ax, ay, az]: Vector, [bx, by, bz]: Vector): Vector {
  return [ay * bz - az * by, az * bx - ax * bz, ax * by - ay * bx];
}
function dot(a: Vector, b: Vector) {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}
function difference(a: Vector, b: Vector): Vector {
  return [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
}

// Project a square lying on the measured plane, with its front edge level in the photo.
function floorGrid(
  floor: RoomSurface,
  ring: [number, number][],
  preview: DepthPreview,
  photo: PhotoSize,
) {
  const [origin, ...others] = floor.vertices;
  let normal: Vector = [0, 0, 0];
  for (let i = 1; i < others.length; i++) {
    const candidate = cross(difference(others[i - 1], origin), difference(others[i], origin));
    if (dot(candidate, candidate) > dot(normal, normal)) normal = candidate;
  }
  if (Math.abs(normal[1]) < 1e-8) return null;
  const [fx, fy, cx, cy] = preview.camera;
  const ys = ring.map((p) => p[1]),
    low = Math.min(...ys),
    high = Math.max(...ys);
  // Pick a horizontal span inside the detected outline instead of its bounding box.
  const v = low + (high - low) * 0.68;
  const hits = ring
    .flatMap(([x, y], i) => {
      const [nx, ny] = ring[(i + 1) % ring.length];
      return y > v !== ny > v ? [x + ((nx - x) * (v - y)) / (ny - y)] : [];
    })
    .sort((a, b) => a - b);
  let left = 0,
    right = 0;
  for (let i = 0; i + 1 < hits.length; i += 2)
    if (hits[i + 1] - hits[i] > right - left) [left, right] = [hits[i], hits[i + 1]];
  if (right - left < 0.03) return null;
  const ray: Vector = [((left + right) / 2 - cx) / fx, (v - cy) / fy, 1];
  const z = dot(normal, origin) / dot(normal, ray);
  if (!Number.isFinite(z) || z <= 0) return null;
  const across: Vector = [1, -normal[0] / normal[1], 0];
  const away = cross(across, normal);
  const halfSize = Math.min((((right - left) * z) / fx) * 0.28, z * 0.19);
  for (const size of [halfSize, halfSize / 2, halfSize / 4]) {
    const square: Point[] = [];
    for (const [side, direction] of [
      [-1, 1],
      [1, 1],
      [1, -1],
      [-1, -1],
    ]) {
      const along = (side * size) / Math.hypot(...across);
      const back = (direction * Math.sign(away[2]) * size) / Math.hypot(...away);
      const depth = z + back * away[2];
      const u = cx + (fx * (ray[0] * z + along * across[0] + back * away[0])) / depth;
      const y = cy + (fy * (ray[1] * z + along * across[1] + back * away[1])) / depth;
      if (!(u >= 0 && u <= 1 && y >= 0 && y <= 1)) break;
      square.push(limitToPhoto({ x: u * photo.width, y: y * photo.height }, photo));
    }
    if (square.length === 4 && projectFloor(square)) return square;
  }
  return null;
}

export type DraftHistory = {
  draft: FloorDraft;
  past: FloorDraft[];
  future: FloorDraft[];
};

export type DraftAction = { type: "edit"; draft: FloorDraft } | { type: "undo" | "redo" };

export function startHistory(draft: FloorDraft): DraftHistory {
  return { draft, past: [], future: [] };
}

export function changeDraft(history: DraftHistory, action: DraftAction): DraftHistory {
  const { draft, past, future } = history;

  switch (action.type) {
    case "edit":
      if (action.draft.outline === draft.outline && action.draft.corners === draft.corners)
        return history;

      return { draft: { ...action.draft, edited: true }, past: [...past, draft], future: [] };
    case "undo": {
      const previous = past.at(-1);

      return previous
        ? {
            draft: { ...previous, edited: true },
            past: past.slice(0, -1),
            future: [draft, ...future],
          }
        : history;
    }
    case "redo": {
      const [next, ...remaining] = future;

      return next ? { draft: next, past: [...past, draft], future: remaining } : history;
    }
  }
}
