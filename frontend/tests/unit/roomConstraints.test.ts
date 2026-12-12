import { expect, test } from "@playwright/test";

import { alignConnectedGuides, remainingEstimates } from "../../src/roomConstraints";
import type { RoomGuide, RoomEdge } from "../../src/roomRedesign";

test("moving one snapped edge preserves the junction without changing saved render guides", () => {
  const guides: RoomGuide[] = [
    {
      kind: "fixed",
      edge: [
        [0.3, 0.2],
        [0.3, 0.6],
      ],
    },
    {
      kind: "direction",
      edge: [
        [0.1, 0.7],
        [0.3, 0.6],
      ],
    },
    {
      kind: "direction",
      edge: [
        [0.3, 0.6],
        [0.6, 0.6],
      ],
    },
    { kind: "clearance", region: [0.3, 0.6, 0.7, 0.9] },
  ];
  const aligned: RoomEdge = [
    [0.31, 0.2],
    [0.31, 0.6],
  ];
  expect(alignConnectedGuides(guides, 0, aligned)).toEqual([
    { kind: "fixed", edge: aligned },
    {
      kind: "direction",
      edge: [
        [0.1, 0.7],
        [0.31, 0.6],
      ],
    },
    {
      kind: "direction",
      edge: [
        [0.31, 0.6],
        [0.6, 0.6],
      ],
    },
    guides[3],
  ]);
  expect(guides[0]).toEqual({
    kind: "fixed",
    edge: [
      [0.3, 0.2],
      [0.3, 0.6],
    ],
  });
});

test("only overlapping estimates are superseded, regardless of endpoint order", () => {
  const edges: RoomEdge[] = [
    [
      [0.3, 0.8],
      [0.31, 0.5],
    ],
    [
      [0.3, 0.9],
      [0.3, 0.99],
    ],
    [
      [0.1, 0.4],
      [0.7, 0.4],
    ],
    [
      [0.5, 0.4],
      [0.5, 0.8],
    ],
  ];
  expect(
    remainingEstimates(edges, [
      {
        kind: "fixed",
        edge: [
          [0.3, 0.2],
          [0.3, 0.6],
        ],
      },
    ]),
  ).toEqual(edges.slice(1));
});

test("rejects an alignment that would collapse a connected line", () => {
  const guides: RoomGuide[] = [
    {
      kind: "fixed",
      edge: [
        [0.3, 0.2],
        [0.3, 0.6],
      ],
    },
    {
      kind: "direction",
      edge: [
        [0.3, 0.6],
        [0.31, 0.6],
      ],
    },
  ];
  expect(
    alignConnectedGuides(guides, 0, [
      [0.31, 0.2],
      [0.31, 0.6],
    ]),
  ).toBe(guides);
});
