import type { RoomEdge, RoomGuide } from "./roomRedesign";

export function alignConnectedGuides(
  guides: RoomGuide[],
  index: number,
  aligned: RoomEdge,
): RoomGuide[] {
  const selected = guides[index];
  if (!selected || selected.kind === "clearance") return guides;
  const original = selected.edge;
  function move(point: RoomEdge[number]) {
    const endpoint = original.findIndex(([x, y]) => x === point[0] && y === point[1]);
    return endpoint < 0 ? point : aligned[endpoint];
  }
  // Snapping stores equal coordinates, not shared references after reopening a project.
  const updated = guides.map<RoomGuide>((guide) =>
    guide.kind === "clearance"
      ? guide
      : {
          ...guide,
          edge: [move(guide.edge[0]), move(guide.edge[1])],
        },
  );
  const collapsed = updated.some(
    (guide) =>
      guide.kind !== "clearance" &&
      guide.edge[0][0] === guide.edge[1][0] &&
      guide.edge[0][1] === guide.edge[1][1],
  );
  return collapsed ? guides : updated;
}

function overlapsEstimate(estimate: RoomEdge, line: RoomEdge) {
  const [[x, y], [endX, endY]] = line;
  const dx = endX - x,
    dy = endY - y,
    length = Math.hypot(dx, dy);
  if (!length) return false;
  const [[a, b], [c, d]] = estimate;
  const span = Math.hypot(c - a, d - b);
  if (!span || Math.abs(dx * (d - b) - dy * (c - a)) > 0.15 * length * span) return false;
  // Compare separation at the midpoint of the shared span in normalized photo coordinates.
  const positions = estimate.map(([u, v]) => ((u - x) * dx + (v - y) * dy) / length);
  const start = Math.max(0, Math.min(...positions));
  const end = Math.min(length, Math.max(...positions));
  if (end <= start) return false;
  const t = ((start + end) / 2 - positions[0]) / (positions[1] - positions[0]);
  return Math.abs((a + t * (c - a) - x) * dy - (b + t * (d - b) - y) * dx) < 0.025 * length;
}

export function remainingEstimates(edges: RoomEdge[], guides: RoomGuide[]) {
  return edges.filter(
    (edge) =>
      !guides.some((guide) => guide.kind !== "clearance" && overlapsEstimate(edge, guide.edge)),
  );
}
