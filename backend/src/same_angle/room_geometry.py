from importlib import import_module
from logging import getLogger
from typing import Any, Literal, NamedTuple

from PIL import Image

from same_angle.floor_depth import _estimate
from same_angle.room_semantics import FLOOR, RUG, WALL, room_labels, visible_wall_mask

logger = getLogger(__name__)

type Vec2 = tuple[float, float]
type Edge = tuple[Vec2, Vec2]
type SurfaceKind = Literal["floor", "wall"]


class Plane(NamedTuple):
    kind: SurfaceKind
    normal: Any
    offset: float
    indices: Any


def analyze_room(photo: Image.Image, checkpoint: str) -> dict[str, Any]:
    working = photo.convert("RGB")
    working.thumbnail((768, 768))
    estimate = _estimate(working, checkpoint)
    height, width = estimate["depth"].shape
    try:
        labels = room_labels(working, (width, height), checkpoint)
    except Exception:
        # Semantic labels can refine the estimate, but depth does not depend on them.
        logger.exception("Room labels are unavailable")
        labels = None
    geometry = geometry_from_depth(estimate, labels)
    if labels is not None:
        geometry["visibleWallMask"] = visible_wall_mask(labels)
    preview = _depth_preview(estimate)
    if preview:
        geometry["depthPreview"] = preview
    return geometry


def _depth_preview(estimate: dict[str, Any]) -> dict[str, Any] | None:
    from math import isfinite

    depth = estimate["depth"]
    height, width = depth.shape
    scale = min(1.0, 64 / max(height, width))
    cols, rows = max(2, round(width * scale)), max(2, round(height * scale))
    samples = []
    for row in range(rows):
        y = round(row * (height - 1) / (rows - 1))
        for col in range(cols):
            x = round(col * (width - 1) / (cols - 1))
            z = float(depth[y, x])
            samples.append(
                round(z, 4) if estimate["mask"][y, x] and isfinite(z) and z > 0 else 0
            )
    if sum(z > 0 for z in samples) < 4:
        return None
    k = estimate["intrinsics"]
    return {
        "cols": cols,
        "rows": rows,
        "depths": samples,
        "camera": [float(k[0, 0]), float(k[1, 1]), float(k[0, 2]), float(k[1, 2])],
    }


def _fit_plane(
    np: Any,
    points: Any,
    normals: Any,
    seeds: Any,
    eligible: Any,
    tolerance: float,
    minimum: int,
    kind: SurfaceKind,
) -> Plane | None:
    if len(seeds) < minimum:
        return None

    rng = np.random.default_rng(45)
    proposals = rng.choice(seeds, min(len(seeds), 180), replace=False)
    candidates = points[eligible]
    directions = normals[eligible]
    best = None
    best_count = minimum - 1

    for index in proposals:
        normal = normals[index]
        offset = float(points[index] @ normal)
        near = np.abs(candidates @ normal - offset) <= tolerance
        aligned = np.abs(directions @ normal) >= 0.93
        support = near & aligned
        count = int(support.sum())
        if count > best_count:
            best_count = count
            best = Plane(kind, normal, offset, eligible[support])
    if best is None:
        return None

    # Refine the normal using the observed support, keeping the fitted direction.
    supported = points[best.indices]
    center = supported.mean(axis=0)
    _, _, axes = np.linalg.svd(supported - center, full_matrices=False)
    refined = axes[-1]
    if abs(refined @ best.normal) >= 0.94:
        return Plane(kind, refined, float(center @ refined), best.indices)
    return best


def _hull(points: Any) -> list[Vec2]:
    def turn(a: Vec2, b: Vec2, c: Vec2) -> float:
        return (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0])

    unique = sorted({(float(x), float(y)) for x, y in points})
    lower: list[Vec2] = []
    upper: list[Vec2] = []
    for sequence, chain in ((unique, lower), (reversed(unique), upper)):
        for point in sequence:
            while len(chain) > 1 and turn(chain[-2], chain[-1], point) <= 0:
                chain.pop()
            chain.append(point)
    return lower[:-1] + upper[:-1]


def _surface(np: Any, plane: Plane, pixels: Any, inverse: Any) -> dict[str, Any] | None:
    outline = _hull(pixels[plane.indices])
    if len(outline) < 3:
        return None
    rays = np.column_stack((outline, np.ones(len(outline)))) @ inverse.T
    denom = rays @ plane.normal
    if (np.abs(denom) < 1e-5).any():
        return None
    depth = plane.offset / denom
    if (depth <= 0).any():
        return None
    vertices = rays * depth[:, None]
    return {
        "kind": plane.kind,
        "outline": outline,
        "vertices": np.round(vertices, 4).tolist(),
    }


