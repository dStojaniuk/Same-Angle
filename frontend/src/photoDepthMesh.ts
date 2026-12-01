import type { DepthPreview } from "./roomRedesign";

type Vertex = { u: number; v: number; x: number; y: number; z: number };
type Projected = { x: number; y: number; z: number };

export function photoDepthMesh(preview: DepthPreview) {
  const {
    cols,
    rows,
    depths,
    camera: [fx, fy, cx, cy],
  } = preview;
  const valid = depths.filter((z) => z > 0).sort((a, b) => a - b);
  const pivot = valid[Math.floor(valid.length / 2)];
  const vertices: Vertex[] = depths.map((z, i) => {
    const u = (i % cols) / (cols - 1);
    const v = Math.floor(i / cols) / (rows - 1);
    return { u, v, x: ((u - cx) * z) / fx, y: ((v - cy) * z) / fy, z };
  });
  const triangles: number[][] = [];
  function add(a: number, b: number, c: number) {
    const near = Math.min(depths[a], depths[b], depths[c]);
    const far = Math.max(depths[a], depths[b], depths[c]);
    // Do not stretch foreground furniture across a depth break onto the wall.
    if (near > 0 && far < near * 1.28) triangles.push([a, b, c]);
  }
  for (let y = 0; y < rows - 1; y++) {
    for (let x = 0; x < cols - 1; x++) {
      const i = y * cols + x;
      add(i, i + 1, i + cols);
      add(i + cols + 1, i + cols, i + 1);
    }
  }

  return function draw(
    screen: CanvasRenderingContext2D,
    photo: HTMLImageElement,
    width: number,
    height: number,
    yaw: number,
    tilt: number,
  ) {
    const cos = Math.cos(yaw),
      sin = Math.sin(yaw),
      level = Math.cos(tilt),
      pitch = Math.sin(tilt);
    const projected: Projected[] = vertices.map(({ x, y, z }) => {
      const depth = (z - pivot) * cos - x * sin;
      const rotatedZ = pivot + depth * level + y * pitch;
      return {
        x: width * (0.5 + ((fx * (x * cos + (z - pivot) * sin)) / rotatedZ + cx - 0.5) * 0.84),
        y: height * (0.5 + ((fy * (y * level - depth * pitch)) / rotatedZ + cy - 0.5) * 0.84),
        z: rotatedZ,
      };
    });
    const depth = ([a, b, c]: number[]) => projected[a].z + projected[b].z + projected[c].z;
    const sw = photo.naturalWidth / (cols - 1),
      sh = photo.naturalHeight / (rows - 1);
    for (const [a, b, c] of triangles
      .slice()
      .sort((first, second) => depth(second) - depth(first))) {
      const origin = projected[a],
        horizontal = projected[b],
        vertical = projected[c];
      if (Math.min(origin.z, horizontal.z, vertical.z) < pivot * 0.05) continue;
      const sx = vertices[a].u * photo.naturalWidth,
        sy = vertices[a].v * photo.naturalHeight;
      const sign = b > a ? 1 : -1;
      const xx = (horizontal.x - origin.x) / (sign * sw),
        xy = (horizontal.y - origin.y) / (sign * sw);
      const yx = (vertical.x - origin.x) / (sign * sh),
        yy = (vertical.y - origin.y) / (sign * sh);
      screen.save();
      screen.beginPath();
      const centerX = (origin.x + horizontal.x + vertical.x) / 3,
        centerY = (origin.y + horizontal.y + vertical.y) / 3;
      for (const [index, point] of [origin, horizontal, vertical].entries()) {
        // Slight overlap keeps antialiasing from outlining every texture triangle.
        const dx = point.x - centerX,
          dy = point.y - centerY,
          length = Math.max(1, Math.hypot(dx, dy));
        const x = point.x + (dx / length) * 0.65,
          y = point.y + (dy / length) * 0.65;
        if (index === 0) screen.moveTo(x, y);
        else screen.lineTo(x, y);
      }
      screen.closePath();
      screen.clip();
      screen.transform(xx, xy, yx, yy, origin.x, origin.y);
      const left = Math.max(0, sx + Math.min(0, sign * sw) - 2);
      const top = Math.max(0, sy + Math.min(0, sign * sh) - 2);
      const w = Math.min(photo.naturalWidth - left, sw + 4),
        h = Math.min(photo.naturalHeight - top, sh + 4);
      screen.drawImage(photo, left, top, w, h, left - sx, top - sy, w, h);
      screen.restore();
    }
  };
}
