# Same Angle

Same Angle explores how to redesign a room while keeping the original camera perspective. The first exercise uses a four-pixel-wide, three-pixel-high image.

Use the Node LTS version pinned in `.nvmrc` (with nvm, run `nvm install`). Install Bun 1.4.3 and uv 0.13.15. From the repository root, run:

```sh
bun install --frozen-lockfile
bun run demo
```

Turborepo runs the backend demo. On the first run, uv prepares the pinned Python environment from the backend lockfile. To run just the Python exercise, use `uv run --locked python examples/mask_demo.py` from `backend/`.

Open `output/original-preview.png`, `output/mask-preview.png` and `output/result-preview.png`. The corresponding files without the preview suffix are the actual 4 × 3 images. The previews use nearest-neighbor scaling so pixel boundaries stay sharp.

White marks an editable pixel. Black protects the original color. Before editing, predict which two cells will turn coral. The starter function returns a copy, so the initial result matches the original. Write the rule inside [apply_mask](backend/src/same_angle/imaging.py) and run `bun run demo` again.

## Redesign a room

Run `bun run dev` and open the URL printed by Vite. Choose **Open photo** to start with your own room or **See demo** to try two prepared designs. Describe the changes and choose **Create design**. Use **New variant** to try another direction from the original photo. Under **Style and furniture**, choose a preset to preview its materials and colors. Switching presets or choosing **No preset** leaves your own instructions intact. Choose **Save project** to keep an uploaded room on this device. Subsequent renders, perspective guides, floor corrections and completed geometry estimates are saved with the photo.

Open **Project requirements** to pin up to 12 items, one per line, with up to 160 characters each. Each new design or refinement sends them with the brief. The list belongs to the project. Changing it leaves earlier designs and their recorded requirements intact. Codex checks each item during full design review. Refinements and direct Images API renders need manual review.

Open **Compare** to drag the divider on the photo and choose an original or another variant as the reference. Use **Refine design** for a follow-up change to the selected variant. **Limit change to an area** lets you draw a rectangle and keeps the selected design's pixels outside it. The corrected variant compares against its previous version. **Undo last design** removes the most recent result from this session. Under **Room layout**, choose **Adjust floor outline** to continue in the manual editor. You can also open it at `/editor`.

The local renderer estimates visible planes and seams with MoGe-2 when `DEPTH_MODEL_FILE` points to a normal-predicting checkpoint and the renderer environment has MoGe-2, PyTorch and NumPy. **Explore in 3D** shows an approximate view of the observed surfaces. **Show guides** displays estimated seams and surfaces on the photo. When you submit a new design, the studio waits briefly for pending geometry and continues if the estimate is still unavailable.

Design generation runs only on submission. Configure Codex CLI as described below or set `OPENAI_API_KEY` on the renderer. The selected provider receives the photo and prompt. Under **Perspective guides**, mark fixed architectural edges, directions for new surfaces, or keep-clear areas on the original. Marked lines supersede nearby overlapping estimates. Other seams remain available. Accepting a suggested alignment moves snapped endpoints together. The guides are visual references for both providers. Compare a saved variant with the original to inspect its render-time guides. Refinements use the selected design without the original's guide. Frame dimensions and regional pixel protection are checked by code. Check the review notes and use Compare to inspect the architectural alignment of full renders. See [visual evaluation](evals/README.md) to replay edge measurements without generation.

### Start a local pilot with MoGe-2

With the MoGe-2 runtime and weights installed in `~/Library/Application Support/Same Angle`, run `bun run dev:local` from the repository root. Open `http://127.0.0.1:5174/`. Press Ctrl+C to stop the studio and its renderer.

Room analysis, the prepared demo and manual tools work offline. To generate through a signed-in Codex CLI while using this launcher, run `ENABLE_CODEX_IMAGEGEN=1 bun run dev:local`. Codex sends the prepared photo and guides to OpenAI. Without this opt-in, the launcher disables both providers. If either default port is occupied, pick open ports with `STUDIO_PORT` (default 5174) and `RENDERER_PORT` (default 8767).

The launcher looks for `runtime/bin/python` and `models/moge-vits-normal.pt` under `~/Library/Application Support/Same Angle`. Set `MODEL_PYTHON` and `DEPTH_MODEL_FILE` to use a different local installation. The earlier `SAME_ANGLE_`-prefixed names for the ports, Python runtime and model paths are accepted when the current names are unset. Browser storage is specific to the studio address and port.

