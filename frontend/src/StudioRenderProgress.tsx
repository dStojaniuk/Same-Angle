import { useEffect, useState } from "react";

const phases = {
  preparing: {
    title: "Preparing your photo",
    description: "Getting the photo and any room guides ready.",
  },
  rendering: {
    title: "Creating your design",
    description: "Waiting for the image renderer to return your design.",
  },
  checking: {
    title: "Checking the result",
    description: "Opening the image and checking the original framing size.",
  },
} as const;

export type RenderPhase = keyof typeof phases;

const renderSteps = [
  ["preparing", "Prepare"],
  ["rendering", "Render"],
  ["checking", "Review"],
] as const;

export function RenderProgress({ phase }: { phase: RenderPhase }) {
  const [elapsedSeconds, setElapsedSeconds] = useState(0);

  useEffect(() => {
    const startedAt = performance.now();
    const timer = window.setInterval(() => {
      setElapsedSeconds(Math.floor((performance.now() - startedAt) / 1000));
    }, 1000);
    return () => window.clearInterval(timer);
  }, []);

  const step = renderSteps.findIndex(([key]) => key === phase);
  const minutes = Math.floor(elapsedSeconds / 60);
  const seconds = String(elapsedSeconds % 60).padStart(2, "0");

  return (
    <section className="studio-progress" aria-label="Design progress">
      <div className="studio-progress-heading">
        <output>{phases[phase].title}</output>
        <span aria-hidden="true">
          {minutes}:{seconds}
        </span>
      </div>
      <p>{phases[phase].description}</p>
      <ol className="studio-progress-steps" aria-label="Render stages">
        {renderSteps.map(([key, label], index) => (
          <li
            key={key}
            aria-current={key === phase ? "step" : undefined}
            data-complete={index < step || undefined}
          >
            {label}
          </li>
        ))}
      </ol>
    </section>
  );
}

export function renderPhaseTitle(phase: RenderPhase): string {
  return phases[phase].title;
}
