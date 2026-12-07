from collections.abc import Sequence
from dataclasses import dataclass
from itertools import combinations
from math import ceil, dist, floor
from typing import Literal

from PIL import Image, ImageDraw, ImageOps

type Point = tuple[float, float]
type Edge = tuple[Point, Point]

JOIN_TOLERANCE = 0.008


@dataclass(frozen=True)
class GuideStroke:
    number: int
    kind: Literal["fixed", "direction"]
    edge: Edge


@dataclass(frozen=True)
class ArchitectureGuard:
    kind: Literal["inside_corner", "fixed_outline"]
    vertex: Point
    strokes: tuple[GuideStroke, ...]

    @property
    def label(self) -> str:
        return "Plane junction" if self.kind == "inside_corner" else "Fixed outline"


def _far_endpoint(edge: Edge, vertex: Point) -> Point | None:
    near, far = sorted(edge, key=lambda point: dist(point, vertex))
    return far if dist(near, vertex) <= JOIN_TOLERANCE else None


def find_architecture_guards(
    strokes: Sequence[GuideStroke],
) -> tuple[ArchitectureGuard, ...]:
    fixed = [stroke for stroke in strokes if stroke.kind == "fixed"]
    directions = [stroke for stroke in strokes if stroke.kind == "direction"]
    guards: list[ArchitectureGuard] = []
    for edge in fixed:
        top, bottom = sorted(edge.edge, key=lambda point: point[1])
        if bottom[1] - top[1] < max(0.035, 1.5 * abs(bottom[0] - top[0])):
            continue

        arms = [
            (stroke, far)
            for stroke in directions
            if (far := _far_endpoint(stroke.edge, bottom)) is not None
        ]
        for (a, pa), (b, pb) in combinations(arms, 2):
            dx_a, dx_b = pa[0] - bottom[0], pb[0] - bottom[0]
            if min(abs(dx_a), abs(dx_b)) < 0.035 or dx_a * dx_b > 0:
                continue
            slope_a = (pa[1] - bottom[1]) / dx_a
            slope_b = (pb[1] - bottom[1]) / dx_b
            if abs(slope_a - slope_b) >= 0.08:
                guards.append(ArchitectureGuard("inside_corner", bottom, (edge, a, b)))
                break

    corner_edges = {guard.strokes[0].number for guard in guards}
    for a, b in combinations(fixed, 2):
        if a.number in corner_edges or b.number in corner_edges:
            continue
        for vertex, far_a in (a.edge, a.edge[::-1]):
            far_b = _far_endpoint(b.edge, vertex)
            if far_b is None:
                continue
            vectors = [
                (abs(x - vertex[0]), abs(y - vertex[1])) for x, y in (far_a, far_b)
            ]
            if any(dx >= max(0.035, dy * 1.25) for dx, dy in vectors) and any(
                dy >= max(0.035, dx * 1.25) for dx, dy in vectors
            ):
                guards.append(ArchitectureGuard("fixed_outline", vertex, (a, b)))
                break
    return tuple(guards[:3])


def guard_instructions(guards: Sequence[ArchitectureGuard]) -> str:
    lines = []
    for index, guard in enumerate(guards, 1):
        ids = ", ".join(str(stroke.number) for stroke in guard.strokes)
        x, y = guard.vertex
        constraint = (
            "Where the original has two wall planes, keep them visibly meeting along the fixed "
            "line, with a change of direction and lighting on each side. If the surface guides "
            "follow a backsplash or worktop, preserve its turn at the shared vertex. Use guide "
            "directions for new furniture without adding fixtures that the brief does not call for."
            if guard.kind == "inside_corner"
            else "Preserve both visible edges and their joint at the original position and slope. "
            "Where these edges bound an opening, follow the actual aperture and keep the original "
            "view through it. Keep the two edges connected without shifting to a trim line."
        )
        lines.append(
            f"{index}. {guard.label}, guides {ids}, vertex ({x:.1%}, {y:.1%}). {constraint}"
        )
    return "\n".join(lines)


def _crop_bounds(
    guard: ArchitectureGuard, size: tuple[int, int]
) -> tuple[int, int, int, int]:
    xs, ys = zip(
        *(point for stroke in guard.strokes for point in stroke.edge), strict=True
    )
    width, height = size
    pad_x = max(0.035, 0.20 * (max(xs) - min(xs)))
    pad_y = max(0.03, 0.14 * (max(ys) - min(ys)))
    return (
        max(0, floor((min(xs) - pad_x) * width)),
        max(0, floor((min(ys) - pad_y) * height)),
        min(width, ceil((max(xs) + pad_x) * width)),
        min(height, ceil((max(ys) + pad_y) * height)),
    )


def architecture_reference(
    original: Image.Image,
    guards: Sequence[ArchitectureGuard],
    candidate: Image.Image | None = None,
) -> Image.Image:
    # Each row shows the same source region at the same scale in both columns.
    column_width, row_height = 576, 358
    sheet = Image.new("RGB", (column_width * 2, row_height * len(guards)), "#eeeae2")
    labels = ImageDraw.Draw(sheet)
    for index, guard in enumerate(guards):
        bounds = _crop_bounds(guard, original.size)
        tile = ImageOps.contain(
            original.crop(bounds).convert("RGB"),
            (column_width - 16, row_height - 40),
            Image.Resampling.LANCZOS,
        )
        left, top, right, bottom = bounds
        row_y = index * row_height
        x_offset = (column_width - tile.width) // 2
        y_offset = row_y + 34
        sheet.paste(tile, (x_offset, y_offset))

        if candidate is not None:
            detail = (
                candidate.crop(bounds)
                .convert("RGB")
                .resize(tile.size, Image.Resampling.LANCZOS)
            )
        else:
            detail = tile.copy()
            drawing = ImageDraw.Draw(detail)
            for stroke in guard.strokes:
                points = [
                    (
                        round(
                            (x * original.width - left) * tile.width / (right - left)
                        ),
                        round(
                            (y * original.height - top) * tile.height / (bottom - top)
                        ),
                    )
                    for x, y in stroke.edge
                ]
                color = "#38cef1" if stroke.kind == "fixed" else "#ffbc32"
                drawing.line(points, fill="#21231c", width=4)
                drawing.line(points, fill=color, width=2)
        sheet.paste(detail, (column_width + x_offset, y_offset))

        right_label = "candidate" if candidate is not None else "same crop with guides"
        for col, label in enumerate(("original", right_label)):
            labels.text(
                (col * column_width + 10, row_y + 6),
                f"{index + 1}  {guard.label}  |  {label}",
                fill="#242720",
                font_size=20,
            )
    return sheet
