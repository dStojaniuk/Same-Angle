from asyncio import CancelledError, create_task
from collections.abc import Awaitable, Callable
from contextlib import suppress
from io import BytesIO
from json import dumps
from math import ceil, floor
from struct import unpack
from threading import Event
from typing import Annotated, BinaryIO, Literal
from uuid import UUID

from fastapi import FastAPI, File, Form, HTTPException, Request, Response, UploadFile
from fastapi.responses import JSONResponse
from PIL import Image, ImageChops, ImageOps
from PIL.PngImagePlugin import PngImageFile
from pydantic import BaseModel, Field, ValidationError
from starlette.concurrency import run_in_threadpool

from same_angle.architecture_guards import GuideStroke, find_architecture_guards
from same_angle.codex_provider import (
    NO_EDIT_MESSAGE,
    CodexProviderError,
    CodexRenderProgress,
    RoomDraftNeedsReview,
    codex_status,
    edit_with_codex,
    room_generation_cancellation,
)
from same_angle.edge_checks import measure_edges
from same_angle.floor import (
    FloorGeometryError,
    Matrix,
    oak_texture,
    rasterize_polygon,
    render_calibrated_floor,
    render_floor,
    validate_polygon,
)
from same_angle.floor_depth import checkpoint_path, depth_hint
from same_angle.quick_floor import requests_oak, suggest_floor
from same_angle.redesign_guides import (
    ClearanceGuide,
    PerspectiveEdge,
    RedesignPlan,
    perspective_constraints,
    structure_guide_image,
)
from same_angle.room_geometry import analyze_room
from same_angle.style import (
    composite_style,
    room_edit_prompt,
    style_mask,
)
from same_angle.style_provider import (
    StyleProviderError,
    UnchangedRoomImage,
    edit_with_openai,
    style_provider_configured,
)

app = FastAPI(title="Same Angle local renderer")
MAX_PHOTO_BYTES = 25 * 1024 * 1024
# An 8-bit RGBA snapshot of a 24 MP photo can exceed the source file limit.
MAX_WORKING_PNG_BYTES = 100 * 1024 * 1024
MAX_PHOTO_PIXELS = 24_000_000
MAX_PLAN_BYTES = 8192
MAX_OUTLINE_POINTS = 128
RENDER_PATH = "/api/floor-render"
FLOOR_SUGGESTION_PATH = "/api/floor-suggestion"
FLOOR_DEPTH_PATH = "/api/floor-depth-hint"
MAX_FLOOR_PROTECTION_BYTES = 12 * 1024 * 1024
STYLE_PATH = "/api/style-render"
ROOM_ANALYSIS_PATH = "/api/room-analysis"
ROOM_REDESIGN_PATH = "/api/room-redesign"
MAX_STYLE_PLAN_BYTES = 32 * 1024
active_codex_renders: dict[UUID, CodexRenderProgress] = {}

type Coordinate = Annotated[int, Field(ge=0, strict=True)]
type Point = tuple[Coordinate, Coordinate]
type Dimension = Annotated[int, Field(gt=0, strict=True)]


class FloorPlan(BaseModel):
    width: Dimension
    height: Dimension
    outline: Annotated[list[Point], Field(min_length=3, max_length=MAX_OUTLINE_POINTS)]
    corners: Annotated[list[Point], Field(min_length=4, max_length=4)] | None = None
    projection: Matrix | None = None
    protected: Annotated[
        list[Annotated[list[Point], Field(min_length=3, max_length=16)]],
        Field(max_length=8),
    ] = Field(default_factory=list)


class FloorOutline(BaseModel):
    outline: Annotated[list[Point], Field(min_length=3, max_length=MAX_OUTLINE_POINTS)]


type Region = Annotated[list[Point], Field(min_length=3, max_length=MAX_OUTLINE_POINTS)]
type Regions = Annotated[list[Region], Field(min_length=1, max_length=8)]


class StylePlan(BaseModel):
    width: Dimension
    height: Dimension
    editable: Regions
    protected: Regions
    prompt: Annotated[str, Field(min_length=1, max_length=2000)]
    feather_edges: Annotated[bool, Field(strict=True)] = True


def _has_cicp(file: BinaryIO) -> bool:
    # cICP is public PNG metadata, but Pillow 13 doesn't expose it in Image.info.
    position = file.tell()
    try:
        file.seek(8)  # Skip the PNG signature.
        while len(chunk := file.read(8)) == 8:
            length, kind = unpack(">I4s", chunk)
            if kind == b"cICP":
                return True
            if kind in {b"IDAT", b"IEND"}:
                break

            file.seek(length + 4, 1)  # Skip data and CRC.

        return False
    finally:
        file.seek(position)


