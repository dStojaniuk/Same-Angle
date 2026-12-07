import {
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type MouseEvent,
  type PointerEvent,
} from "react";

import { clientToPhoto, limitToPhoto, type PhotoSize, type Point } from "./outline";
import type { GuideKind, RoomEdge, RoomGuide } from "./roomRedesign";

const arrowSteps = new Map([
  ["ArrowLeft", { x: -1, y: 0 }],
  ["ArrowRight", { x: 1, y: 0 }],
  ["ArrowUp", { x: 0, y: -1 }],
  ["ArrowDown", { x: 0, y: 1 }],
]);

function guideBetween(kind: GuideKind, start: RoomEdge[number], end: RoomEdge[number]): RoomGuide {
  if (kind !== "clearance") return { kind, edge: [start, end] };

  return {
    kind,
    region: [
      Math.min(start[0], end[0]),
      Math.min(start[1], end[1]),
      Math.max(start[0], end[0]),
      Math.max(start[1], end[1]),
    ],
  };
}

export function RoomGuideOverlay({
  guides = [],
  estimatedEdges = [],
  preview,
  selectedIndex,
  alignedEdge,
}: {
  guides?: RoomGuide[];
  estimatedEdges?: RoomEdge[];
  preview?: RoomGuide;
  selectedIndex?: number;
  alignedEdge?: RoomEdge;
}) {
  if (!guides.length && !estimatedEdges.length && !preview) return null;

  const selected = selectedIndex !== undefined ? guides[selectedIndex] : undefined;
  const proposed =
    selected && selected.kind !== "clearance" && alignedEdge
      ? { kind: selected.kind, edge: alignedEdge }
      : undefined;

  return (
    <svg
      className="studio-reference-lines"
      data-adjusting={selected !== undefined || undefined}
      viewBox="0 0 1 1"
      preserveAspectRatio="none"
      aria-hidden="true"
    >
      {estimatedEdges.map(([[x1, y1], [x2, y2]], index) => (
        <line
          key={`estimate-${index}`}
          data-kind="estimated"
          x1={x1}
          y1={y1}
          x2={x2}
          y2={y2}
          vectorEffect="non-scaling-stroke"
        />
      ))}
      {proposed && (
        <line
          data-kind={proposed.kind}
          data-alignment="proposed"
          x1={proposed.edge[0][0]}
          y1={proposed.edge[0][1]}
          x2={proposed.edge[1][0]}
          y2={proposed.edge[1][1]}
          vectorEffect="non-scaling-stroke"
        />
      )}
      {(preview ? [...guides, preview] : guides).map((guide, index) => {
        if (guide.kind === "clearance") {
          const [left, top, right, bottom] = guide.region;
          return (
            <rect
              key={index}
              data-kind={guide.kind}
              data-selected={index === selectedIndex || undefined}
              x={left}
              y={top}
              width={right - left}
              height={bottom - top}
              vectorEffect="non-scaling-stroke"
            />
          );
        }
        const [[x1, y1], [x2, y2]] = guide.edge;
        return (
          <line
            key={index}
            data-kind={guide.kind}
            data-selected={index === selectedIndex || undefined}
            data-alignment={index === selectedIndex && proposed ? "current" : undefined}
            x1={x1}
            y1={y1}
            x2={x2}
            y2={y2}
            vectorEffect="non-scaling-stroke"
          />
        );
      })}
    </svg>
  );
}

type Endpoint = RoomEdge[number];
type Cursor = { point: Point; snapped?: Endpoint };
type Zoom = "fit" | "aim" | "detail";
type Pan = { pointerId: number; pointer: Point; scroll: Point; moved: boolean };

const snapRadiusCssPx = 8;
const snapRadiusPhotoPx = 12;
const panThresholdCssPx = 5;

function normalized(point: Point, photo: PhotoSize): Endpoint {
  return [
    Math.round((point.x / photo.width) * 10000) / 10000,
    Math.round((point.y / photo.height) * 10000) / 10000,
  ];
}