On a machine with the dependencies already in its local caches, reinstall the checkout packages with `bun install --offline --frozen-lockfile --ignore-scripts` and `uv sync --project backend --offline --locked`. The MoGe runtime and model weights are separate from the standard backend environment.

## Manual tools

In the manual workspace, open the sample room or load a JPG or PNG with **Open photo**. Outline the floor, choose **Adjust perspective grid**, and move the four corners to match the room. Press **Render floor** to send the photo and the approved outline and grid to Python on this machine. Use the slider to compare the resulting PNG with the original. **Compare sample finishes** opens the prepared comparison directly.

Photos can be up to 25 MiB and 24 megapixels. The editor uses a static sRGB preview for editing, rendering, and comparison. For an animated PNG it uses the default image, or the first frame if there is no separate default image. The outline accepts up to 128 points. **Undo**, **Redo**, and the reset controls cover both the outline and the grid. **Move outline** moves every point together. At higher zoom levels, turn on **Pan** to drag the view. **Download PNG** saves the current render.

After outlining the floor, choose **Calibrate and arrange** to work on one photo. Enter approximate room dimensions and mark at least five architectural edge segments, including a horizontal and a vertical on the far wall and a floor seam along a side wall. **Fit camera from edges** reports the pixel error. Mark other visible segments with **Check only** to measure their deviation from the fitted guides without changing the camera. **Place the bed** moves the bed along the floor, and **Render floor and bed** projects both changes from the fitted view. Compare the arrangement with the original and download the result as a PNG. The scale is approximate, and the calibration is kept for the current editing session.

Choose **Edit with masks** to describe a renovation in a prompt. Outline and add editable regions for finishes and furnishings, and protected regions for doors, windows, and visible wall seams. **Generate with OpenAI** sends the prepared photo, editable-area overlay, and prompt to the Images API when `OPENAI_API_KEY` is set in the backend environment. Alternatively, open **Use an edited photo** and import a static edited JPG, 8-bit PNG, or WebP with matching framing and aspect ratio and use **Apply masks to imported image**. Convert HDR or linear-color PNGs to sRGB first. The styled PNG has the original size. The compositor uses the original pixels in every protected area and everywhere outside the edit regions. Inspect newly revealed surfaces with the before/after slider. Turn off **Feather mask edges** for a crisp join at a door frame or baseboard.

To redesign through a signed-in Codex CLI session, open **Export for Codex CLI** in **Edit with masks**, then choose **Download Codex plan** and **Download prepared photo**. Run [`$same-angle-redesign`](.agents/skills/same-angle-redesign/SKILL.md) with those files and a private output directory. The CLI checks that the photo matches the plan before generation and saves the styled PNG and comparison automatically.

To generate from the browser using your ChatGPT plan, install Codex CLI and run `codex login` once. From the repository root, start the app with `ENABLE_CODEX_IMAGEGEN=1 bun run dev` and open the localhost URL printed by Vite. In **Edit with masks**, enter the prompt, add an editable and a protected region, then choose **Generate with Codex**. The signed-in Codex CLI sends a prepared photo and guide to OpenAI and returns one image. Same Angle composites it locally and opens the before/after slider. The setting is off on a regular start. The renderer handles one Codex generation at a time. Each CLI step has a ten-minute deadline. A room redesign can include layout planning, visual review and one retry. **Stop waiting** cancels the local Codex job in the redesign studio. In **Edit with masks**, it closes the browser request while the job can still finish.

Choose **Quick floor edit** and **Apply floor edit** to preview light oak locally. The prefilled instruction also works in Polish as “Zmień podłogę na jasny dąb”. The automatic suggestion works best with a clearly separated floor and two visible, converging side edges. When the evidence is incomplete, the editor asks you to check the outline or align the grid. An existing outline and grid can be reused.

