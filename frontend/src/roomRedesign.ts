import type { RoomPhoto } from "./photo";
import { assertRenderResponse, readRenderedPng } from "./renderedPhoto";

type Point2 = [number, number];
type Point3 = [number, number, number];
export type EditRegion = [left: number, top: number, right: number, bottom: number];
export type RoomEdge = [Point2, Point2];
export type RoomGuide =
  | { kind: "fixed" | "direction"; edge: RoomEdge }
  | { kind: "clearance"; region: EditRegion };
export type GuideKind = RoomGuide["kind"];
export const maxRoomGuides = 12;
export type RoomSurface = {
  kind: "floor" | "wall";
  vertices: Point3[];
  outline?: Point2[];
  contours?: Point2[][];
};
export type DepthPreview = {
  cols: number;
  rows: number;
  depths: number[];
  camera: [number, number, number, number];
};
export type RoomGeometry = {
  surfaces: RoomSurface[];
  edges: RoomEdge[];
  depthPreview?: DepthPreview;
  visibleWallMask?: string | null;
};

function isDepthPreview(value: unknown): boolean {
  if (!value || typeof value !== "object") return false;
  const { cols, rows, depths, camera } = value as Partial<DepthPreview>;
  const dimension = (n: unknown): n is number =>
    typeof n === "number" && Number.isInteger(n) && n >= 2 && n <= 64;
  return (
    dimension(cols) &&
    dimension(rows) &&
    Array.isArray(depths) &&
    depths.length === cols * rows &&
    depths.every((z) => Number.isFinite(z) && z >= 0) &&
    camera !== undefined &&
    isCoordinates(camera, 4, false) &&
    camera[0] > 0 &&
    camera[1] > 0
  );
}
export const furniturePlans = {
  preserve: "Keep as is",
  keep: "Update finishes",
  replace: "Replace pieces",
  rearrange: "Rearrange pieces",
  refurnish: "Replace and move",
} as const;
export const furnitureHelp = {
  preserve: "Keep the same pieces, materials and positions. Change the room around them.",
  keep: "Keep the frames and layout. Update the upholstery, finishes and hardware.",
  replace:
    "Choose different models for the major pieces. Keep their functions and approximate positions.",
  rearrange: "Move or rotate the pieces you own to create a different floor plan.",
  refurnish: "Choose different models and plan new positions around the way you use the room.",
} as const;
export type FurniturePlan = keyof typeof furniturePlans;
export type RoomProvider = "codex" | "openai";

const codexRenderPhases = [
  "preparing",
  "planning",
  "generating",
  "reviewing",
  "retrying",
  "reviewing_retry",
  "finishing",
] as const;
export type CodexRenderPhase = (typeof codexRenderPhases)[number];

async function photoForm(photo: RoomPhoto, signal: AbortSignal, revision?: Blob) {
  const form = new FormData();
  if (revision) {
    form.set("photo", revision, "design.png");
    return form;
  }

  const response = await fetch(photo.url, { signal });
  if (!response.ok) throw new Error("The room photo could not be read.");
  form.set("photo", await response.blob(), "room");
  return form;
}

export async function readRoomGeometry(photo: RoomPhoto, signal: AbortSignal) {
  const response = await fetch("/api/room-analysis", {
    method: "POST",
    body: await photoForm(photo, signal),
    signal,
  });
  await assertRenderResponse(response);

  const geometry: unknown = await response.json();
  if (!isRoomGeometry(geometry)) {
    throw new Error("The room model did not return geometry.");
  }
  return geometry;
}

function isCoordinates(value: unknown, count: number, normalized: boolean): boolean {
  return (
    Array.isArray(value) &&
    value.length === count &&
    value.every(
      (point: unknown) =>
        typeof point === "number" &&
        Number.isFinite(point) &&
        (!normalized || (point >= 0 && point <= 1)),
    )
  );
}

function isOutline(value: unknown): boolean {
  return (
    Array.isArray(value) &&
    value.length >= 3 &&
    value.length <= 256 &&
    value.every((point: unknown) => isCoordinates(point, 2, true))
  );
}

