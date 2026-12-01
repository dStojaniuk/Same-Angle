import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent } from "react";

import { photoDepthMesh } from "./photoDepthMesh";
import type { RoomGeometry } from "./roomRedesign";

const initialView = { yaw: -0.11, tilt: 0.035 };
const clamp = (n: number, max: number) => Math.max(-max, Math.min(max, n));

type Angle = { yaw: number; tilt: number };

export function RoomStructure({
  geometry,
  photoUrl,
}: {
  geometry: RoomGeometry;
  photoUrl: string;
}) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const drag = useRef<{ x: number; y: number; angle: Angle } | null>(null);
  const [angle, setAngle] = useState<Angle>(initialView);

  const [photo, setPhoto] = useState<HTMLImageElement>();
  const [planesOnly, setPlanesOnly] = useState(false);
  const drawMesh = useMemo(
    () => geometry.depthPreview && photoDepthMesh(geometry.depthPreview),
    [geometry],
  );
  const textured = !planesOnly && photo && drawMesh;

  useEffect(() => {
    const image = new Image();
    image.onload = () => setPhoto(image);
    image.src = photoUrl;
    return () => {
      image.onload = null;
    };
  }, [photoUrl]);

  useEffect(() => {
    const element = canvas.current;
    const context = element?.getContext("2d");
    if (!element || !context) return;

    function draw(target: HTMLCanvasElement, screen: CanvasRenderingContext2D) {
      const { width, height } = target.getBoundingClientRect();
      if (!width || !height) return;
      const ratio = Math.min(devicePixelRatio, 2);
      target.width = Math.round(width * ratio);
      target.height = Math.round(height * ratio);
      screen.scale(ratio, ratio);
      screen.clearRect(0, 0, width, height);

      if (textured) {
        textured(screen, photo, width, height, angle.yaw, angle.tilt);
        return;
      }

      const cosine = Math.cos(angle.yaw);
      const sine = Math.sin(angle.yaw);
      const tilt = Math.sin(angle.tilt);
      const level = Math.cos(angle.tilt);
      const polygons = geometry.surfaces.map((surface) => ({
        kind: surface.kind,
        points: surface.vertices.map(([x, y, z]) => {
          const horizontal = x * cosine + z * sine;
          const depth = z * cosine - x * sine;
          return { x: horizontal, y: y * level - depth * tilt, depth: y * tilt + depth * level };
        }),
      }));
      const points = polygons.flatMap((polygon) => polygon.points);
      if (!points.length) return;
      const left = Math.min(...points.map(({ x }) => x));
      const right = Math.max(...points.map(({ x }) => x));
      const top = Math.min(...points.map(({ y }) => y));
      const bottom = Math.max(...points.map(({ y }) => y));
      const scale = Math.min((width * 0.78) / (right - left), (height * 0.76) / (bottom - top));
      if (!Number.isFinite(scale)) return;
      const averageDepth = (polygon: (typeof polygons)[number]) =>
        polygon.points.reduce((sum, point) => sum + point.depth, 0) / polygon.points.length;

      for (const polygon of polygons.sort((a, b) => averageDepth(b) - averageDepth(a))) {
        screen.beginPath();
        polygon.points.forEach(({ x, y }, index) => {
          const px = width / 2 + (x - (left + right) / 2) * scale;
          const py = height / 2 + (y - (top + bottom) / 2) * scale;
          if (index === 0) screen.moveTo(px, py);
          else screen.lineTo(px, py);
        });
        screen.closePath();
        screen.fillStyle = polygon.kind === "floor" ? "#527a68" : "#c3cec0";
        screen.globalAlpha = 0.83;
        screen.fill();
        screen.globalAlpha = 1;
        screen.strokeStyle = "#29483d";
        screen.lineWidth = 1.4;
        screen.stroke();
      }
    }

    draw(element, context);
    const observer = new ResizeObserver(() => draw(element, context));
    observer.observe(element);
    return () => observer.disconnect();
  }, [angle, geometry, photo, textured]);

  function move(event: PointerEvent<HTMLCanvasElement>) {
    if (!drag.current) return;
    const { x, y, angle } = drag.current;
    setAngle({
      yaw: clamp(angle.yaw + (event.clientX - x) / 450, textured ? 0.43 : Math.PI),
      tilt: clamp(angle.tilt + (event.clientY - y) / 500, textured ? 0.25 : 1),
    });
  }

  function rotate(event: KeyboardEvent<HTMLCanvasElement>) {
    if (!["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"].includes(event.key)) return;
    event.preventDefault();
    const dx = event.key === "ArrowLeft" ? -0.06 : event.key === "ArrowRight" ? 0.06 : 0;
    const dy = event.key === "ArrowUp" ? -0.05 : event.key === "ArrowDown" ? 0.05 : 0;
    setAngle(({ yaw, tilt }) => ({
      yaw: clamp(yaw + dx, textured ? 0.43 : Math.PI),
      tilt: clamp(tilt + dy, textured ? 0.25 : 1),
    }));
  }

  return (
    <>
      <canvas
        ref={canvas}
        className="structure-canvas"
        tabIndex={0}
        aria-label="Approximate room in 3D. Drag or use the arrow keys to rotate."
        onPointerDown={(event) => {
          if (!event.isPrimary || event.button !== 0) return;
          event.currentTarget.setPointerCapture(event.pointerId);
          drag.current = { x: event.clientX, y: event.clientY, angle };
        }}
        onPointerMove={move}
        onLostPointerCapture={() => (drag.current = null)}
        onKeyDown={rotate}
      />
      <div className="model-controls">
        <span>Drag to rotate</span>
        {drawMesh && geometry.surfaces.length > 0 && (
          <button
            type="button"
            aria-pressed={planesOnly}
            onClick={() => setPlanesOnly(!planesOnly)}
          >
            Planes only
          </button>
        )}
        <button type="button" onClick={() => setAngle(initialView)}>
          Reset view
        </button>
      </div>
    </>
  );
}