function nearestEndpoint(
  point: Point,
  guides: RoomGuide[],
  photo: PhotoSize,
  display: PhotoSize,
): Endpoint | undefined {
  let nearest: Endpoint | undefined;
  let distance = snapRadiusCssPx;
  for (const guide of guides) {
    if (guide.kind === "clearance") continue;
    for (const endpoint of guide.edge) {
      const dx = endpoint[0] * photo.width - point.x;
      const dy = endpoint[1] * photo.height - point.y;
      if (Math.hypot(dx, dy) > snapRadiusPhotoPx) continue;
      const screenDistance = Math.hypot(
        (dx / photo.width) * display.width,
        (dy / photo.height) * display.height,
      );
      if (screenDistance > distance || (screenDistance === distance && nearest)) continue;
      nearest = endpoint;
      distance = screenDistance;
    }
  }
  return nearest;
}

function scrollToKeepVisible(pixel: number, current: number, size: number): number {
  const margin = 16;
  return Math.max(pixel - size + margin, Math.min(pixel - margin, current));
}

export function RoomGuideMarker({
  kind,
  photo,
  guides,
  onGuide,
  onFinish,
}: {
  kind: GuideKind;
  photo: PhotoSize & { url: string };
  guides: RoomGuide[];
  onGuide: (guide: RoomGuide) => void;
  onFinish: () => void;
}) {
  const [start, setStart] = useState<Endpoint>();
  const [cursor, setCursor] = useState<Cursor>();
  const [tooShort, setTooShort] = useState(false);
  const [zoom, setZoom] = useState<Zoom>("fit");
  const marker = useRef<HTMLButtonElement>(null);
  const viewport = useRef<HTMLDivElement>(null);
  const zoomCenter = useRef<Point>(null);
  const pan = useRef<Pan>(null);
  const suppressPointerClick = useRef(false);

  const position = cursor?.point ?? { x: photo.width / 2, y: photo.height / 2 };
  const snapped = zoom === "aim" ? undefined : cursor?.snapped;
  const endpoint = snapped ?? normalized(position, photo);
  const instructions =
    kind === "clearance"
      ? ["Mark the first corner", "Mark the opposite corner", "Choose a wider and taller area."]
      : [
          kind === "fixed" ? "Mark a fixed edge" : "Mark a surface direction",
          "Mark the second endpoint",
          "Choose an endpoint farther away.",
        ];

  useLayoutEffect(() => {
    marker.current?.focus({ preventScroll: true });
  }, []);

  useLayoutEffect(() => {
    const view = viewport.current;
    const surface = marker.current;
    const center = zoomCenter.current;
    if (zoom !== "detail" || !view || !surface || !center) return;

    view.scrollTo({
      left: (center.x / photo.width) * surface.clientWidth - view.clientWidth / 2,
      top: (center.y / photo.height) * surface.clientHeight - view.clientHeight / 2,
    });
  }, [zoom, photo.width, photo.height]);

  function locate(point: Point, display: PhotoSize, free: boolean): Cursor {
    const bounded = limitToPhoto(point, photo);
    const snapped =
      kind === "clearance" || zoom === "aim" || free
        ? undefined
        : nearestEndpoint(bounded, guides, photo, display);
    return { point: bounded, snapped };
  }

  function pointerLocation(event: MouseEvent<HTMLButtonElement> | PointerEvent<HTMLButtonElement>) {
    const rect = event.currentTarget.getBoundingClientRect();
    const point = clientToPhoto({ x: event.clientX, y: event.clientY }, rect, photo);
    return locate(point, rect, event.altKey);
  }

  function markPoint(event: MouseEvent<HTMLButtonElement>) {
    if (event.detail !== 0 && suppressPointerClick.current) return;

    const next =
      event.detail === 0
        ? locate(position, event.currentTarget.getBoundingClientRect(), event.altKey)
        : pointerLocation(event);
    setCursor(next);
    if (zoom === "aim") {
      zoomCenter.current = next.point;
      setZoom("detail");
      return;
    }

    const end = next.snapped ?? normalized(next.point, photo);
    if (!start) {
      setStart(end);
      setTooShort(false);
      return;
    }
    const width = Math.abs(end[0] - start[0]) * photo.width;
    const height = Math.abs(end[1] - start[1]) * photo.height;
    const size = kind === "clearance" ? Math.min(width, height) : Math.hypot(width, height);
    if (size < 8) {
      setTooShort(true);
      return;
    }
    onGuide(guideBetween(kind, start, end));
    setStart(undefined);
    setTooShort(false);
  }

  function startPan(event: PointerEvent<HTMLButtonElement>) {
    if (!event.isPrimary || event.button !== 0) return;
    suppressPointerClick.current = false;
    const view = viewport.current;
    if (zoom !== "detail" || !view || event.pointerType !== "mouse") return;

    pan.current = {
      pointerId: event.pointerId,
      pointer: { x: event.clientX, y: event.clientY },
      scroll: { x: view.scrollLeft, y: view.scrollTop },
      moved: false,
    };
    event.currentTarget.setPointerCapture(event.pointerId);
  }

  function movePointer(event: PointerEvent<HTMLButtonElement>) {
    if (!event.isPrimary) return;
    const drag = pan.current;
    const view = viewport.current;
    if (drag?.pointerId === event.pointerId && view) {
      const dx = event.clientX - drag.pointer.x;
      const dy = event.clientY - drag.pointer.y;
      if (drag.moved || Math.hypot(dx, dy) >= panThresholdCssPx) {
        drag.moved = true;
        view.scrollTo(drag.scroll.x - dx, drag.scroll.y - dy);
        return;
      }
    }
    setCursor(pointerLocation(event));
  }

  function finishPan(event: PointerEvent<HTMLButtonElement>) {
    if (pan.current?.pointerId !== event.pointerId) return;
    suppressPointerClick.current = pan.current.moved;
    pan.current = null;
  }

  function moveByKey(event: KeyboardEvent<HTMLButtonElement>) {
    if (event.key === "Escape") {
      event.preventDefault();
      if (zoom === "aim") setZoom("fit");
      else onFinish();
      return;
    }
    const direction = arrowSteps.get(event.key);
    if (!direction) return;

    event.preventDefault();
    const step = event.shiftKey ? 10 : 1;
    const rect = event.currentTarget.getBoundingClientRect();
    const next = locate(
      { x: position.x + direction.x * step, y: position.y + direction.y * step },
      rect,
      event.altKey,
    );
    setCursor(next);
    const view = viewport.current;
    if (zoom !== "detail" || !view) return;

    view.scrollTo(
      scrollToKeepVisible(
        (next.point.x / photo.width) * rect.width,
        view.scrollLeft,
        view.clientWidth,
      ),
      scrollToKeepVisible(
        (next.point.y / photo.height) * rect.height,
        view.scrollTop,
        view.clientHeight,
      ),
    );
  }

  return (
    <>
      <div
        className="studio-guide-viewport"
        ref={viewport}
        data-zoomed={zoom === "detail" || undefined}
      >
        <div className="studio-guide-photo">
          <img className="studio-photo" src={photo.url} alt="Original room" draggable={false} />
          <RoomGuideOverlay
            guides={guides}
            preview={start && guideBetween(kind, start, endpoint)}
          />
          <span
            className="studio-guide-cursor"
            aria-hidden="true"
            data-snapped={Boolean(snapped) || undefined}
            style={{ left: endpoint[0] * 100 + "%", top: endpoint[1] * 100 + "%" }}
          />
          <button
            type="button"
            ref={marker}
            className="studio-guide-marker"
            aria-label={
              kind === "clearance"
                ? "Mark keep-clear area on original photo"
                : "Mark guide endpoint on original photo"
            }
            aria-describedby="guide-marking-instructions"
            onClick={markPoint}
            onPointerDown={startPan}
            onPointerMove={movePointer}
            onPointerUp={finishPan}
            onPointerCancel={finishPan}
            onLostPointerCapture={finishPan}
            onKeyDown={moveByKey}
          />
        </div>
      </div>
      <div className="studio-guide-toolbar">
        <output>
          <span id="guide-marking-instructions">
            {zoom === "aim" ? "Choose where to zoom" : instructions[tooShort ? 2 : start ? 1 : 0]}
            {snapped && <span className="studio-guide-snap-status">. Shared endpoint.</span>}
          </span>
        </output>
        <button
          type="button"
          className="studio-guide-zoom"
          onClick={() => {
            setZoom(zoom === "fit" ? "aim" : "fit");
            marker.current?.focus({ preventScroll: true });
          }}
        >
          {zoom === "fit" ? "Zoom in" : zoom === "aim" ? "Cancel zoom" : "Fit photo"}
        </button>
      </div>
    </>
  );
}