def _requires_prepared_png(image: PngImageFile, file: BinaryIO, bit_depth: int) -> bool:
    profile = image.info.get("icc_profile")
    unsupported_color = (
        image.mode not in {"RGB", "RGBA"}
        if profile
        else "srgb" not in image.info
        and ("gamma" in image.info or "chromaticity" in image.info)
    )
    return (
        bit_depth > 8
        or image.get_format_mimetype() == "image/apng"
        or unsupported_color
        or _has_cicp(file)
    )


@app.middleware("http")
async def limit_render_request(
    request: Request, call_next: Callable[[Request], Awaitable[Response]]
) -> Response:
    if request.method == "POST" and request.url.path in {
        RENDER_PATH,
        STYLE_PATH,
        FLOOR_SUGGESTION_PATH,
        FLOOR_DEPTH_PATH,
        ROOM_ANALYSIS_PATH,
        ROOM_REDESIGN_PATH,
    }:
        length = request.headers.get("content-length", "")
        if not length.isascii() or not length.isdecimal() or len(length) > 12:
            return JSONResponse(
                {"detail": "Send the photo with its content length."}, status_code=411
            )
        limit = (
            2 * MAX_WORKING_PNG_BYTES + 2 * MAX_STYLE_PLAN_BYTES
            if request.url.path == STYLE_PATH
            else MAX_WORKING_PNG_BYTES + 2 * MAX_PLAN_BYTES
        )
        if request.url.path == ROOM_REDESIGN_PATH:
            limit += 2 * MAX_PLAN_BYTES
        if request.url.path == RENDER_PATH:
            limit += MAX_FLOOR_PROTECTION_BYTES
        if int(length) > limit:
            message = (
                "The style render request is too large."
                if request.url.path == STYLE_PATH
                else "The working photo exceeds 100 MiB."
            )
            return JSONResponse({"detail": message}, status_code=413)
    return await call_next(request)


@app.get("/api/health")
def health() -> dict[str, str]:
    return {"status": "ok"}


def _local_browser_request(request: Request) -> bool:
    loopback = {"localhost", "127.0.0.1", "::1"}
    host = request.headers.get("host")
    if (
        request.url.hostname not in loopback
        or request.client is None
        or request.client.host not in loopback
        or not host
    ):
        return False

    origin = request.headers.get("origin")
    if origin is not None:
        return origin == f"{request.url.scheme}://{host}"
    # A same-origin browser GET does not normally send Origin.
    return (
        request.method == "GET"
        and request.headers.get("sec-fetch-site") == "same-origin"
    )


@app.get("/api/style-status")
def style_status(request: Request) -> JSONResponse:
    codex = codex_status() if _local_browser_request(request) else None
    return JSONResponse(
        {
            "configured": style_provider_configured(),
            **({"codex": codex} if codex else {}),
        },
        headers={"Cache-Control": "no-store"},
    )


def _read_room_photo(photo: UploadFile) -> Image.Image:
    if photo.size is not None and photo.size > MAX_WORKING_PNG_BYTES:
        raise HTTPException(413, "The working photo exceeds 100 MiB.")
    try:
        return read_style_image(photo.file)
    except (OSError, ValueError, Image.DecompressionBombError) as error:
        raise HTTPException(
            422, "Open a readable room photo of at most 24 megapixels."
        ) from error


@app.post(ROOM_ANALYSIS_PATH)
def room_analysis(
    request: Request, photo: Annotated[UploadFile, File()]
) -> JSONResponse:
    if not _local_browser_request(request):
        raise HTTPException(403, "Open the Same Angle editor on localhost.")
    checkpoint = checkpoint_path()
    if checkpoint is None:
        raise HTTPException(503, "Local room analysis needs a MoGe-2 checkpoint.")
    original = _read_room_photo(photo)
    try:
        geometry = analyze_room(original, checkpoint)
    except (ImportError, KeyError, RuntimeError, OSError, ValueError) as error:
        raise HTTPException(
            503, "The local room model could not analyze this photo."
        ) from error
    return JSONResponse(geometry, headers={"Cache-Control": "no-store"})


