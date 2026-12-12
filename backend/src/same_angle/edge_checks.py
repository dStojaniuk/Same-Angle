"""Measure local displacement perpendicular to user-marked edges in photo pixels."""

from dataclasses import dataclass
from math import atan, degrees, hypot
from statistics import median

from PIL import Image

from same_angle.architecture_guards import Edge, GuideStroke

OFFSET_LIMIT_PX = 2
ANGLE_LIMIT_DEG = 2


@dataclass(frozen=True)
class EdgeCheck:
    number: int
    offset_px: float | None = None
    angle_deg: float | None = None

    @property
    def shifted(self) -> bool:
        return (
            self.offset_px is not None
            and self.angle_deg is not None
            and (self.offset_px >= OFFSET_LIMIT_PX or self.angle_deg >= ANGLE_LIMIT_DEG)
        )

    @property
    def note(self) -> str:
        if self.offset_px is None or self.angle_deg is None:
            return f"Fixed edge {self.number}: no reliable match. Check it on the original."
        return f"Fixed edge {self.number}: nearby contrast shifted by up to {self.offset_px:.1f} photo px, angle difference {self.angle_deg:.1f}°. Verify the physical edge."


def _peak(profiles: list[list[int]], radius: int, search: int) -> float | None:
    if len(profiles) < 6:
        return None
    # A joint should have consistent contrast across the band, unlike isolated texture.
    gradients = [
        abs(median([row[i + 2] - row[i] for row in profiles]))
        for i in range(radius - search, radius + search + 1)
    ]
    strongest = max(gradients)
    if strongest < 9:
        return None
    peaks = [i - search for i, v in enumerate(gradients) if v >= strongest * 0.8]
    if peaks[-1] - peaks[0] > 3 or max(abs(peaks[0]), abs(peaks[-1])) == search:
        return None
    return (peaks[0] + peaks[-1]) / 2


def _measure(
    source: bytes, result: bytes, size: tuple[int, int], edge: Edge, number: int
) -> EdgeCheck:
    width, height = size
    (x, y), (u, v) = edge
    dx, dy = (u - x) * (width - 1), (v - y) * (height - 1)
    length = hypot(dx, dy)
    unknown = EdgeCheck(number)
    if length < 32:
        return unknown
    nx, ny = -dy / length, dx / length
    # A wider search can select a sofa seam when it hides the floor boundary.
    radius = min(16, max(8, round(max(size) * 0.01)))
    bands: list[list[list[int]]] = [[], [], []]
    for i in range(27):
        t = (i + 0.5) / 27
        indices = []
        for step in range(-radius - 1, radius + 2):
            col = round(x * (width - 1) + t * dx + step * nx)
            row = round(y * (height - 1) + t * dy + step * ny)
            if not (0 <= col < width and 0 <= row < height):
                break
            indices.append(row * width + col)
        else:
            bands[i // 9].append(indices)
    offsets = []
    for band in bands:
        before = _peak([[source[j] for j in indices] for indices in band], radius, 5)
        profiles = [[result[j] for j in indices] for indices in band]
        after = _peak(profiles, radius, 5)
        if after is None:
            after = _peak(profiles, radius, radius)
        if before is None or after is None:
            return unknown
        offsets.append(after - before)
    if abs(offsets[0] - 2 * offsets[1] + offsets[2]) > 4:
        return unknown
    tilt = degrees(atan(abs(offsets[2] - offsets[0]) / (length * 2 / 3)))
    return EdgeCheck(number, max(map(abs, offsets)), tilt)


def measure_edges(
    original: Image.Image, candidate: Image.Image, lines: tuple[GuideStroke, ...]
) -> list[EdgeCheck]:
    if not lines:
        return []
    if original.size != candidate.size:
        return [EdgeCheck(line.number) for line in lines]
    source = original.convert("L").tobytes()
    result = candidate.convert("L").tobytes()
    return [
        _measure(source, result, original.size, line.edge, line.number)
        for line in lines
    ]
