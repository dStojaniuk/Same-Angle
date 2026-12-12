from collections.abc import Sequence
from io import BytesIO
from typing import Literal

from PIL import Image, ImageChops, ImageCms, ImageFilter

from same_angle.floor import PixelPoint, rasterize_polygon, validate_polygon

type Region = Sequence[PixelPoint]

STRUCTURE_GUIDE_INSTRUCTIONS = (
    "In the extra geometry reference, mint marks estimated room junctions. "
    "If an estimate disagrees with the original, trust the source photo. Cyan marks fixed edges "
    "chosen on the source; amber marks directions for projecting furniture onto its planes. "
    "Violet outlines enclose areas that stay clear of all new furniture, cabinets and worktops. "
    "Preserve fixed edges even if furniture needs more clearance. "
    "Do not copy any guide lines into the finished image."
)


type FurniturePlan = Literal["preserve", "keep", "replace", "rearrange", "refurnish"]

REPLACE_FURNITURE = (
    "Replace the main movable furniture with different pieces suited to the brief. "
    "Before generating, inventory each major freestanding piece by position and function. "
    "For every replacement choose a specific new design, including its body, support system "
    "and silhouette. Compare it mentally to the original without relying on color. "
    "A different sofa could be modular with a low continuous back instead of a classic rolled-arm frame. "
    "For tall storage, preserve hanging space and capacity while changing the overall cabinet design. "
    "Do not copy the existing body and merely swap handles, feet, fabric or finish."
)
FURNITURE_INSTRUCTIONS: dict[FurniturePlan, str] = {
    "preserve": "Keep all movable furniture as photographed, including its identity, finish, "
    "upholstery, hardware, position and orientation. Apply the style through requested changes around it.",
    "keep": "Refinish the actual existing pieces in place. Preserve each frame, silhouette, "
    "dimensions, door arrangement, position and orientation. Make a visible change to the requested "
    "finish, upholstery or hardware. Preserve recognizable details on each original piece.",
    "replace": REPLACE_FURNITURE + " Keep the broad furniture layout.",
    "rearrange": "Make a new arrangement using the existing furniture. Preserve recognizable "
    "bodies, finishes and upholstery. Move or turn major pieces to create a visibly different "
    "grouping while keeping doors, heating and walking paths accessible.",
    "refurnish": REPLACE_FURNITURE
    + " Design a new arrangement too. Change the grouping or "
    "orientation of the main pieces according to use, views and walking paths.",
}


def room_edit_prompt(
    requested_change: str, *, refining: bool, furniture: FurniturePlan | None = None
) -> str:
    scope = (
        "Use the selected variant as the source. Apply only the requested detail change. "
        "Preserve its other finishes, furniture, object placement, and lighting."
        if refining
        else "Create a coherent, photoreal room proposal. Choose finishes and movable furniture "
        "that suit the requested direction, room proportions, and clear walking paths. "
        "When the brief specifies individual items, add only those items. Leave tabletops "
        "and shelves free of new accessories unless the user requests styling. "
        "Keep existing built-in fixtures unless the request specifically changes them. "
        "A request for entirely new furniture means visibly different pieces. Preserve each "
        "piece's purpose and usable capacity unless the user asks for a different function. "
        "A full-height wardrobe with hanging storage needs another full-height wardrobe; "
        "a low dresser cannot serve that function."
    )
    if furniture and not refining:
        scope += (
            " The user explicitly selected this furniture treatment: "
            + FURNITURE_INSTRUCTIONS[furniture]
        )
        scope += (
            " Apply it to every applicable piece except those the written brief explicitly singles "
            "out for a different treatment. Style and material suggestions describe the replacement "
            "pieces when replacement is selected."
        )
    elif not refining:
        scope += (
            " Follow the written brief for which pieces to keep, replace or rearrange."
        )
    return (
        "Edit within these fixed constraints: preserve the exact viewpoint, crop, scale, and lens "
        "perspective. Keep the room shape, proportions, all visible wall, floor and ceiling "
        "junctions, and the count and positions of doors and windows. The source photo defines "
        "the architecture. Keep visible radiators, pipes, valves, and vents in place with clear "
        "access. Trace each visible windowsill from its left end to its right end. Preserve its "
        "projection, thickness and both returns. Follow visible heating risers, supply and return "
        "pipes through every bend and valve to their original endpoints. Keep those runs visible, "
        "connected and accessible, including narrow sections against a wall. These constraints take precedence over the requested decoration. "
        "Return one clean photoreal image without annotations.\n\n"
        f"{scope}\n\nRequested room change:\n{requested_change.strip()}"
    )