def _room_edit_mask(size: tuple[int, int], plan: RedesignPlan) -> Image.Image:
    if plan.region is None:
        return Image.new("L", size, 255)
    if not plan.refining:
        raise HTTPException(422, "Select an area while refining an existing design.")

    width, height = size
    left, top, right, bottom = plan.region
    if left >= right or top >= bottom:
        raise HTTPException(422, "Draw a valid edit area.")
    bounds = (
        floor(left * width),
        floor(top * height),
        ceil(right * width),
        ceil(bottom * height),
    )
    if bounds[2] - bounds[0] < min(8, width) or bounds[3] - bounds[1] < min(8, height):
        raise HTTPException(422, "Draw a larger edit area.")
    allowed = Image.new("L", size)
    allowed.paste(255, bounds)
    return allowed


@app.get(f"{ROOM_REDESIGN_PATH}/progress/{{generation_id}}")
async def room_redesign_progress(request: Request, generation_id: UUID) -> Response:
    if not _local_browser_request(request):
        raise HTTPException(403, "Open the Same Angle editor on localhost.")
    headers = {"Cache-Control": "no-store"}
    progress = active_codex_renders.get(generation_id)
    if progress is None:
        return Response(status_code=204, headers=headers)
    return JSONResponse({"phase": progress.phase}, headers=headers)


@app.post(ROOM_REDESIGN_PATH, response_class=Response)
async def render_room_redesign(
    request: Request,
    photo: Annotated[UploadFile, File()],
    plan: Annotated[str, Form(max_length=2 * MAX_PLAN_BYTES)],
    provider: Annotated[Literal["codex", "openai"], Form()] = "codex",
    generation_id: Annotated[UUID | None, Form()] = None,
) -> Response:
    if provider != "codex":
        return await run_in_threadpool(room_redesign, request, photo, plan, provider)

    if not _local_browser_request(request):
        raise HTTPException(403, "Open the Same Angle editor on localhost.")
    progress = CodexRenderProgress()
    if generation_id is not None:
        if generation_id in active_codex_renders:
            raise HTTPException(409, "This render is already running.")
        active_codex_renders[generation_id] = progress

    cancelled = Event()
    token = room_generation_cancellation.set(cancelled)

    async def watch_disconnect() -> None:
        # FastAPI reads the multipart upload before calling this route.
        while (await request.receive())["type"] != "http.disconnect":
            pass
        cancelled.set()

    watcher = create_task(watch_disconnect())
    try:
        return await run_in_threadpool(
            room_redesign, request, photo, plan, provider, progress
        )
    finally:
        if generation_id is not None:
            del active_codex_renders[generation_id]
        cancelled.set()
        watcher.cancel()
        room_generation_cancellation.reset(token)
        with suppress(CancelledError):
            await watcher