def _frame_segment(line: Any) -> list[Vec2]:
    a, b, c = (float(value) for value in line)
    candidates: list[Vec2] = []
    if abs(a) > 1e-8:
        candidates.extend(((-b * y - c) / a, y) for y in (0.0, 1.0))
    if abs(b) > 1e-8:
        candidates.extend((x, (-a * x - c) / b) for x in (0.0, 1.0))
    return list(
        dict.fromkeys((x, y) for x, y in candidates if 0 <= x <= 1 and 0 <= y <= 1)
    )


def _line_support(
    np: Any, pixels: Any, start: Any, axis: Any, positions: Any, radius: float
) -> tuple[Any, Any]:
    relative = pixels - start
    across = relative @ np.array([-axis[1], axis[0]])
    along = relative @ axis

    def on_side(sign: int) -> Any:
        positions_on_side = along[(across * sign > 0) & (across * sign < radius)]
        return (np.abs(positions_on_side[:, None] - positions) < radius * 0.65).sum(
            axis=0
        ) >= 2

    return on_side(1), on_side(-1)


def _seam(
    np: Any, first: Plane, second: Plane, pixels: Any, inverse: Any
) -> Edge | None:
    if np.linalg.norm(np.cross(first.normal, second.normal)) < 0.65:
        return None

    line = inverse.T @ (first.normal * second.offset - second.normal * first.offset)
    bounds = _frame_segment(line)
    if len(bounds) != 2:
        return None
    start, end = np.array(bounds)
    length = float(np.linalg.norm(end - start))
    if length < 0.038:
        return None
    axis = (end - start) / length
    positions = np.linspace(0, length, max(10, round(length * 220)))
    samples = start + positions[:, None] * axis

    # Keep only the longest visible segment supported by different planes on opposite
    # sides. A valid 3D intersection may otherwise project through foreground furniture.
    radius = 0.021
    first_left, first_right = _line_support(
        np, pixels[first.indices], start, axis, positions, radius
    )
    second_left, second_right = _line_support(
        np, pixels[second.indices], start, axis, positions, radius
    )
    rays = np.column_stack((samples, np.ones(len(samples)))) @ inverse.T
    in_front = ((rays @ first.normal) * first.offset > 0) & (
        (rays @ second.normal) * second.offset > 0
    )
    supported = in_front & ((first_left & second_right) | (first_right & second_left))
    runs = np.flatnonzero(np.diff(np.r_[False, supported, False])).reshape(-1, 2)
    if not len(runs):
        return None

    first_index, stop = max(runs, key=lambda run: run[1] - run[0])
    if positions[stop - 1] - positions[first_index] < 0.038:
        return None
    (x1, y1), (x2, y2) = samples[[first_index, stop - 1]]
    return ((float(x1), float(y1)), (float(x2), float(y2)))


def _same_plane(first: Plane, second: Plane, scale: float) -> bool:
    orientation = float(first.normal @ second.normal)
    if abs(orientation) < 0.91:
        return False
    signed_offset = second.offset if orientation > 0 else -second.offset
    return abs(first.offset - signed_offset) < scale * 0.27


def _visible_contours(
    cv: Any,
    np: Any,
    plane: Plane,
    valid: Any,
    stride: int,
    width: int,
    height: int,
) -> list[list[Vec2]]:
    support = np.zeros(valid.shape, dtype=np.uint8)
    support.flat[np.flatnonzero(valid)[plane.indices]] = 255
    # Seal small gaps in the sampled normals without bridging furniture-sized gaps.
    kernel = np.ones((3, 3), dtype=np.uint8)
    support = cv.morphologyEx(support, cv.MORPH_CLOSE, kernel)
    contours, _ = cv.findContours(support, cv.RETR_LIST, cv.CHAIN_APPROX_SIMPLE)
    result: list[list[Vec2]] = []
    for contour in sorted(contours, key=cv.contourArea, reverse=True)[:12]:
        if cv.contourArea(contour) < 8:
            continue
        ring = cv.approxPolyDP(contour, 0.62, True).reshape(-1, 2)
        if 3 <= len(ring) <= 256:
            result.append(
                [
                    ((int(x) * stride + 0.5) / width, (int(y) * stride + 0.5) / height)
                    for x, y in ring
                ]
            )
    return result


