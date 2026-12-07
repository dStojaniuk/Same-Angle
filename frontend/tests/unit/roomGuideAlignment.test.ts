import { expect, test } from "@playwright/test";

import { alignRoomEdge } from "../../src/roomGuideAlignment";
import type { RoomEdge } from "../../src/roomRedesign";

const width = 512;
const height = 384;
const markedEdge: RoomEdge = [
  [0.5, 0.1],
  [0.5, 0.9],
];

function grayscale(luminance: (x: number, y: number) => number): ImageData {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 4;
      data.fill(luminance(x, y), i, i + 3);
      data[i + 3] = 255;
    }
  }
  return { width, height, data, colorSpace: "srgb" };
}

test("does not pull the guide onto either edge of a nearby trim with symmetric contrast", () => {
  const trim = grayscale((x) => (x >= 252 && x < 260 ? 220 : 40));

  expect(alignRoomEdge(trim, markedEdge)).toBeUndefined();
});

test("does not move the guide onto a high-contrast detail crossing only its middle", () => {
  const detail = grayscale((x, y) => (x > 259 && y > 115 && y < 260 ? 225 : 40));

  expect(alignRoomEdge(detail, markedEdge)).toBeUndefined();
});

test("keeps the marked guide when two equally strong edges cross at its midpoint", () => {
  const edges = grayscale((x, y) => {
    const offset = (6 * (y + 0.5 - height / 2)) / (height * 0.4);
    const coverage = (edge: number) => Math.min(1, Math.max(0, x + 1 - edge));
    return 40 + 90 * coverage(width / 2 + offset) + 90 * coverage(width / 2 - offset);
  });

  expect(alignRoomEdge(edges, markedEdge)).toBeUndefined();
});

test("keeps a guide centered on thin symmetric trim", () => {
  const trim = grayscale((x) => (x >= 255 && x < 257 ? 220 : 40));

  expect(alignRoomEdge(trim, markedEdge)).toBeUndefined();
});