def room_redesign(
    request: Request,
    photo: UploadFile,
    plan: str,
    provider: Literal["codex", "openai"] = "codex",
    progress: CodexRenderProgress | None = None,
) -> Response:
    if not _local_browser_request(request):
        raise HTTPException(403, "Open the Same Angle editor on localhost.")
    try:
        approved = RedesignPlan.model_validate_json(plan)
        if not approved.prompt.strip() or any(
            not item.strip() for item in approved.requirements
        ):
            raise ValueError("Empty prompt.")
    except ValueError as error:
        raise HTTPException(422, "Describe the requested room change.") from error

    for guide in approved.guides:
        if isinstance(guide, ClearanceGuide):
            left, top, right, bottom = guide.region
            if left >= right or top >= bottom:
                raise HTTPException(422, "Draw a valid keep-clear area.")
        elif guide.edge[0] == guide.edge[1]:
            raise HTTPException(
                422, "Give each perspective guide two different endpoints."
            )

    source = _read_room_photo(photo)
    allowed = _room_edit_mask(source.size, approved)
    no_change = (
        "The image provider returned no change. Try describing the edit differently."
    )
    prompt = room_edit_prompt(
        approved.prompt, refining=approved.refining, furniture=approved.furniture
    )
    requirements = tuple(item.strip() for item in approved.requirements)
    if requirements:
        checklist = "\n".join(f"{i}. {item}" for i, item in enumerate(requirements, 1))
        prompt = (
            "Project requirements. Keep each one even when the new brief omits it. "
            "These take priority over conflicting style suggestions. Respect the edit boundary.\n"
            f"{checklist}\n\n{prompt}"
        )
    if approved.guides and not approved.refining:
        prompt = f"{perspective_constraints(approved.guides)}\n\n{prompt}"
    structure_guide = structure_guide_image(source, approved)
    headers = {"Cache-Control": "no-store"}
    strokes = [
        GuideStroke(number, guide.kind, guide.edge)
        for number, guide in enumerate(approved.guides, 1)
        if isinstance(guide, PerspectiveEdge) and not approved.refining
    ]
    fixed_edges = tuple(line for line in strokes if line.kind == "fixed")
    review_notes: list[str] = []
    try:
        if provider == "codex":
            guards = find_architecture_guards(strokes)
            try:
                edited = edit_with_codex(
                    source,
                    allowed,
                    prompt,
                    structure_guide=structure_guide,
                    architecture_guards=guards,
                    requirements=requirements,
                    fixed_edges=fixed_edges,
                    review_room=not approved.refining,
                    plan_layout=not approved.refining
                    and approved.furniture in ("refurnish", "rearrange"),
                    progress=progress,
                )
            except RoomDraftNeedsReview as draft:
                edited = draft.candidate
                review_notes = draft.notes
        else:
            edited = read_style_image(
                BytesIO(
                    edit_with_openai(
                        source,
                        allowed,
                        prompt,
                        require_change=True,
                        structure_guide=structure_guide,
                    )
                )
            )
        if progress is not None:
            progress.phase = "finishing"
        result = composite_style(
            source, edited, allowed, feather_edges=approved.region is not None
        )
        if not ImageChops.difference(source.convert("RGBA"), result).getbbox(
            alpha_only=False
        ):
            raise HTTPException(422, no_change)
    except CodexProviderError as error:
        detail = no_change if str(error) == NO_EDIT_MESSAGE else str(error)
        raise HTTPException(error.status_code, detail) from error
    except UnchangedRoomImage as error:
        raise HTTPException(422, no_change) from error
    except StyleProviderError as error:
        raise HTTPException(503, str(error)) from error
    except (Image.DecompressionBombError, OSError, ValueError) as error:
        raise HTTPException(
            422, "The provider could not return a usable room image."
        ) from error

    if provider == "openai":
        review_notes.extend(
            check.note
            for check in measure_edges(source, result, fixed_edges)
            if check.shifted or check.offset_px is None
        )
    if requirements and provider == "openai" and not approved.refining:
        review_notes.append(
            "Requirements were sent but not automatically reviewed. Check them against the design."
        )
    if review_notes:
        # Keep Unicode review text safe and bounded in an HTTP header.
        notes: list[str] = []
        for item in review_notes:
            if len(dumps([*notes, item[:400]])) > 4096:
                notes.append("More checks need review. Compare with the original.")
                break
            notes.append(item[:400])
        headers["X-Same-Angle-Review"] = dumps(notes)
    with BytesIO() as output:
        result.save(output, format="PNG", icc_profile=source.info.get("icc_profile"))
        return Response(
            output.getvalue(),
            media_type="image/png",
            headers=headers,
        )


def _require_oak_prompt(prompt: str) -> None:
    if not requests_oak(prompt):
        raise HTTPException(
            422,
            'Quick floor currently supports light oak. Try "Change the floor to light oak."',
        )


def _floor_protection(
    size: tuple[int, int], regions: list[list[Point]], uploaded: UploadFile | None
) -> Image.Image | None:
    if not regions and uploaded is None:
        return None
    protected = Image.new("L", size)
    if uploaded is not None:
        if uploaded.size is not None and uploaded.size > MAX_FLOOR_PROTECTION_BYTES:
            raise HTTPException(413, "The protection mask exceeds 12 MiB.")
        with Image.open(uploaded.file, formats=["PNG"]) as source:
            if (
                source.size != size
                or source.mode != "RGBA"
                or not isinstance(source, PngImageFile)
                or source.is_animated
            ):
                raise FloorGeometryError(
                    "protection", "Send a static protection mask matching the photo."
                )
            protected = source.getchannel("A").point(lambda value: 255 if value else 0)
    for number, region in enumerate(regions, start=1):
        if any(x > size[0] or y > size[1] for x, y in region):
            raise FloorGeometryError(
                "protection", f"Keep protected area {number} inside the photo."
            )
        try:
            validate_polygon(region)
        except FloorGeometryError as error:
            raise FloorGeometryError(
                "protection",
                f"Protected area {number} needs a visible area, distinct points, "
                "and edges that do not cross.",
            ) from error
        protected = ImageChops.lighter(protected, rasterize_polygon(size, region))
    return protected


