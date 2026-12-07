import { useEffect, useState } from "react";

import type { CodexRenderPhase } from "./roomRedesign";

export type RenderPhase = CodexRenderPhase | "rendering" | "checking";

const phaseLabels: Record<RenderPhase, string> = {
  preparing: "Preparing your photo",
  planning: "Planning the layout",
  rendering: "Creating your design",
  generating: "Codex is generating",
  reviewing: "Codex is reviewing",
  retrying: "Codex is retrying",
  reviewing_retry: "Reviewing the retry",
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

  return (
    <section className="studio-progress" aria-label="Design progress">
      <div className="studio-progress-heading">
        <output>{phaseLabels[phase]}</output>
        <span aria-hidden="true">
          {minutes}:{seconds}
        </span>
      </div>
      <button className="studio-quiet" type="button" onClick={onStop}>
        Stop waiting
      </button>
    </section>
  );
}