def style_mask(
    size: tuple[int, int], editable: Sequence[Region], protected: Sequence[Region]
) -> Image.Image:
    width, height = size

    def render_regions(regions: Sequence[Region]) -> Image.Image:
        mask = Image.new("L", size)
        for region in regions:
            if any(not (0 <= x <= width and 0 <= y <= height) for x, y in region):
                raise ValueError("Keep the regions inside the photo.")
            try:
                validate_polygon(region)
            except ValueError as error:
                raise ValueError(
                    "Draw each region as a simple polygon with a visible area."
                ) from error
            mask = ImageChops.lighter(mask, rasterize_polygon(size, region))
        return mask

    locked = render_regions(protected)
    if locked.getbbox() is None:
        raise ValueError("Mark at least one architectural region to protect.")
    allowed = ImageChops.subtract(render_regions(editable), locked)
    if allowed.getbbox() is None:
        raise ValueError("Leave a visible area inside the edit mask.")
    return allowed


def style_guide(original: Image.Image, allowed: Image.Image) -> Image.Image:
    guide = original.convert("RGB")
    guide.paste("#ffd14a", mask=allowed.point([0] * 255 + [110]))
    return guide


def frame_has_edit(
    frame: Image.Image, frame_mask: Image.Image, candidate: Image.Image
) -> bool:
    editable = frame_mask.resize(candidate.size, Image.Resampling.NEAREST)
    bounds = editable.getbbox()
    if bounds is None:
        return False

    edited = candidate.crop(bounds).convert("RGB")
    protected = ImageChops.invert(editable.crop(bounds))
    filters = (
        (Image.Resampling.NEAREST,)
        if frame.size == candidate.size
        else tuple(Image.Resampling)
    )
    for resampling in filters:
        reference = frame.resize(candidate.size, resampling).crop(bounds)
        reference.paste(edited, mask=protected)
        if ImageChops.difference(reference, edited).getbbox() is None:
            return False
    return True


def prepare_style_candidate(
    original: Image.Image, candidate: Image.Image
) -> Image.Image:
    if original.width * candidate.height != candidate.width * original.height:
        raise ValueError("The edited image must have the original aspect ratio.")

    edited = candidate.convert("RGBA")
    if edited.getchannel("A").getextrema()[0] != 255:
        raise ValueError("Use an edited image without transparency.")

    source_profile = original.info.get("icc_profile")
    if source_profile and original.mode not in {"RGB", "RGBA"}:
        raise ValueError(
            "Open the source photo in the editor to prepare it for rendering."
        )

    candidate_profile = candidate.info.get("icc_profile")
    if source_profile != candidate_profile:
        try:
            srgb = ImageCms.createProfile("sRGB")
            cms_input = (
                candidate
                if candidate_profile and candidate.mode in {"L", "LA", "LAB", "CMYK"}
                else edited
            )
            if cms_input.mode == "LA":
                cms_input = cms_input.convert("L")
            converted = ImageCms.profileToProfile(
                cms_input,
                BytesIO(candidate_profile) if candidate_profile else srgb,
                BytesIO(source_profile) if source_profile else srgb,
                outputMode="RGBA",
            )
            if converted is None:
                raise ValueError("Unable to convert image colors.")
            edited = converted
        except ImageCms.PyCMSError as error:
            raise ValueError(
                "Convert the images to sRGB before importing the edit."
            ) from error

    if source_profile is None:
        edited.info.pop("icc_profile", None)
    else:
        edited.info["icc_profile"] = source_profile
    return edited


def composite_style(
    original: Image.Image,
    candidate: Image.Image,
    allowed: Image.Image,
    *,
    feather_edges: bool = True,
) -> Image.Image:
    edited = prepare_style_candidate(original, candidate)
    if edited.size != original.size:
        edited = edited.resize(original.size, Image.Resampling.LANCZOS)
    source = original.convert("RGBA")
    radius = min(10, min(source.size) / 128)
    if feather_edges and radius >= 1:
        # Fade on the editable side only. A protected pixel always has zero alpha.
        softened = allowed.filter(ImageFilter.GaussianBlur(radius))
        feather = softened.point([max(32, 2 * value - 255) for value in range(256)])
        allowed = ImageChops.multiply(allowed, feather)

    return Image.composite(edited, source, allowed)
