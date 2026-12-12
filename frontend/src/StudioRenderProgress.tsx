import { useEffect, useState } from "react";

import type { CodexRenderPhase } from "./roomRedesign";

export type RenderPhase = CodexRenderPhase | "rendering" | "checking";

const phaseLabels: Record<RenderPhase, string> = {
  preparing: "Preparing your photo",
  planning: "Planning the layout",
  rendering: "Creating your design",
  generating: "Rendering the room",
  reviewing: "Checking the design",
  retrying: "Creating a second version",
  reviewing_retry: "Checking the second version",
  finishing: "Preparing the result",
  checking: "Opening the design",
};

export function RenderProgress({ phase, onStop }: { phase: RenderPhase; onStop: () => void }) {
  const [elapsedSeconds, setElapsedSeconds] = useState(0);

  useEffect(() => {
    const startedAt = performance.now();
    const timer = window.setInterval(() => {
      setElapsedSeconds(Math.floor((performance.now() - startedAt) / 1000));
    }, 1000);
    return () => window.clearInterval(timer);
  }, []);

  const minutes = Math.floor(elapsedSeconds / 60);
  const seconds = String(elapsedSeconds % 60).padStart(2, "0");

  const retrying = phase === "retrying" || phase === "reviewing_retry";
  const hint = retrying
    ? "The first draft is kept unless the second improves it."
    : elapsedSeconds >= 60 && (phase === "generating" || phase === "rendering")
      ? "Rendering can take several minutes. Keep this tab open."
      : undefined;

  return (
    <section className="studio-progress" aria-label="Design progress">
      <div className="studio-progress-heading">
        <output>{phaseLabels[phase]}</output>
        <span role="timer" aria-label="Elapsed time">
          {minutes}:{seconds}
        </span>
      </div>
      <button className="studio-quiet" type="button" onClick={onStop}>
        Stop waiting
      </button>
      {hint && <p>{hint}</p>}
    </section>
  );
}
