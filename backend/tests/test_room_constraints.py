from itertools import product
from json import dumps
from pathlib import Path

import pytest
from PIL import Image, ImageDraw

from same_angle import codex_provider as provider
from same_angle.architecture_guards import GuideStroke
from same_angle.edge_checks import EdgeCheck, measure_edges
from same_angle.room_review import ArchitectureIssue, RoomReview, keep_first_reason

FIXED = GuideStroke(1, "fixed", ((0.5, 0.1), (0.5, 0.9)))


def wall(shift: int = 0, tilt: int = 0) -> Image.Image:
    photo = Image.new("RGB", (321, 241), "white")
    ImageDraw.Draw(photo).polygon(
        [(160 + shift, 0), (320, 0), (320, 240), (160 + shift + tilt, 240)],
        fill="black",
    )
    return photo


@pytest.mark.parametrize("shift", [0, 1, -2, 4, 6])
def test_edge_shift_in_original_pixels(shift: int) -> None:
    (check,) = measure_edges(wall(), wall(shift), (FIXED,))
    assert check.offset_px == abs(shift)
    assert check.shifted == (abs(shift) >= 2)


def test_tilt_and_lost_edges() -> None:
    (check,) = measure_edges(wall(), wall(-5, 10), (FIXED,))
    assert check.angle_deg is not None and check.angle_deg > 2
    for candidate in (Image.new("RGB", (321, 241), "white"), wall(18)):
        (missing,) = measure_edges(wall(), candidate, (FIXED,))
        assert missing.offset_px is None
        assert not missing.shifted
        assert "no reliable match" in missing.note


def review(scores: tuple[int, ...]) -> RoomReview:
    return RoomReview(
        [], [], [ArchitectureIssue(i, s, "shift") for i, s in enumerate(scores, 1) if s]
    )


def test_no_tradeoff_between_junctions() -> None:
    states = list(product(range(4), repeat=3))
    for before, after in product(states, repeat=2):
        improves = before != after and all(
            b <= a for a, b in zip(before, after, strict=True)
        )
        assert (keep_first_reason(review(before), review(after)) is None) == improves


def test_rejects_regressions_even_when_another_problem_is_fixed() -> None:
    first = RoomReview(
        ["hood"], [], unmet={1: "floor"}, measurements=[EdgeCheck(1, 0, 0)]
    )
    for retry in (
        RoomReview(["hob", "paneling"], [], measurements=first.measurements),
        RoomReview([], [], unmet={2: "induction"}, measurements=first.measurements),
        RoomReview([], [], measurements=[EdgeCheck(1, 5, 0)]),
        RoomReview([], [], measurements=[EdgeCheck(1)]),
    ):
        assert keep_first_reason(first, retry)
    assert (
        keep_first_reason(first, RoomReview([], [], measurements=first.measurements))
        is None
    )


@pytest.mark.parametrize("ids", [[1], [1, 1], [1, 3], [True, 2], [2, 1]])
def test_review_needs_one_verdict_per_requirement(
    monkeypatch: pytest.MonkeyPatch, ids: list[int]
) -> None:
    def respond(command: list[str], directory: Path) -> str:
        assert "Check every numbered project requirement" in command[-1]
        (directory / "review.json").write_text(
            dumps(
                {
                    "requirements": [
                        {
                            "id": i,
                            "status": "met" if i == 1 else "uncertain",
                            "detail": "Check the counter",
                        }
                        for i in ids
                    ],
                    "furniture": [],
                    "defects": [],
                    "clearance_violations": [],
                }
            )
        )
        return ""

    monkeypatch.setattr(provider, "_run_generation", respond)

    def run() -> RoomReview:
        return provider._review_room(
            "codex", wall(), wall(), "kitchen", requirements=("oak", "induction")
        )

    if ids == [2, 1]:
        assert run().unmet == {
            2: "Requirement 2 (uncertain), induction: Check the counter"
        }
    else:
        with pytest.raises(provider.CodexProviderError):
            run()


def test_pixel_evidence_can_override_clean_visual_review(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setenv("ENABLE_CODEX_IMAGEGEN", "1")
    monkeypatch.setattr("shutil.which", lambda _: "codex")
    monkeypatch.setattr(provider, "_login_status", lambda _: "ready")
    monkeypatch.setattr(provider, "_review_room", lambda *args: RoomReview([], []))
    corrected = wall()
    attempts = iter([wall(5), corrected])
    monkeypatch.setattr(provider, "_generate", lambda *args: next(attempts))
    result = provider.edit_with_codex(
        wall(),
        Image.new("L", (321, 241), 255),
        "paint",
        review_room=True,
        fixed_edges=(FIXED,),
    )
    assert result is corrected


def test_retry_cannot_increase_an_existing_displacement_to_fix_furniture() -> None:
    first = RoomReview(["Wrong cabinet"], [], measurements=[EdgeCheck(1, 3, 0)])
    retry = RoomReview([], [], measurements=[EdgeCheck(1, 11, 0)])
    assert keep_first_reason(first, retry)


def test_sofa_seam_cannot_stand_in_for_occluded_floor_boundary() -> None:
    source = Image.new("L", (1440, 960), 210)
    source.paste(140, (0, 650, 1440, 960))
    furnished = source.copy()
    furnished.paste(180, (240, 500, 1180, 630))
    furnished.paste(110, (240, 630, 1180, 710))
    line = GuideStroke(1, "fixed", ((0.2, 650 / 959), (0.8, 650 / 959)))
    (check,) = measure_edges(source, furnished, (line,))
    assert check.offset_px is None
    assert not check.shifted


def test_retry_recognizes_partial_improvement_without_trading_off_tilt() -> None:
    first = RoomReview([], [], measurements=[EdgeCheck(1, 6, 0)])
    better = RoomReview([], [], measurements=[EdgeCheck(1, 2, 0)])
    tilted = RoomReview([], [], measurements=[EdgeCheck(1, 2, 2)])
    assert keep_first_reason(first, better) is None
    assert keep_first_reason(first, tilted)
    assert keep_first_reason(first, first)


def test_fixing_furniture_cannot_introduce_a_shift_on_an_uncertain_edge() -> None:
    first = RoomReview(["Wrong cabinet"], [], measurements=[EdgeCheck(1)])
    shifted = RoomReview([], [], measurements=[EdgeCheck(1, 9, 0)])
    aligned = RoomReview([], [], measurements=[EdgeCheck(1, 1, 0)])
    assert keep_first_reason(first, shifted)
    assert keep_first_reason(first, aligned) is None


def test_retry_cannot_cross_the_angle_limit_while_improving_offset() -> None:
    first = RoomReview([], [], measurements=[EdgeCheck(1, 6, 1.9)])
    revised = RoomReview([], [], measurements=[EdgeCheck(1, 1, 2.1)])
    assert keep_first_reason(first, revised)
