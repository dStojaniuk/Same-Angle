import type { RoomEdge } from "./roomRedesign";

const analysisSize = 1024;
const sampleCount = 24;
const bandCount = 3;

export async function readGuidePixels(photoUrl: string): Promise<ImageData> {
  const image = new Image();
  image.src = photoUrl;
  await image.decode();

  const scale = Math.min(1, analysisSize / Math.max(image.naturalWidth, image.naturalHeight));
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(image.naturalWidth * scale));
  canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
  const context = canvas.getContext("2d");
  if (!context) throw new Error("The photo could not be read for alignment.");

  context.drawImage(image, 0, 0, canvas.width, canvas.height);
  return context.getImageData(0, 0, canvas.width, canvas.height);
}

function luminanceAt(image: ImageData, x: number, y: number): number {
  const { data, width, height } = image;
  const left = Math.max(0, Math.min(width - 1, x - 0.5));
  const top = Math.max(0, Math.min(height - 1, y - 0.5));
  const x0 = Math.floor(left);
  const y0 = Math.floor(top);
  const x1 = Math.min(x0 + 1, width - 1);
  const y1 = Math.min(y0 + 1, height - 1);

  function luminance(column: number, row: number): number {
    const i = (row * width + column) * 4;
    return data[i] * 0.21 + data[i + 1] * 0.72 + data[i + 2] * 0.07;
  }

  const xPart = left - x0;
  const yPart = top - y0;
  const upper = luminance(x0, y0) * (1 - xPart) + luminance(x1, y0) * xPart;
  const lower = luminance(x0, y1) * (1 - xPart) + luminance(x1, y1) * xPart;
  return upper * (1 - yPart) + lower * yPart;
}

export function alignRoomEdge(image: ImageData, edge: RoomEdge): RoomEdge | undefined {
  const { width, height } = image;
  const [[startX, startY], [endX, endY]] = edge.map(([x, y]) => [x * width, y * height] as const);
  const dx = endX - startX;
  const dy = endY - startY;
  const length = Math.hypot(dx, dy);
  if (length < 24) return;

  const normalX = -dy / length;
  const normalY = dx / length;
  const radius = Math.max(3, Math.min(10, Math.round(Math.min(width, height) * 0.015)));
  const maxTilt = Math.max(2, length * 0.055);
  const fits: { startOffset: number; endOffset: number; score: number; polarity: number }[] = [];

  function contrast(startOffset: number, endOffset: number): number {
    const bands = [0, 0, 0];
    let positive = 0;
    let negative = 0;
    for (let i = 0; i < sampleCount; i++) {
      const t = (i + 1) / (sampleCount + 1);
      const offset = (1 - t) * startOffset + t * endOffset;
      const x = startX + t * dx + normalX * offset;
      const y = startY + t * dy + normalY * offset;
      const distance = 1.5;
      const gradient =
        luminanceAt(image, x + distance * normalX, y + distance * normalY) -
        luminanceAt(image, x - distance * normalX, y - distance * normalY);
      bands[Math.floor((i * bandCount) / sampleCount)] += gradient;
      if (gradient >= 5) positive++;
      if (gradient <= -5) negative++;
    }

    // A cabinet seam or grout fragment should not move a line supported along its length.
    const direction = positive >= negative ? 1 : -1;
    if (Math.max(positive, negative) < sampleCount * 0.75) return 0;
    const weakestBand = Math.min(
      ...bands.map((sum) => (direction * sum * bandCount) / sampleCount),
    );
    return direction * Math.max(0, weakestBand);
  }

  function shifted(x: number, y: number, offset: number): [number, number] {
    return [x + normalX * offset, y + normalY * offset];
  }

  for (let startOffset = -radius; startOffset <= radius; startOffset++) {
    for (let endOffset = -radius; endOffset <= radius; endOffset++) {
      const tilt = Math.abs(startOffset - endOffset);
      if (tilt > maxTilt) continue;
      const endpoints = [shifted(startX, startY, startOffset), shifted(endX, endY, endOffset)];
      if (endpoints.some(([x, y]) => x < 0 || x > width || y < 0 || y > height)) continue;

      const response = contrast(startOffset, endOffset);
      const support = Math.abs(response);
      if (support < 10) continue;
      const shift = (Math.abs(startOffset) + Math.abs(endOffset)) / 2;
      fits.push({
        startOffset,
        endOffset,
        score: support - shift - tilt * 0.5,
        polarity: Math.sign(response),
      });
    }
  }

  fits.sort((a, b) => b.score - a.score);
  const best = fits[0];
  if (!best || best.score < Math.abs(contrast(0, 0)) + 5) return;

  const competingEdge = fits.some(({ startOffset, endOffset, score, polarity }) => {
    const separation = Math.max(
      Math.abs(startOffset - best.startOffset),
      Math.abs(endOffset - best.endOffset),
    );
    // Opposite gradients can mark both sides of a single narrow strip of trim.
    return separation >= (polarity === best.polarity ? 4 : 1) && score >= best.score * 0.85;
  });
  if (competingEdge) return;

  const [firstX, firstY] = shifted(startX, startY, best.startOffset);
  const [lastX, lastY] = shifted(endX, endY, best.endOffset);
  return [
    [firstX / width, firstY / height],
    [lastX / width, lastY / height],
  ];
}
