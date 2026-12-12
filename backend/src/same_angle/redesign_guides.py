from math import hypot
from typing import Annotated, Literal

from PIL import Image, ImageDraw
from pydantic import BaseModel, Field

from same_angle.style import FurniturePlan

type Fraction = Annotated[float, Field(ge=0, le=1, allow_inf_nan=False)]
type ImagePoint = tuple[Fraction, Fraction]
type ImageRegion = tuple[Fraction, Fraction, Fraction, Fraction]


class PerspectiveEdge(BaseModel):
    kind: Literal["fixed", "direction"]
    edge: tuple[ImagePoint, ImagePoint]


class ClearanceGuide(BaseModel):
    kind: Literal["clearance"]
    region: ImageRegion


type PerspectiveGuide = Annotated[
    PerspectiveEdge | ClearanceGuide, Field(discriminator="kind")
]


class RedesignPlan(BaseModel):
    furniture: FurniturePlan | None = None
    requirements: Annotated[
        list[Annotated[str, Field(min_length=1, max_length=160)]], Field(max_length=12)
    ] = Field(default_factory=list)
    prompt: Annotated[str, Field(min_length=1, max_length=2000)]
    edges: Annotated[list[tuple[ImagePoint, ImagePoint]], Field(max_length=6)] = Field(
        default_factory=list
    )
    guides: Annotated[list[PerspectiveGuide], Field(max_length=12)] = Field(
        default_factory=list
    )
    refining: bool = False
    region: ImageRegion | None = None


def _overlaps_estimate(
    estimate: tuple[ImagePoint, ImagePoint], line: tuple[ImagePoint, ImagePoint]
) -> bool:
    # Match the studio preview in normalized photo coordinates, including reversed lines.
    (x, y), (end_x, end_y) = line
    dx, dy = end_x - x, end_y - y
    length = hypot(dx, dy)
    (a, b), (c, d) = estimate
    span = hypot(c - a, d - b)
    if (
        not length
        or not span
        or abs(dx * (d - b) - dy * (c - a)) > 0.15 * length * span
    ):
        return False

    start, end = [((u - x) * dx + (v - y) * dy) / length for u, v in estimate]
    left = max(0.0, min(start, end))
    right = min(length, max(start, end))
    if right <= left:
        return False

    midpoint = ((left + right) / 2 - start) / (end - start)
    offset = abs((a + midpoint * (c - a) - x) * dy - (b + midpoint * (d - b) - y) * dx)
    return offset < 0.025 * length


def structure_guide_image(
    original: Image.Image, plan: RedesignPlan
) -> Image.Image | None:
    if plan.refining or not (plan.guides or plan.edges):
        return None

    guide = original.convert("RGB")
    guide.thumbnail((1024, 1024))
    drawing = ImageDraw.Draw(guide)

    def image_points(edge: tuple[ImagePoint, ImagePoint]) -> list[tuple[int, int]]:
        return [
            (round(x * (guide.width - 1)), round(y * (guide.height - 1)))
            for x, y in edge
        ]

    edges = [item for item in plan.guides if isinstance(item, PerspectiveEdge)]
    lines = [
        (edge, (114, 255, 198))
        for edge in plan.edges
        if not any(_overlaps_estimate(edge, manual.edge) for manual in edges)
    ]
    lines.extend(
        (item.edge, (56, 206, 241) if item.kind == "fixed" else (255, 188, 50))
        for item in edges
    )
    for item in plan.guides:
        if isinstance(item, ClearanceGuide):
            left, top, right, bottom = item.region
            box = image_points(((left, top), (right, bottom)))
            drawing.rectangle(box, outline=(18, 27, 24), width=6)
            drawing.rectangle(box, outline=(217, 155, 255), width=3)

    for edge, color in lines:
        points = image_points(edge)
        drawing.line(points, fill=(18, 27, 24), width=6)
        drawing.line(points, fill=color, width=3)
    return guide


def perspective_constraints(guides: list[PerspectiveGuide]) -> str:
    lines = []
    for index, guide in enumerate(guides, 1):
        if isinstance(guide, ClearanceGuide):
            x1, y1, x2, y2 = guide.region
            label = "Keep-clear area"
        else:
            (x1, y1), (x2, y2) = guide.edge
            label = "Fixed edge" if guide.kind == "fixed" else "Surface direction"
        lines.append(f"{label} {index}: ({x1:.1%}, {y1:.1%}) to ({x2:.1%}, {y2:.1%})")
    return (
        "Perspective guides marked by the user on the original photo. "
        "Coordinates are percentages from the top-left of the uncropped photo. Keep cyan "
        "fixed edges in the same position and direction. Where fixed edges meet, preserve "
        "their junction and the distinct planes on each side. Follow amber surface directions "
        "when projecting new objects and worktop edges onto those planes. Assemble cabinets "
        "and other straight-sided furniture as rigid rectangular boxes in 3D. Keep their edges "
        "straight, align adjacent fronts with the same vanishing directions, and leave clear "
        "wall space where a box would otherwise touch a doorway or window. "
        "Violet outlines bound keep-clear areas. Keep new cabinetry, worktops, and furniture "
        "outside the entire outlined area, including at the boundary. Shorten or set back "
        "whole units to leave a visible gap. Preserve existing architectural details and "
        "fixtures inside these areas. "
        "Only scene geometry belongs in the image. Never draw the guides themselves.\n"
        + "\n".join(lines)
    )
