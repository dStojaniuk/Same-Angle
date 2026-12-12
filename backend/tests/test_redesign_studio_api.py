from io import BytesIO
from json import dumps, loads
from pathlib import Path
from types import SimpleNamespace

import pytest
from fastapi import HTTPException, Request, UploadFile
from PIL import Image

from same_angle import api, room_geometry, room_semantics
from same_angle.codex_provider import CodexRenderProgress, RoomDraftNeedsReview
from same_angle.redesign_guides import RedesignPlan, structure_guide_image


def _request(origin: bytes) -> Request:
    return Request(
        {
            "type": "http",
            "method": "POST",
            "path": "/api/room-redesign",
            "scheme": "http",
            "headers": [(b"host", b"127.0.0.1:5173"), (b"origin", origin)],
            "client": ("127.0.0.1", 1234),
        }
    )


def _photo() -> UploadFile:
    file = BytesIO()
    Image.new("RGB", (128, 96), "white").save(file, "PNG")
    file.seek(0)
    return UploadFile(file)


def test_redesign_rejects_cross_origin_requests() -> None:
    with pytest.raises(HTTPException) as error:
        api.room_redesign(_request(b"http://elsewhere.test"), _photo(), "{}")
    assert error.value.status_code == 403


def test_redesign_sends_a_structure_guide_without_a_manual_mask(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    def edit(
        original: Image.Image,
        allowed: Image.Image,
        prompt: str,
        *,
        structure_guide: Image.Image | None = None,
        architecture_guards: object = (),
        requirements: object = (),
        fixed_edges: object = (),
        review_room: bool = False,
        plan_layout: bool = False,
        progress: CodexRenderProgress | None = None,
    ) -> Image.Image:
        assert review_room
        assert allowed.getextrema() == (255, 255)
        assert structure_guide is not None
        assert structure_guide.getpixel((0, 0)) != original.getpixel((0, 0))
        assert "Replace the main movable furniture" in prompt
        assert "Choose finishes and movable furniture" in prompt
        assert (
            "radiators, pipes, valves, and vents in place with clear access" in prompt
        )
        assert "full-height wardrobe" in prompt
        assert "both returns" in prompt
        assert "every bend and valve" in prompt
        assert "These constraints take precedence" in prompt
        assert prompt.endswith("Requested room change:\nWarm minimal")
        return Image.new("RGB", original.size, "teal")

    monkeypatch.setattr(api, "edit_with_codex", edit)
    payload = dumps(
        {"prompt": "Warm minimal", "furniture": "replace", "edges": [[[0, 0], [1, 1]]]}
    )
    response = api.room_redesign(_request(b"http://127.0.0.1:5173"), _photo(), payload)
    assert response.media_type == "image/png"
    with Image.open(BytesIO(response.body)) as rendered:
        assert rendered.getpixel((64, 48)) == (0, 128, 128, 255)


def test_selected_refinement_keeps_every_pixel_outside_the_area(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    def edit(
        original: Image.Image,
        allowed: Image.Image,
        prompt: str,
        *,
        structure_guide: Image.Image | None = None,
        architecture_guards: object = (),
        requirements: object = (),
        fixed_edges: object = (),
        review_room: bool = False,
        plan_layout: bool = False,
        progress: CodexRenderProgress | None = None,
    ) -> Image.Image:
        assert not review_room
        assert allowed.getbbox() == (32, 24, 96, 72)
        assert structure_guide is None
        assert "Use the selected variant as the source." in prompt
        assert "Apply only the requested detail change." in prompt
        return Image.new("RGB", original.size, "teal")

    monkeypatch.setattr(api, "edit_with_codex", edit)
    payload = dumps(
        {
            "prompt": "Change the selected area",
            "refining": True,
            "edges": [[[0, 0], [1, 1]]],
            "region": [0.25, 0.25, 0.75, 0.75],
        }
    )
    response = api.room_redesign(_request(b"http://127.0.0.1:5173"), _photo(), payload)
    assert response.media_type == "image/png"
    with Image.open(BytesIO(response.body)) as rendered:
        assert rendered.getpixel((64, 48)) == (0, 128, 128, 255)
        for y in range(rendered.height):
            for x in range(rendered.width):
                if not (32 <= x < 96 and 24 <= y < 72):
                    assert rendered.getpixel((x, y)) == (255, 255, 255, 255)


@pytest.mark.parametrize(
    ("refining", "region"),
    [
        (False, [0.25, 0.25, 0.75, 0.75]),
        (True, [0.75, 0.25, 0.25, 0.75]),
        (True, [0.25, 0.25, 0.26, 0.26]),
        (True, [-0.25, 0.25, 0.75, 0.75]),
    ],
)
def test_invalid_region_is_rejected_before_generation(
    refining: bool, region: list[float], monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(
        api, "edit_with_codex", lambda *args, **kwargs: pytest.fail("Provider called")
    )
    with pytest.raises(HTTPException) as error:
        api.room_redesign(
            _request(b"http://127.0.0.1:5173"),
            _photo(),
            dumps({"prompt": "Recolor", "refining": refining, "region": region}),
        )
    assert error.value.status_code == 422


def test_redesign_passes_the_geometry_guide_to_openai(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    def edit(
        original: Image.Image,
        allowed: Image.Image,
        prompt: str,
        *,
        require_change: bool = False,
        structure_guide: Image.Image | None = None,
    ) -> bytes:
        assert require_change
        assert structure_guide is not None
        assert "The source photo defines the architecture." in prompt
        with BytesIO() as output:
            Image.new("RGB", original.size, "teal").save(output, "PNG")
            return output.getvalue()

    monkeypatch.setattr(api, "edit_with_openai", edit)
    response = api.room_redesign(
        _request(b"http://127.0.0.1:5173"),
        _photo(),
        dumps({"prompt": "Warm minimal", "edges": [[[0, 0], [1, 1]]]}),
        provider="openai",
    )
    assert response.media_type == "image/png"


def test_redesign_returns_a_reviewable_png_with_quality_notes(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    issue = "Check the left windowsill."

    def generate(original: Image.Image, *args: object, **kwargs: object) -> Image.Image:
        raise RoomDraftNeedsReview(Image.new("RGB", original.size, "blue"), [issue])

    monkeypatch.setattr(api, "edit_with_codex", generate)
    response = api.room_redesign(
        _request(b"http://127.0.0.1:5173"),
        _photo(),
        dumps({"prompt": "Blue walls", "edges": []}),
        "codex",
    )
    assert response.status_code == 200
    assert response.headers["X-Same-Angle-Review"] == dumps([issue])
    assert bytes(response.body).startswith(b"\x89PNG")


def test_manual_guides_and_remaining_estimates_share_one_overlay(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    def edit(
        original: Image.Image,
        allowed: Image.Image,
        prompt: str,
        **options: object,
    ) -> Image.Image:
        assert allowed.getextrema() == (255, 255)
        guide = options["structure_guide"]
        assert isinstance(guide, Image.Image)
        assert guide.getpixel((0, 0)) == (114, 255, 198)
        assert guide.getpixel((32, 16)) == (56, 206, 241)
        assert guide.getpixel((100, 48)) == (255, 188, 50)
        assert guide.getpixel((95, 34)) == (217, 155, 255)
        assert guide.getpixel((105, 34)) == original.getpixel((105, 34))
        assert "Fixed edge 1: (25.0%, 0.0%) to (25.0%, 100.0%)" in prompt
        assert "Surface direction 2: (0.0%, 50.0%) to (100.0%, 50.0%)" in prompt
        assert "rigid rectangular boxes" in prompt
        assert "Keep-clear area 3: (75.0%, 25.0%) to (90.0%, 80.0%)" in prompt
        assert "Keep new cabinetry, worktops, and furniture outside" in prompt
        return Image.new("RGB", original.size, "teal")

    monkeypatch.setattr(api, "edit_with_codex", edit)
    response = api.room_redesign(
        _request(b"http://127.0.0.1:5173"),
        _photo(),
        dumps(
            {
                "prompt": "Install new cabinets",
                "edges": [[[0, 0], [1, 1]]],
                "guides": [
                    {"kind": "fixed", "edge": [[0.25, 0], [0.25, 1]]},
                    {"kind": "direction", "edge": [[0, 0.5], [1, 0.5]]},
                    {"kind": "clearance", "region": [0.75, 0.25, 0.9, 0.8]},
                ],
            }
        ),
    )
    assert response.media_type == "image/png"


def test_manual_lines_override_conflicting_estimates_on_the_server() -> None:
    plan = RedesignPlan.model_validate(
        {
            "prompt": "Replace the sofa",
            "guides": [
                {"kind": "fixed", "edge": [[0.5, 0.2], [0.5, 0.6]]},
                {"kind": "direction", "edge": [[0.1, 0.3], [0.4, 0.3]]},
                {"kind": "clearance", "region": [0.7, 0.1, 0.9, 0.9]},
            ],
            "edges": [
                [[0.51, 0.8], [0.51, 0.5]],
                [[0.1, 0.31], [0.4, 0.31]],
                [[0.51, 0.85], [0.51, 1]],
                [[0.1, 0.4], [0.8, 0.4]],
                [[0.8, 0.2], [0.8, 0.8]],
            ],
        }
    )
    guide = structure_guide_image(Image.new("RGB", (1001, 801)), plan)
    assert guide is not None
    assert guide.getpixel((500, 440)) == (56, 206, 241)
    assert guide.getpixel((500, 320)) == (56, 206, 241)
    assert guide.getpixel((510, 440)) == (0, 0, 0)
    assert guide.getpixel((250, 248)) == (0, 0, 0)
    for point in [(510, 720), (600, 320), (800, 480)]:
        assert guide.getpixel(point) == (114, 255, 198)


@pytest.mark.parametrize(
    "guides",
    [
        [{"kind": "fixed", "edge": [[0.1, 0.2], [0.1, 0.2]]}],
        [{"kind": "direction", "edge": [[-0.1, 0.2], [0.5, 0.7]]}],
        [{"kind": "mask", "edge": [[0.1, 0.2], [0.5, 0.7]]}],
        [{"kind": "clearance", "region": [0.2, 0.3, 0.2, 0.7]}],
        [{"kind": "clearance", "region": [0.6, 0.3, 0.2, 0.7]}],
        [{"kind": "clearance", "region": [0.2, 0.3, 1.1, 0.7]}],
    ],
)
def test_invalid_manual_guides_are_rejected_before_render(
    monkeypatch: pytest.MonkeyPatch, guides: list[object]
) -> None:
    monkeypatch.setattr(
        api, "edit_with_codex", lambda *args, **kwargs: pytest.fail("Provider called")
    )
    with pytest.raises(HTTPException) as error:
        api.room_redesign(
            _request(b"http://127.0.0.1:5173"),
            _photo(),
            dumps({"prompt": "Install new cabinets", "guides": guides}),
        )
    assert error.value.status_code == 422


def test_room_analysis_keeps_depth_when_optional_label_runtime_is_missing(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    checkpoint = tmp_path / "depth.pt"
    checkpoint.touch()
    (tmp_path / "segformer-b5-ade.onnx").touch()
    monkeypatch.delenv("DEPTH_MODEL_FILE", raising=False)
    monkeypatch.delenv("ROOM_LABEL_MODEL_FILE", raising=False)
    monkeypatch.setenv("SAME_ANGLE_DEPTH_MODEL_FILE", str(checkpoint))

    def estimate(photo: Image.Image, path: str) -> dict[str, object]:
        assert path == str(checkpoint)
        return {"depth": SimpleNamespace(shape=(16, 16))}

    def unavailable(path: str) -> object:
        raise ModuleNotFoundError("No module named onnxruntime")

    def geometry(estimate: object, labels: object) -> dict[str, object]:
        assert labels is None
        return {"surfaces": [], "edges": [[[0.0, 0.5], [1.0, 0.5]]]}

    monkeypatch.setattr(room_geometry, "_estimate", estimate)
    monkeypatch.setattr(room_geometry, "geometry_from_depth", geometry)
    monkeypatch.setattr(room_geometry, "_depth_preview", lambda _: None)
    monkeypatch.setattr(room_semantics, "_session", unavailable)
    monkeypatch.setattr(room_semantics, "import_module", lambda _: object())
    result = api.room_analysis(_request(b"http://127.0.0.1:5173"), _photo())
    assert loads(bytes(result.body)) == {
        "surfaces": [],
        "edges": [[[0.0, 0.5], [1.0, 0.5]]],
    }


def test_pinned_requirements_reach_generation_and_review(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    def edit(
        original: Image.Image, allowed: Image.Image, prompt: str, **options: object
    ) -> Image.Image:
        assert "1. Induction hob\n2. No peninsula" in prompt
        assert options["requirements"] == ("Induction hob", "No peninsula")
        return Image.new("RGB", original.size, "teal")

    monkeypatch.setattr(api, "edit_with_codex", edit)
    api.room_redesign(
        _request(b"http://127.0.0.1:5173"),
        _photo(),
        dumps(
            {
                "prompt": "Adjust the counter",
                "requirements": ["Induction hob", "No peninsula"],
            }
        ),
    )


@pytest.mark.parametrize("invalid", [[" "], ["a" * 161], ["floor"] * 13])
def test_invalid_requirements_are_rejected(invalid: list[str]) -> None:
    with pytest.raises(HTTPException) as error:
        api.room_redesign(
            _request(b"http://127.0.0.1:5173"),
            _photo(),
            dumps({"prompt": "paint", "requirements": invalid}),
        )
    assert error.value.status_code == 422
