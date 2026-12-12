from dataclasses import dataclass, field

from same_angle.edge_checks import ANGLE_LIMIT_DEG, OFFSET_LIMIT_PX, EdgeCheck


@dataclass(frozen=True)
class ArchitectureIssue:
    guard_id: int
    severity: int
    detail: str


@dataclass(frozen=True)
class RoomReview:
    defects: list[str]
    clearance_violations: list[str]
    architecture_violations: list[ArchitectureIssue] = field(default_factory=list)
    unmet: dict[int, str] = field(default_factory=dict)
    measurements: list[EdgeCheck] = field(default_factory=list)

    @property
    def corrections(self) -> list[str]:
        return (
            [issue.detail for issue in self.architecture_violations]
            + [check.note for check in self.measurements if check.shifted]
            + self.clearance_violations
            + list(self.unmet.values())
            + self.defects
        )

    @property
    def notes(self) -> list[str]:
        return self.corrections + [
            check.note for check in self.measurements if check.offset_px is None
        ]


def keep_first_reason(first: RoomReview, retry: RoomReview) -> str | None:
    """Only replace a draft on a strict improvement, without trading off checks."""
    if len(retry.clearance_violations) > len(first.clearance_violations):
        return "A retry crossed a keep-clear area, so this draft was kept."
    if retry.unmet.keys() - first.unmet.keys():
        return "The retry lost a project requirement, so the first draft was kept."
    before = {issue.guard_id: issue.severity for issue in first.architecture_violations}
    after = {issue.guard_id: issue.severity for issue in retry.architecture_violations}
    if any(score > before.get(key, 0) for key, score in after.items()):
        return "The retry moved or lost more of the marked architecture, so the first draft was kept."

    measured_improvement = False
    revised = {edge.number: edge for edge in retry.measurements}
    for previous in first.measurements:
        current = revised.get(previous.number)
        if current is None or current.offset_px is None or current.angle_deg is None:
            if previous.offset_px is not None:
                return "A measured edge became unclear, so the first draft was kept."
            continue
        if previous.offset_px is None or previous.angle_deg is None:
            if current.shifted:
                return "The retry shows a shift on a previously unclear edge. Compare the first draft with the original."
            measured_improvement = True
            continue

        # Ignore sub-pixel jitter but never trade a new limit violation for a better score.
        for old, new, limit in (
            (previous.offset_px, current.offset_px, OFFSET_LIMIT_PX),
            (previous.angle_deg, current.angle_deg, ANGLE_LIMIT_DEG),
        ):
            if new >= limit and (old < limit or new > old + 0.5):
                return "A measured edge worsened, so the first draft was kept."
            if old >= limit and (new < limit or new < old - 0.5):
                measured_improvement = True
    if len(retry.defects) > len(first.defects):
        return "The retry introduced more defects, so the first draft was kept."
    if (
        before == after
        and not measured_improvement
        and first.unmet.keys() == retry.unmet.keys()
        and len(first.clearance_violations) == len(retry.clearance_violations)
        and len(first.defects) == len(retry.defects)
    ):
        return "The retry showed no clear improvement, so the first draft was kept."
    return None