def geometry_from_depth(estimate: dict[str, Any], labels: Any = None) -> dict[str, Any]:
    np = import_module("numpy")
    try:
        cv = import_module("cv2")
    except ImportError:
        cv = None
    depth = estimate["depth"]
    height, width = depth.shape
    stride = max(1, max(height, width) // 112)
    y, x = np.mgrid[0:height:stride, 0:width:stride]
    values = depth[y, x]
    normals = estimate["normal"][y, x]
    valid = (
        estimate["mask"][y, x]
        & np.isfinite(values)
        & (values > 0)
        & np.isfinite(normals).all(axis=-1)
    )
    empty: dict[str, Any] = {"surfaces": [], "edges": []}
    if valid.sum() < 100:
        return empty

    intrinsics = estimate["intrinsics"]
    inverse = np.linalg.inv(intrinsics)
    pixels = np.column_stack(((x[valid] + 0.5) / width, (y[valid] + 0.5) / height))
    depths = values[valid]
    points = (np.column_stack((pixels, np.ones(len(pixels)))) @ inverse.T) * depths[
        :, None
    ]
    directions = normals[valid]
    length = np.linalg.norm(directions, axis=1)
    directions = directions / np.maximum(length[:, None], 1e-5)
    depth_scale = float(np.median(depths))
    tolerance = depth_scale * 0.035
    minimum = max(28, round(len(points) * 0.022))

    downward = (np.abs(directions[:, 1]) > 0.64) & (points[:, 1] > depth_scale * 0.08)
    sampled_labels = labels[y, x][valid] if labels is not None else None
    if sampled_labels is not None:
        downward &= (sampled_labels == FLOOR) | (sampled_labels == RUG)
    eligible_floor = np.flatnonzero(downward & (pixels[:, 1] > 0.43))
    floor = None
    # Prefer a supported plane reaching the bottom of the frame. A nearer horizontal
    # surface, such as a tabletop, can otherwise have more samples than the floor.
    for lower_band in (0.96, 0.67):
        floor = _fit_plane(
            np,
            points,
            directions,
            np.flatnonzero(downward & (pixels[:, 1] > lower_band)),
            eligible_floor,
            tolerance,
            minimum,
            "floor",
        )
        if floor is not None:
            break
    planes = [floor] if floor else []
    up = floor.normal if floor else np.array([0.0, 1.0, 0.0])
    wall_pixels = (np.abs(directions @ up) < 0.36) & (pixels[:, 1] < 0.88)
    if sampled_labels is not None:
        wall_pixels &= sampled_labels == WALL
    for _ in range(3):
        eligible = np.flatnonzero(wall_pixels)
        seeds = np.flatnonzero(wall_pixels & (pixels[:, 1] < 0.56))
        wall = _fit_plane(
            np, points, directions, seeds, eligible, tolerance, minimum, "wall"
        )
        if wall is None:
            break
        wall_pixels[wall.indices] = False
        if not any(_same_plane(wall, other, depth_scale) for other in planes):
            planes.append(wall)

    # Near the edge of the camera frame, a wall may be too narrow for the global fit.
    # Only keep a small candidate when it has a substantial, supported join to the floor.
    if floor and 2 <= len(planes) < 4:
        for border in (pixels[:, 0] < 0.065, pixels[:, 0] > 0.935):
            eligible = wall_pixels & border & (pixels[:, 1] > 0.44)
            seeds = eligible & (pixels[:, 1] < 0.8)
            side = _fit_plane(
                np,
                points,
                directions,
                np.flatnonzero(seeds),
                np.flatnonzero(eligible),
                depth_scale * 0.025,
                max(28, round(len(points) * 0.008)),
                "wall",
            )
            if side is None or any(
                _same_plane(side, other, depth_scale) for other in planes
            ):
                continue
            edge = _seam(np, floor, side, pixels, inverse)
            if edge and abs(edge[1][1] - edge[0][1]) >= 0.18:
                planes.append(side)
                if len(planes) == 4:
                    break

    surfaces = []
    observed = []
    for plane in planes:
        surface = _surface(np, plane, pixels, inverse)
        if surface is not None:
            if cv is not None:
                surface["contours"] = _visible_contours(
                    cv, np, plane, valid, stride, width, height
                )
            surfaces.append(surface)
            observed.append(plane)
    edges = [
        edge
        for number, plane in enumerate(observed)
        for other in observed[:number]
        if (edge := _seam(np, plane, other, pixels, inverse)) is not None
    ]
    return {"surfaces": surfaces, "edges": edges}
