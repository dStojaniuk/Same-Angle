# Visual evaluation

Run the offline checks first. From `backend/`, run `uv run --locked pytest -q tests/test_room_constraints.py` for shifts, tilt, missing evidence, incomplete requirement reviews and selection between two drafts. Run `bun run test` from `frontend/` for snapped corners and conflicting estimates. Chromium tests use synthetic rooms and simulated provider responses.

## Replay saved images locally

Keep private photographs, plans and renders outside Git. Save a JSON plan in a private folder with normalized coordinates measured on the oriented original. Use the same plan for every candidate. For example, a vertical seam running down the middle of a synthetic wall would use this plan.

```json
{
  "prompt": "Replace the wall finish",
  "guides": [{ "kind": "fixed", "edge": [[0.5, 0.1], [0.5, 0.9]] }]
}
```

From `backend/`, run the following command with paths to your files.

```sh
uv run --locked python -m examples.check_room_edges PLAN.json SOURCE.jpg SOURCE.jpg FIRST.png RETRY.png
```

Each JSON line reports a candidate in the original frame. Check the original against itself first. A reliable contrast match should have zero displacement. An uncertain line needs manual verification even on the original. The checker samples three bands along a fixed line, reports the largest median displacement across those bands and estimates tilt. The pilot flags 2 source pixels or 2 degrees. The search radius is 1% of the longer side, limited to 8–16 pixels. Large shifts or occlusions may yield no reliable match. These units differ from the manual editor's display pixels. A matching contrast edge can belong to a different object.

## Compare changes to the generator

Use the same source, brief, requirements, guides and furniture choices for each approach. Keep the first render and retry separate. Record the version, provider, time, corrections and outcome per requirement. Mark each edge as within tolerance, shifted or uncertain. Count uncertain results separately. Check the original and the proposed design on the slider before accepting either.

| Case | Preserve | Requested change | Reject when |
| --- | --- | --- | --- |
| Kitchen | Sink corner, opening, window, radiator clearance | Induction, concealed hood, new floor, remove peninsula | A wall disappears, cabinetry blocks the window area or a requirement is lost |
| Bedroom | Wardrobe function, sill and exposed pipes | Replace major furniture | Only finishes change or storage is lost |
| Living room | Floor seam below baseboard, window and passage | Change layout and floor | A guide follows the top of the trim or a piece blocks access |

Compare at least three first attempts per scene. Reserve a separate home for evaluation after tuning. Report first-attempt acceptance, new violations on retry, missed defects and time to an acceptable result. A better result on a single kitchen does not establish general reliability.

For the manual floor tool, check both views of the same room. Inspect the mask boundaries and the projected grid before comparing each render with the source on the slider. Both views must pass.
