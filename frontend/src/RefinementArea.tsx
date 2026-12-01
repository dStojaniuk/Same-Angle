import { useEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from "react";

import type { EditRegion } from "./roomRedesign";

type Point = { x: number; y: number };

function pointOnPhoto(event: PointerEvent<HTMLButtonElement>): Point {
  const bounds = event.currentTarget.getBoundingClientRect();
  return {
    x: Math.max(0, Math.min(1, (event.clientX - bounds.left) / bounds.width)),
    y: Math.max(0, Math.min(1, (event.clientY - bounds.top) / bounds.height)),
  };
}

function selection(start: Point, end: Point): EditRegion {
  return [
    Math.min(start.x, end.x),
    Math.min(start.y, end.y),
    Math.max(start.x, end.x),
    Math.max(start.y, end.y),
  ];
}

export function RefinementArea({
  region,
  minWidth,
  minHeight,
  disabled,
  onChange,
  onDragging,
}: {
  region: EditRegion;
  minWidth: number;
  minHeight: number;
  disabled: boolean;
  onChange: (region: EditRegion) => void;
  onDragging: (dragging: boolean) => void;
}) {
  const drag = useRef<{ pointerId: number; start: Point } | undefined>(undefined);
  const [preview, setPreview] = useState<EditRegion>();
  const [left, top, right, bottom] = preview ?? region;

  useEffect(() => () => onDragging(false), [onDragging]);

  function endDrag(pointerId: number) {
    if (drag.current?.pointerId !== pointerId) return;

    drag.current = undefined;
    setPreview(undefined);
    onDragging(false);
  }

  function finish(event: PointerEvent<HTMLButtonElement>) {
    if (drag.current?.pointerId !== event.pointerId) return;

    const next = selection(drag.current.start, pointOnPhoto(event));
    if (next[2] - next[0] >= minWidth && next[3] - next[1] >= minHeight) onChange(next);
    endDrag(event.pointerId);
  }

  function adjust(event: KeyboardEvent<HTMLButtonElement>) {
    if (drag.current) return;
    const step = 0.025;
    const moves: Record<string, [number, number] | undefined> = {
      ArrowLeft: [-step, 0],
      ArrowRight: [step, 0],
      ArrowUp: [0, -step],
      ArrowDown: [0, step],
    };
    const move = moves[event.key];
    if (!move) return;

    event.preventDefault();
    const [left, top, right, bottom] = region;
    const [x, y] = move;

    if (event.shiftKey) {
      onChange([
        left,
        top,
        Math.min(1, Math.max(left + minWidth, right + x)),
        Math.min(1, Math.max(top + minHeight, bottom + y)),
      ]);
    } else {
      const dx = Math.max(-left, Math.min(1 - right, x));
      const dy = Math.max(-top, Math.min(1 - bottom, y));
      onChange([left + dx, top + dy, right + dx, bottom + dy]);
    }
  }

  return (
    <>
      <div
        className="refinement-box"
        aria-hidden="true"
        style={{
          left: `${left * 100}%`,
          top: `${top * 100}%`,
          width: `${(right - left) * 100}%`,
          height: `${(bottom - top) * 100}%`,
        }}
      />
      <button
        type="button"
        className="refinement-surface"
        aria-label="Edit area on the current design"
        aria-describedby="refinement-instructions"
        disabled={disabled}
        onPointerDown={(event) => {
          if (!event.isPrimary || event.button !== 0) return;
          event.currentTarget.setPointerCapture(event.pointerId);
          drag.current = { pointerId: event.pointerId, start: pointOnPhoto(event) };
          onDragging(true);
        }}
        onPointerMove={(event) => {
          if (drag.current?.pointerId === event.pointerId) {
            setPreview(selection(drag.current.start, pointOnPhoto(event)));
          }
        }}
        onPointerUp={finish}
        onPointerCancel={(event) => endDrag(event.pointerId)}
        onLostPointerCapture={(event) => endDrag(event.pointerId)}
        onKeyDown={adjust}
      />
    </>
  );
}