@app.post(
    RENDER_PATH,
    response_class=Response,
    responses={200: {"content": {"image/png": {}}}},
)
def render_photo(
    photo: Annotated[UploadFile, File()],
    plan: Annotated[str, Form(max_length=MAX_PLAN_BYTES)],
    prompt: Annotated[str | None, Form(max_length=2000)] = None,
    protection: Annotated[UploadFile | None, File()] = None,
) -> Response:
    if prompt is not None:
        _require_oak_prompt(prompt)
    if photo.size is not None and photo.size > MAX_WORKING_PNG_BYTES:
        raise HTTPException(413, "The working photo exceeds 100 MiB.")

    try:
        approved = FloorPlan.model_validate_json(plan)
    except ValidationError as error:
        raise HTTPException(
            422,
            f"Send the photo size, 3 to {MAX_OUTLINE_POINTS} outline points, and a floor projection.",
        ) from error

    if (approved.corners is None) == (approved.projection is None):
        raise HTTPException(
            422, "Send four grid corners or a calibrated floor projection."
        )

    try:
        # PNG stores the bit depth in IHDR, even when Pillow decodes to an 8-bit mode.
        header = photo.file.read(25)
        with Image.open(photo.file, formats=["JPEG", "PNG", "WEBP"]) as source:
            if isinstance(source, PngImageFile):
                if _requires_prepared_png(source, photo.file, header[24]):
                    raise HTTPException(
                        422,
                        "Open this photo in the editor to prepare it for rendering.",
                    )
            elif photo.size is not None and photo.size > MAX_PHOTO_BYTES:
                raise HTTPException(413, "Choose a photo of 25 MiB or less.")

            if source.width * source.height > MAX_PHOTO_PIXELS:
                raise HTTPException(413, "Choose a photo of 24 megapixels or less.")

            original = ImageOps.exif_transpose(source)
            if original.size != (approved.width, approved.height):
                raise HTTPException(
                    422,
                    "The approved outline and grid must match the oriented photo size.",
                )

            if approved.projection is not None:
                if protection is not None or approved.protected:
                    raise ValueError("Use a floor grid to render with protected areas.")
                result = render_calibrated_floor(
                    original, approved.outline, approved.projection, oak_texture()
                )
            else:
                assert approved.corners is not None
                result = render_floor(
                    original,
                    approved.outline,
                    approved.corners,
                    oak_texture(),
                    _floor_protection(original.size, approved.protected, protection),
                )
            profile = (
                original.info.get("icc_profile")
                if original.mode in {"RGB", "RGBA"}
                else None
            )
    except Image.DecompressionBombError as error:
        raise HTTPException(413, "Choose a photo of 24 megapixels or less.") from error
    except OSError as error:
        raise HTTPException(422, "The photo could not be decoded.") from error
    except FloorGeometryError as error:
        raise HTTPException(
            422, str(error), headers={"X-Same-Angle-Floor-Adjust": error.adjust}
        ) from error
    except ValueError as error:
        raise HTTPException(422, str(error)) from error

    with BytesIO() as output:
        result.save(output, format="PNG", icc_profile=profile)

        return Response(
            output.getvalue(),
            media_type="image/png",
            headers={"Cache-Control": "no-store"},
        )


@app.post(
    STYLE_PATH,
    response_class=Response,
    responses={200: {"content": {"image/png": {}}}},
)
def render_style_request(
    request: Request,
    photo: Annotated[UploadFile, File()],
    plan: Annotated[str, Form(max_length=MAX_STYLE_PLAN_BYTES)],
    candidate: Annotated[UploadFile | None, File()] = None,
    provider: Annotated[Literal["openai", "codex"], Form()] = "openai",
) -> Response:
    if provider == "codex":
        if not _local_browser_request(request):
            raise HTTPException(
                403, "Open the Same Angle editor on localhost to use Codex."
            )
        if candidate is not None:
            raise HTTPException(422, "Generate with Codex or import an edited photo.")
    return render_style(photo, plan, candidate, provider=provider)


@app.post(FLOOR_SUGGESTION_PATH)
def floor_suggestion(
    photo: Annotated[UploadFile, File()],
    prompt: Annotated[str, Form(max_length=2000)],
) -> JSONResponse:
    _require_oak_prompt(prompt)
    if photo.size is not None and photo.size > MAX_WORKING_PNG_BYTES:
        raise HTTPException(413, "The working photo exceeds 100 MiB.")
    try:
        suggestion = suggest_floor(read_style_image(photo.file))
    except (OSError, Image.DecompressionBombError) as error:
        raise HTTPException(422, "Open a readable room photo.") from error
    except ValueError as error:
        raise HTTPException(422, str(error)) from error
    return JSONResponse(
        {"outline": suggestion.outline, "corners": suggestion.corners},
        headers={"Cache-Control": "no-store"},
    )


