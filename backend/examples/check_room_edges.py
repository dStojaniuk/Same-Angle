"""Replay a studio plan against local images without starting a generator."""

import argparse
import json
from dataclasses import asdict
from pathlib import Path

from PIL import Image, ImageOps

from same_angle.architecture_guards import GuideStroke
from same_angle.edge_checks import measure_edges
from same_angle.redesign_guides import PerspectiveEdge, RedesignPlan


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("plan", type=Path)
    parser.add_argument("original", type=Path)
    parser.add_argument("candidates", type=Path, nargs="+")
    args = parser.parse_args()
    plan = RedesignPlan.model_validate_json(args.plan.read_text())
    lines = tuple(
        GuideStroke(index, guide.kind, guide.edge)
        for index, guide in enumerate(plan.guides, 1)
        if isinstance(guide, PerspectiveEdge) and guide.kind == "fixed"
    )
    if not lines or plan.refining:
        parser.error("Provide a full design plan with at least one fixed edge.")
    with Image.open(args.original) as image:
        source = ImageOps.exif_transpose(image)
    for path in args.candidates:
        with Image.open(path) as image:
            candidate = ImageOps.exif_transpose(image)
        if source.size != candidate.size:
            parser.error(f"{path.name} does not match the oriented source dimensions.")
        checks = measure_edges(source, candidate, lines)
        print(
            json.dumps(
                {
                    "candidate": path.name,
                    "size": source.size,
                    "edges": [
                        {
                            **asdict(edge),
                            "status": "uncertain"
                            if edge.offset_px is None
                            else "shifted"
                            if edge.shifted
                            else "within_tolerance",
                        }
                        for edge in checks
                    ],
                }
            )
        )


if __name__ == "__main__":
    main()