Room analysis uses [SegFormer-B5 ADE20K (640 × 640 ONNX weights)](https://huggingface.co/Xenova/segformer-b5-finetuned-ade-640-640/blob/main/onnx/model.onnx) to mark visible walls on the photo. MoGe estimates depth, planes and seams for the 3D view. Install the `floor-vision` extra in the model runtime and place the ONNX file beside the depth checkpoint as `segformer-b5-ade.onnx`. An explicit `ROOM_LABEL_MODEL_FILE` takes precedence. Installations with only the older `segformer-b0-ade.onnx` use B0. Without either checkpoint the studio can still project the geometric planes.

For an optional local floor model, keep the [Fast-SCNN ONNX checkpoint and its `.onnx.data` file](https://github.com/Tanishjain-glitch/-Floor-Segmentation/tree/3bcf16b6427ea8b69fd4a326880a02a3844c7820/weights) together outside the repository. From the repository root, run:

```sh
uv sync --project backend --locked --extra floor-vision
UV_NO_SYNC=1 FLOOR_MODEL_FILE=/absolute/path/to/fast_scnn_floor.onnx bun run dev
```

The optional dependencies were tested on Apple Silicon. The locked OpenCV wheel requires macOS 15 or later on Apple Silicon, and the locked ONNX Runtime package has no Intel macOS wheel. The model suggests the visible floor on the local CPU. The grid uses straight boundaries found in both the mask and the photo. The editor asks for a manual outline when the model cannot corroborate the suggestion with visible boundaries. It keeps a supported outline and opens grid alignment when the proposed grid fails the renderer's projection checks.

After outlining a floor, choose **Quick floor edit** and **Review floor mask** to mark protected areas around thresholds, trim, and furniture. The review applies to the current photo and outline for this session. Keep the floor grid aligned and use the same review when rendering from the grid editor.

Optional depth suggestions use [MoGe-2 ViT-L Normal](https://huggingface.co/Ruicheng/moge-2-vitl-normal) with the [MoGe 2.0 inference code](https://github.com/microsoft/MoGe/tree/925b8ed835a7a9cdb7578ba15c658a0afc969030). Keep the checkpoint outside Git and install the model in a separate Python environment with the backend dependencies. From the repository root, start the backend with that environment:

```sh
PYTHONPATH="$PWD/backend/src:$MOGE_SOURCE" HF_HUB_OFFLINE=1 \
  DEPTH_MODEL_FILE=/absolute/path/to/model.pt \
  /absolute/path/to/model-env/bin/python -m uvicorn same_angle.api:app --host 127.0.0.1 --port 8765
```

In another terminal, run `bun run --filter @same-angle/frontend dev`. **Suggest protection with depth** marks off-plane pixels in orange. Use **Protect the suggested areas** to keep those pixels from the source image, or mark protected areas by hand. Check room boundaries and gaps in the floor mask in the review. The suggestions only affect pixels inside the outline.

Use **Check perspective** beside a comparison to mark the same edge on the source and result. Include the two endpoints and a middle point near the mask boundary. Mark edges in two directions to check both. The readout shows the largest marked-point shift in fit-to-window pixels and the largest change in angle. A shifted marked edge labels the result as a sketch and changes the download name.

To load an existing private environment file for local generation, start the backend with `UV_ENV_FILE=/absolute/path/to/your.env bun run dev` from `backend/` and start `bun run dev` separately from `frontend/`. Set `OPENAI_API_KEY` in the private file and keep it outside Git. **Edit with masks** shows whether the local backend has a key configured.

Choose **Preview a bed** to arrange a shared bed on one or two photos. Fit each camera, then open **Floor plan** to enter room and bed dimensions, check wall clearance, and move or rotate the bed. The default room dimensions are illustrative. The views and PNG snapshots display **Skala orientacyjna**.

Use **Download scene** to save the room, bed, and camera settings as JSON. To resume, open the same photos in the same order and choose **Load scene**. Scene files store photo names, dimensions, and content fingerprints. Use **Download view PNG** in each view to export the projected bed at the photo’s working resolution. View exports need at least 128 × 40 px to fit the scale label.

Open **Saved projects** to resume a saved room or delete it together with its stored images and analysis. Project storage is local to the address where you opened the editor. Render a saved draft again to get a new PNG.

Run `bun run check` for formatting, lint, type checks, frontend and Python tests, and the frontend production build. See [Contributing](CONTRIBUTING.md) for individual commands.

See the [architecture](docs/architecture.md) for the workspace boundaries and the [visual evaluation plan](evals/README.md) for the first room trial.
