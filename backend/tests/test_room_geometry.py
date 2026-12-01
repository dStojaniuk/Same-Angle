import pytest
from PIL import Image, ImageDraw

from same_angle.room_geometry import geometry_from_depth

np = pytest.importorskip("numpy")


def test_recovers_the_projected_join_between_a_floor_and_wall() -> None:
    height, width = 80, 96
    rows, _ = np.indices((height, width))
    vertical_ray = (rows + 0.5) / height - 0.5
    wall_depth = 4.0
    camera_height = 0.8
    expected_join = 0.5 + camera_height / wall_depth
    floor = vertical_ray > camera_height / wall_depth
    depth = np.where(floor, camera_height / vertical_ray, wall_depth)
    normals = np.where(floor[..., None], [0.0, -1.0, 0.0], [0.0, 0.0, -1.0])

    geometry = geometry_from_depth(
        {
            "depth": depth,
            "normal": normals,
            "mask": np.ones_like(floor),
            "intrinsics": np.array([[1.0, 0.0, 0.5], [0.0, 1.0, 0.5], [0.0, 0.0, 1.0]]),
        }
    )

    surfaces = {
        surface["kind"]: np.asarray(surface["vertices"])
        for surface in geometry["surfaces"]
    }
    assert set(surfaces) == {"floor", "wall"}
    assert surfaces["floor"][:, 1] == pytest.approx(camera_height)
    assert surfaces["wall"][:, 2] == pytest.approx(wall_depth)

    [(start_x, start_y), (end_x, end_y)] = geometry["edges"][0]
    assert len(geometry["edges"]) == 1
    assert (start_y, end_y) == pytest.approx(
        (expected_join, expected_join), abs=1 / height
    )
    assert abs(end_x - start_x) > 0.7


def test_does_not_extrapolate_from_a_handful_of_valid_samples() -> None:
    depth = np.full((40, 40), 3.0)
    normals = np.zeros((40, 40, 3))
    normals[..., 2] = -1
    mask = np.zeros_like(depth, dtype=bool)
    mask[:9, :9] = True

    geometry = geometry_from_depth(
        {"depth": depth, "normal": normals, "mask": mask, "intrinsics": np.eye(3)}
    )

    assert geometry == {"surfaces": [], "edges": []}


def test_floor_footprint_keeps_the_hole_left_by_an_occluder() -> None:
    pytest.importorskip("cv2")
    height, width = 100, 100
    rows, columns = np.indices((height, width))
    vertical_ray = (rows + 0.5) / height - 0.5
    floor = vertical_ray > 0.2
    depth = np.where(floor, 0.8 / vertical_ray, 4.0)
    normals = np.where(floor[..., None], [0.0, -1.0, 0.0], [0.0, 0.0, -1.0])
    occluded = (columns >= 38) & (columns < 65) & (rows >= 73) & (rows < 91)
    geometry = geometry_from_depth(
        {
            "depth": depth,
            "normal": normals,
            "mask": ~occluded,
            "intrinsics": np.array([[1.0, 0.0, 0.5], [0.0, 1.0, 0.5], [0.0, 0.0, 1.0]]),
        }
    )
    surface = next(
        surface for surface in geometry["surfaces"] if surface["kind"] == "floor"
    )
    footprint = np.zeros((height, width), dtype=bool)
    for contour in surface.get("contours", [surface["outline"]]):
        ring = Image.new("1", (width, height))
        ImageDraw.Draw(ring).polygon(
            [(x * width, y * height) for x, y in contour], fill=1
        )
        footprint ^= np.asarray(ring)

    assert bool(footprint[82, 25])
    assert bool(footprint[95, 50])
    assert not bool(footprint[82, 50])


def test_corner_requires_visible_wall_support_on_both_sides() -> None:
    height, width = 100, 100
    _, columns = np.indices((height, width))
    horizontal_ray = (columns + 0.5) / width - 0.5
    left = horizontal_ray < -0.2
    depth = np.where(left, -0.8 / horizontal_ray, 4.0)
    normals = np.where(left[..., None], [1.0, 0.0, 0.0], [0.0, 0.0, -1.0])
    estimate = {
        "depth": depth,
        "normal": normals,
        "intrinsics": np.array([[1.0, 0.0, 0.5], [0.0, 1.0, 0.5], [0.0, 0.0, 1.0]]),
    }
    clear = geometry_from_depth({**estimate, "mask": np.ones_like(left)})
    blocked = geometry_from_depth({**estimate, "mask": np.abs(columns - 30) > 3})

    assert len(clear["edges"]) == 1
    assert clear["edges"][0][0][0] == pytest.approx(0.3, abs=0.01)
    assert len(blocked["surfaces"]) == 2
    assert not blocked["edges"]


def test_wide_table_does_not_override_the_floor_at_the_bottom_of_the_photo() -> None:
    height, width = 100, 100
    rows, columns = np.indices((height, width))
    vertical_ray = (rows + 0.5) / height - 0.5
    floor = vertical_ray > 0.2
    table = (rows >= 65) & (rows < 95) & (columns >= 10) & (columns < 90)
    depth = np.where(
        table, 0.55 / vertical_ray, np.where(floor, 0.8 / vertical_ray, 4.0)
    )
    normals = np.where((floor | table)[..., None], [0.0, -1.0, 0.0], [0.0, 0.0, -1.0])
    result = geometry_from_depth(
        {
            "depth": depth,
            "normal": normals,
            "mask": np.ones_like(table),
            "intrinsics": np.array([[1.0, 0.0, 0.5], [0.0, 1.0, 0.5], [0.0, 0.0, 1.0]]),
        }
    )
    surface = next(
        surface for surface in result["surfaces"] if surface["kind"] == "floor"
    )
    assert np.asarray(surface["vertices"])[:, 1] == pytest.approx(0.8)


def test_vertical_cabinet_cannot_supply_a_wall_when_semantic_labels_are_available() -> (
    None
):
    height, width = 90, 100
    rows, columns = np.indices((height, width))
    cabinet = columns < 52
    floor = rows > 66
    depth = np.where(
        floor, 0.8 / ((rows + 0.5) / height - 0.5), np.where(cabinet, 2.0, 4.0)
    )
    normals = np.where(floor[..., None], [0.0, -1.0, 0.0], [0.0, 0.0, -1.0])
    estimate = {
        "depth": depth,
        "normal": normals,
        "mask": np.ones_like(floor),
        "intrinsics": np.array([[1.0, 0, 0.5], [0, 1.0, 0.5], [0, 0, 1.0]]),
    }
    labels = np.where(floor, 28, np.where(cabinet, 10, 0))
    geometry = geometry_from_depth(estimate, labels)
    walls = [s for s in geometry["surfaces"] if s["kind"] == "wall"]
    assert len(walls) == 1
    assert min(x for x, _ in walls[0]["outline"]) > 0.5
    assert any(s["kind"] == "floor" for s in geometry["surfaces"])


def test_visible_wall_mask_keeps_disconnected_wall_and_door_opening() -> None:
    from base64 import b64decode
    from io import BytesIO

    from same_angle.room_semantics import visible_wall_mask

    labels = np.array([[0, 14, 0], [10, 14, 0]], dtype=np.uint8)
    encoded = visible_wall_mask(labels)
    assert encoded
    alpha = Image.open(BytesIO(b64decode(encoded))).convert("RGBA").getchannel("A")
    assert np.array_equal(np.asarray(alpha) > 0, labels == 0)
    assert visible_wall_mask(np.full_like(labels, 14)) is None