export function isRoomGeometry(value: unknown): value is RoomGeometry {
  return (
    value !== null &&
    typeof value === "object" &&
    "surfaces" in value &&
    "edges" in value &&
    (!("depthPreview" in value) || isDepthPreview(value.depthPreview)) &&
    (!("visibleWallMask" in value) ||
      value.visibleWallMask === null ||
      (typeof value.visibleWallMask === "string" &&
        value.visibleWallMask.length <= 160000 &&
        /^iVBORw0KGgo[A-Za-z0-9+/]*={0,2}$/.test(value.visibleWallMask))) &&
    Array.isArray(value.surfaces) &&
    value.surfaces.length <= 4 &&
    value.surfaces.every(
      (surface: unknown) =>
        surface !== null &&
        typeof surface === "object" &&
        "kind" in surface &&
        (surface.kind === "floor" || surface.kind === "wall") &&
        "vertices" in surface &&
        Array.isArray(surface.vertices) &&
        surface.vertices.length >= 3 &&
        surface.vertices.length <= 256 &&
        surface.vertices.every((point: unknown) => isCoordinates(point, 3, false)) &&
        (!("outline" in surface) || isOutline(surface.outline)) &&
        (!("contours" in surface) ||
          (Array.isArray(surface.contours) &&
            surface.contours.length <= 12 &&
            surface.contours.every(isOutline))),
    ) &&
    Array.isArray(value.edges) &&
    value.edges.length <= 6 &&
    value.edges.every(
      (edge: unknown) =>
        Array.isArray(edge) &&
        edge.length === 2 &&
        edge.every((point: unknown) => isCoordinates(point, 2, true)),
    )
  );
}

function watchCodexProgress(
  generationId: string,
  signal: AbortSignal,
  onProgress: (phase: CodexRenderPhase) => void,
) {
  let timer: number | undefined;
  async function poll() {
    try {
      const response = await fetch("/api/room-redesign/progress/" + generationId, {
        signal: AbortSignal.any([signal, AbortSignal.timeout(3000)]),
      });
      if (response.status === 404 || response.status === 405) return;
      if (response.status === 200) {
        const { phase } = (await response.json()) as { phase?: unknown };
        const confirmed = codexRenderPhases.find((value) => value === phase);
        if (confirmed && !signal.aborted) onProgress(confirmed);
      }
    } catch {
      // The result request can still finish if a status poll fails.
    }
    if (!signal.aborted) timer = window.setTimeout(poll, 1000);
  }
  signal.addEventListener("abort", () => window.clearTimeout(timer), { once: true });
  void poll();
}

export async function redesignRoom(
  photo: RoomPhoto,
  prompt: string,
  provider: RoomProvider,
  edges: RoomEdge[],
  signal: AbortSignal,
  options: {
    furniture?: FurniturePlan;
    guides?: RoomGuide[];
    requirements: string[];
    revision?: { image: Blob; region?: EditRegion };
    onRequest: () => void;
    onProgress: (phase: CodexRenderPhase) => void;
  },
) {
  const { revision, onRequest } = options;
  const form = await photoForm(photo, signal, revision?.image);
  form.set("provider", provider);
  form.set(
    "plan",
    JSON.stringify({
      prompt,
      edges,
      requirements: options.requirements,
      guides: revision ? undefined : options.guides,
      furniture: options.furniture,
      refining: Boolean(revision),
      region: revision?.region,
    }),
  );
  signal.throwIfAborted();
  const generationId = provider === "codex" ? crypto.randomUUID() : undefined;
  const progress = new AbortController();
  if (generationId) form.set("generation_id", generationId);
  onRequest();
  try {
    const render = fetch("/api/room-redesign", { method: "POST", body: form, signal });
    if (generationId) {
      watchCodexProgress(
        generationId,
        AbortSignal.any([signal, progress.signal]),
        options.onProgress,
      );
    }
    const response = await render;
    const image = await readRenderedPng(response);
    const review = response.headers.get("X-Same-Angle-Review");
    const reviewNotes: string[] | undefined = review ? JSON.parse(review) : undefined;
    return { image, reviewNotes };
  } finally {
    progress.abort();
  }
}