@app.post(FLOOR_DEPTH_PATH)
def floor_depth(
    request: Request,
    photo: Annotated[UploadFile, File()],
    plan: Annotated[str, Form(max_length=MAX_PLAN_BYTES)],
) -> Response:
    if not _local_browser_request(request):
        raise HTTPException(403, "Open the Same Angle editor on localhost.")
    if photo.size is not None and photo.size > MAX_WORKING_PNG_BYTES:
        raise HTTPException(413, "The working photo exceeds 100 MiB.")
    try:
        outline = FloorOutline.model_validate_json(plan).outline
        hint = depth_hint(read_style_image(photo.file), outline)
    except FileNotFoundError as error:
        raise HTTPException(503, str(error)) from error
    except (ImportError, RuntimeError) as error:
        raise HTTPException(
            503, "MoGe-2 is unavailable on the local renderer."
        ) from error
    except (OSError, ValueError, Image.DecompressionBombError) as error:
        raise HTTPException(
            422, "Send a readable photo and a valid floor outline."
        ) from error
    if hint is None:
        return Response(status_code=204, headers={"Cache-Control": "no-store"})
    with BytesIO() as output:
        hint.save(output, format="PNG")
        return Response(
            output.getvalue(),
            media_type="image/png",
            headers={"Cache-Control": "no-store"},
        )


def render_style(
    photo: UploadFile,
    plan: str,
    candidate: UploadFile | None = None,
    *,
    provider: Literal["openai", "codex"] = "openai",
) -> Response:
    uploads = (photo,) if candidate is None else (photo, candidate)
    if any(
        upload.size is not None and upload.size > MAX_WORKING_PNG_BYTES
        for upload in uploads
    ):
        raise HTTPException(413, "Each working image must be at most 100 MiB.")

    try:
        approved = StylePlan.model_validate_json(plan)
        if not approved.prompt.strip():
            raise ValueError("Describe the style change in the prompt.")
    except ValidationError as error:
        raise HTTPException(
            422, "Send the photo size, prompt, and editable and protected regions."
        ) from error
    except ValueError as error:
        raise HTTPException(422, str(error)) from error

    try:
        original = read_style_image(photo.file)
        if original.size != (approved.width, approved.height):
            raise ValueError("The approved regions must match the oriented photo size.")
        allowed = style_mask(original.size, approved.editable, approved.protected)

        if provider == "codex":
            edited = edit_with_codex(original, allowed, approved.prompt)
        elif candidate is None:
            result = edit_with_openai(original, allowed, approved.prompt)
            edited = read_style_image(BytesIO(result))
        else:
            edited = read_style_image(candidate.file)

        composite = composite_style(
            original, edited, allowed, feather_edges=approved.feather_edges
        )
        if provider == "codex" and not ImageChops.difference(
            original.convert("RGBA"), composite
        ).getbbox(alpha_only=False):
            raise HTTPException(422, NO_EDIT_MESSAGE)
    except CodexProviderError as error:
        raise HTTPException(error.status_code, str(error)) from error
    except StyleProviderError as error:
        raise HTTPException(503, str(error)) from error
    except (Image.DecompressionBombError, OSError) as error:
        raise HTTPException(
            422, "Use a readable static image of at most 24 megapixels."
        ) from error
    except ValueError as error:
        raise HTTPException(422, str(error)) from error

    with BytesIO() as output:
        composite.save(
            output, format="PNG", icc_profile=original.info.get("icc_profile")
        )
        return Response(
            output.getvalue(),
            media_type="image/png",
            headers={"Cache-Control": "no-store"},
        )


def read_style_image(file: BinaryIO) -> Image.Image:
    header = file.read(25)
    with Image.open(file, formats=["PNG", "JPEG", "WEBP"]) as opened:
        if opened.width * opened.height > MAX_PHOTO_PIXELS or getattr(
            opened, "is_animated", False
        ):
            raise ValueError("Use a static image of at most 24 megapixels.")
        if isinstance(opened, PngImageFile) and _requires_prepared_png(
            opened, file, header[24]
        ):
            raise ValueError("Prepare the style image as a static 8-bit sRGB PNG.")
        return ImageOps.exif_transpose(opened)
