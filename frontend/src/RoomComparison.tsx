import { useState, type PointerEvent } from "react";

export function RoomComparison({
  base,
  baseLabel,
  design,
  designLabel,
}: {
  base: string;
  baseLabel: string;
  design: string;
  designLabel: string;
}) {
  const [position, setPosition] = useState(48);

  function moveDivider(event: PointerEvent<HTMLInputElement>) {
    const bounds = event.currentTarget.getBoundingClientRect();
    const percent = ((event.clientX - bounds.left) / bounds.width) * 100;
    setPosition(Math.round(Math.max(0, Math.min(100, percent))));
  }

  return (
    <div className="room-comparison">
      <img
        src={base}
        alt={baseLabel === "Original" ? "Original room" : baseLabel}
        draggable={false}
      />
      <img
        src={design}
        alt={designLabel}
        draggable={false}
        style={{ clipPath: `inset(0 0 0 ${position}%)` }}
      />
      <div className="room-label-area room-label-start" style={{ width: `${position}%` }}>
        <span className="room-image-label">{baseLabel}</span>
      </div>
      <div className="room-label-area room-label-end" style={{ width: `${100 - position}%` }}>
        <span className="room-image-label">{designLabel}</span>
      </div>
      <div className="room-divider" style={{ left: `${position}%` }} aria-hidden="true">
        <span className="room-divider-handle" />
      </div>
      <input
        className="room-divider-input"
        type="range"
        min={0}
        max={100}
        value={position}
        aria-label={`Compare ${baseLabel.toLowerCase()} with design`}
        aria-valuetext={`${position}% ${baseLabel}, ${100 - position}% ${designLabel}`}
        onChange={(event) => setPosition(event.currentTarget.valueAsNumber)}
        onPointerDown={(event) => {
          if (!event.isPrimary || event.button !== 0) return;
          event.preventDefault();
          event.currentTarget.focus({ preventScroll: true });
          event.currentTarget.setPointerCapture(event.pointerId);
          moveDivider(event);
        }}
        onPointerMove={(event) => {
          if (event.currentTarget.hasPointerCapture(event.pointerId)) moveDivider(event);
        }}
      />
    </div>
  );
}
