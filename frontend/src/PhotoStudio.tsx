import { useEffect, useRef, useState, type FormEvent } from "react";

import sampleDesign from "./assets/room-redesign.webp";
import warmDesign from "./assets/room-warm.webp";
import { sampleRoom, type RoomPhoto } from "./photo";
import { RefinementArea } from "./RefinementArea";
import { RoomComparison } from "./RoomComparison";
import {
  furnitureHelp,
  furniturePlans,
  readRoomGeometry,
  redesignRoom,
  type EditRegion,
  type FurniturePlan,
  type RoomGeometry,
  type RoomProvider,
} from "./roomRedesign";
import { RoomStructure } from "./RoomStructure";
import type { SavedVariant } from "./savedProjects";
import { RenderProgress, renderPhaseTitle, type RenderPhase } from "./StudioRenderProgress";
import { maxStylePrompt, readStyleStatus } from "./styleRender";

type PhotoView = "original" | "compare" | "design" | "structure";
type Analysis =
  | { kind: "pending" }
  | { kind: "ready"; geometry: RoomGeometry }
  | { kind: "failed"; message: string };
type AnalysisRequest = {
  controller: AbortController;
  result: Promise<RoomGeometry | undefined>;
};
export type StudioVariant = SavedVariant & { url: string };
type DisplayVariant = Omit<StudioVariant, "image"> & { image?: Blob };
type Composer = "design" | "refine";

const sampleVariants: DisplayVariant[] = [
  {
    id: "warm",
    label: "Warm minimal",
    brief: "Soft linen, pale oak and a warm accent chair.",
    url: warmDesign,
  },
  {
    id: "light",
    label: "Natural textures",
    brief: "Natural oak, linen and sculptural pieces with layered warm neutrals.",
    url: sampleDesign,
  },
];

const minEditSidePx = 8;
const analysisTimeoutMs = 120_000;
const providerStatusTimeoutMs = 8_000;
const renderGeometryWaitMs = 3_000;

function waitForGeometry(result: AnalysisRequest["result"], signal: AbortSignal) {
  const wait = AbortSignal.any([signal, AbortSignal.timeout(renderGeometryWaitMs)]);
  return new Promise<RoomGeometry | undefined>((resolve) => {
    if (wait.aborted) {
      resolve(undefined);
      return;
    }
    const stop = () => resolve(undefined);
    wait.addEventListener("abort", stop, { once: true });
    void result.then((geometry) => {
      wait.removeEventListener("abort", stop);
      resolve(geometry);
    });
  });
}

const viewLabels = {
  original: "Original",
  compare: "Compare",
  design: "Design",
  structure: "Room geometry",
};
const directions = [
  [
    "Warm minimal",
    "Warm minimal interior with natural oak, linen, soft plaster and subtle warm accents.",
  ],
  [
    "Modern retro",
    "Modern retro interior with sculptural furniture, walnut, muted olive and warm accent lighting.",
  ],
  [
    "Quiet color",
    "Add a restrained earthy color palette and layered textiles with well-placed, comfortable furniture.",
  ],
  [
    "Light Scandinavian",
    "Use warm white walls, pale oak, practical built-in storage and washed linen. Add one muted blue accent and leave the window clear.",
  ],
  [
    "Japandi",
    "Pair clay-toned plaster with dark wood, simple low furniture and woven fabric. Use one soft paper lamp and keep the circulation open.",
  ],
  [
    "Modern classic",
    "Combine ivory, fine framed cabinetry and aged brass. Use balanced furniture groupings and retain the architectural details visible in the photo.",
  ],
  [
    "Soft industrial",
    "Pair matte mineral finishes with warm timber and brushed steel. Expose masonry only where it already exists and keep the room's natural light.",
  ],
  [
    "Natural boho",
    "Use sandy walls, relaxed linen, a woven shade and a terracotta accent. Choose a few tactile pieces scaled to the room.",
  ],
  [
    "Mediterranean",
    "Use chalky whites, olive green, earthenware and honey-toned wood. Add a striped textile and retain the existing windows and floor plan.",
  ],
  [
    "Art deco",
    "Pair deep teal with walnut, fluted glass and a small brushed brass detail. Repeat a curved silhouette in the furniture and lighting.",
  ],
  [
    "Eclectic color",
    "Build the room around cobalt, russet and cream. Mix a vintage wood piece with contemporary seating and anchor the mix with a graphic rug.",
  ],
] as const;

export function PhotoStudio({
  photo,
  headingRef,
  active,
  initialVariants,
  onVariantsChange,
  initialGeometry,
  onGeometry,
  onOpenManual,
  saveMessage,
  onRetrySave,
  onOpenSavedVersion,
}: {
  photo: RoomPhoto;
  headingRef?: (element: HTMLHeadingElement | null) => void;
  active: boolean;
  initialVariants?: StudioVariant[];
  onVariantsChange: (variants: SavedVariant[]) => void;
  initialGeometry?: RoomGeometry;
  onGeometry: (geometry: RoomGeometry) => void;
  onOpenManual: () => void;
  saveMessage: string;
  onRetrySave?: () => void;
  onOpenSavedVersion?: () => void;
}) {
  const isSample = photo === sampleRoom;
  const [variants, setVariants] = useState<DisplayVariant[]>(() =>
    isSample ? sampleVariants : (initialVariants ?? []),
  );
  const [designId, setDesignId] = useState(variants.at(-1)?.id);
  const [view, setView] = useState<PhotoView>(variants.length ? "compare" : "original");
  const [comparisonId, setComparisonId] = useState(variants.at(-1)?.parentId ?? "");
  const [composer, setComposer] = useState<Composer | null>(variants.length ? null : "design");
  const [canUndo, setCanUndo] = useState(false);
  const [analysis, setAnalysis] = useState<Analysis>(() =>
    initialGeometry ? { kind: "ready", geometry: initialGeometry } : { kind: "pending" },
  );
  const [analysisAttempt, setAnalysisAttempt] = useState(0);
  const [showGuides, setShowGuides] = useState(!isSample && !initialVariants?.length);
  const [provider, setProvider] = useState<RoomProvider | null>();
  const [furniture, setFurniture] = useState<FurniturePlan>();
  const [prompt, setPrompt] = useState("");
  const [region, setRegion] = useState<EditRegion>();
  const [draggingRegion, setDraggingRegion] = useState(false);
  const analysisRequest = useRef<AnalysisRequest | null>(null);
  const generatedUrls = useRef(new Set<string>());
  const [renderPhase, setRenderPhase] = useState<RenderPhase>();
  const [error, setError] = useState("");
  const generation = useRef<AbortController | null>(null);
  const promptInput = useRef<HTMLTextAreaElement>(null);
  const drafts = useRef(
    new Map<string, { prompt: string; region?: EditRegion; furniture?: FurniturePlan }>(),
  );
  const focusPrompt = useRef(false);
  const viewBeforeGeometry = useRef<PhotoView>("original");
  const stage = useRef<HTMLDivElement>(null);

  const minRegionWidth = Math.min(1, minEditSidePx / photo.width);
  const minRegionHeight = Math.min(1, minEditSidePx / photo.height);
  const design = variants.find(({ id }) => id === designId);
  const comparison = variants.find(({ id }) => id === comparisonId);
  const designUrl = design?.url ?? "";
  const selectedStyle = directions.find(
    ([, brief]) => prompt === brief || prompt.endsWith("\n\n" + brief),
  );
  const ownBrief = selectedStyle
    ? prompt.slice(0, -selectedStyle[1].length).trimEnd()
    : prompt.trimEnd();
  const briefPrefix = ownBrief ? ownBrief + "\n\n" : "";
  const refining = composer === "refine";
  const working = Boolean(renderPhase);
  const geometry = analysis.kind === "ready" ? analysis.geometry : undefined;
  const hasGeometry = Boolean(geometry?.depthPreview || geometry?.surfaces.length);
  // Older analyses only have projected planes. A null semantic mask means no visible wall.
  const guideSurfaces = geometry?.surfaces.filter(
    (surface) => surface.kind !== "wall" || geometry.visibleWallMask === undefined,
  );
  const hasGuides = Boolean(
    geometry?.visibleWallMask ||
    geometry?.edges.length ||
    guideSurfaces?.some(({ contours, outline }) => (contours ? contours.length : outline)),
  );
  const guidesVisible = view === "original" && showGuides && hasGuides;
  const wallCount = geometry?.surfaces.filter(({ kind }) => kind === "wall").length ?? 0;
  const edgeCount = geometry?.edges.length ?? 0;
  const views: PhotoView[] = designUrl ? ["original", "compare", "design"] : ["original"];

  useEffect(() => {
    if (!active || initialGeometry || analysisRequest.current) return;
    const controller = new AbortController();
    const timeout = AbortSignal.timeout(analysisTimeoutMs);
    const signal = AbortSignal.any([controller.signal, timeout]);
    const result = readRoomGeometry(photo, signal).then(
      (geometry) => {
        if (!controller.signal.aborted) {
          setAnalysis({ kind: "ready", geometry });
          onGeometry(geometry);
        }
        return geometry;
      },
      (reason: unknown): undefined => {
        if (controller.signal.aborted) return undefined;
        const message = timeout.aborted
          ? "Room analysis took too long. Try again."
          : reason instanceof Error
            ? reason.message
            : "The local model could not analyze this photo.";
        setAnalysis({ kind: "failed", message });
        return undefined;
      },
    );
    analysisRequest.current = { controller, result };
  }, [active, photo, analysisAttempt, initialGeometry, onGeometry]);

  useEffect(() => {
    if (!active) return;
    const controller = new AbortController();
    let checking = false;
    let retry: number | undefined;
    async function checkAvailability() {
      if (checking || document.hidden) return;
      window.clearTimeout(retry);
      checking = true;
      let available: RoomProvider | null = null;
      try {
        const signal = AbortSignal.any([
          controller.signal,
          AbortSignal.timeout(providerStatusTimeoutMs),
        ]);
        const status = await readStyleStatus(signal);
        available = status.codex === "ready" ? "codex" : status.configured ? "openai" : null;
      } catch {
        // A renderer restart can briefly interrupt the status request.
      } finally {
        checking = false;
        if (!controller.signal.aborted) {
          setProvider(available);
          if (!available) retry = window.setTimeout(checkAvailability, 30_000);
        }
      }
    }
    void checkAvailability();
    document.addEventListener("visibilitychange", checkAvailability);
    window.addEventListener("focus", checkAvailability);
    window.addEventListener("online", checkAvailability);
    return () => {
      controller.abort();
      window.clearTimeout(retry);
      document.removeEventListener("visibilitychange", checkAvailability);
      window.removeEventListener("focus", checkAvailability);
      window.removeEventListener("online", checkAvailability);
    };
  }, [active]);

  useEffect(() => {
    const urls = generatedUrls.current;
    return () => {
      analysisRequest.current?.controller.abort();
      analysisRequest.current = null;
      generation.current?.abort();
      urls.forEach((url) => URL.revokeObjectURL(url));
      urls.clear();
    };
  }, []);

  useEffect(() => {
    if (composer && focusPrompt.current) {
      focusPrompt.current = false;
      promptInput.current?.focus();
      promptInput.current?.scrollIntoView({ block: "nearest" });
    }
  }, [composer]);

  function updateVariants(next: DisplayVariant[]) {
    setVariants(next);
    onVariantsChange(
      next.flatMap(({ image, url: _url, ...variant }) => (image ? [{ ...variant, image }] : [])),
    );
  }

  function selectDesign(variant: DisplayVariant, nextView: PhotoView) {
    setDesignId(variant.id);
    setComparisonId(variant.parentId ?? "");
    setView(nextView);
  }

  function closeComposer() {
    drafts.current.delete(`${designId}:${composer}`);
    setComposer(null);
    setRegion(undefined);
    setPrompt("");
    setError("");
  }

  function openComposer(next: Composer) {
    setRegion(undefined);
    const draft = drafts.current.get(`${designId}:${next}`);
    setFurniture(draft ? draft.furniture : next === "design" ? design?.furniture : undefined);
    if (draft) {
      setPrompt(draft.prompt);
      setRegion(draft.region);
    } else if (next === "design" && design) {
      const briefs = [design.brief];
      let parentId = design.parentId;
      for (const variant of [...variants].reverse()) {
        if (variant.id === parentId) {
          briefs.unshift(variant.brief);
          parentId = variant.parentId;
        }
      }
      setPrompt(briefs.filter(Boolean).join("\n\n").slice(0, maxStylePrompt));
    } else {
      setPrompt("");
    }
    setError("");
    if (next === "refine") setView("design");
    focusPrompt.current = true;
    setComposer(next);
  }

  function undoDesign() {
    const removed = variants.at(-1);
    const next = variants.slice(0, -1);
    const previous = next.find(({ id }) => id === removed?.parentId) ?? next.at(-1);
    updateVariants(next);
    if (removed && generatedUrls.current.delete(removed.url)) URL.revokeObjectURL(removed.url);
    setCanUndo(false);
    closeComposer();
    if (previous) {
      selectDesign(previous, "design");
    } else {
      setDesignId(undefined);
      setComparisonId("");
      setView("original");
      setComposer("design");
    }
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!provider || generation.current || !prompt.trim() || draggingRegion) return;

    const controller = new AbortController();
    generation.current = controller;
    setRenderPhase("preparing");
    setError("");
    let resultUrl: string | undefined;
    try {
      const revision =
        refining && design
          ? (design.image ??
            (await (await fetch(design.url, { signal: controller.signal })).blob()))
          : undefined;
      const pending = analysis.kind === "pending" ? analysisRequest.current : null;
      const renderGeometry = revision
        ? undefined
        : pending
          ? await waitForGeometry(pending.result, controller.signal)
          : geometry;
      controller.signal.throwIfAborted();
      const { image: result, reviewNotes } = await redesignRoom(
        photo,
        prompt.trim(),
        provider,
        renderGeometry?.edges ?? [],
        controller.signal,
        {
          furniture: refining ? undefined : furniture,
          revision: revision && { image: revision, region },
          onRequest: () => setRenderPhase("rendering"),
        },
      );
      if (generation.current !== controller || controller.signal.aborted) return;

      setRenderPhase("checking");
      resultUrl = URL.createObjectURL(result);
      const image = new Image();
      image.src = resultUrl;
      await image.decode().catch(() => {
        throw new Error("The renderer returned a PNG that could not be opened.");
      });
      if (generation.current !== controller || controller.signal.aborted) return;
      if (image.naturalWidth !== photo.width || image.naturalHeight !== photo.height) {
        throw new Error("The rendered PNG does not match the photo dimensions.");
      }

      const brief = prompt.trim();
      const variant: StudioVariant = {
        id: crypto.randomUUID(),
        label:
          directions.find(([, direction]) => direction === brief)?.[0] ??
          `Variant ${variants.length + 1}`,
        ...(refining && design ? { parentId: design.id } : {}),
        furniture: refining ? design?.furniture : furniture,
        brief,
        image: result,
        reviewNotes,
        url: resultUrl,
      };
      generatedUrls.current.add(resultUrl);
      resultUrl = undefined;
      updateVariants([...variants, variant]);
      setCanUndo(true);
      selectDesign(variant, refining || reviewNotes?.length ? "compare" : "design");
      closeComposer();
    } catch (reason) {
      if (!controller.signal.aborted) {
        setError(reason instanceof Error ? reason.message : "The room could not be redesigned.");
      }
    } finally {
      if (resultUrl) URL.revokeObjectURL(resultUrl);
      if (generation.current === controller) {
        generation.current = null;
        setRenderPhase(undefined);
      }
    }
  }

  function stopWaiting() {
    generation.current?.abort();
    generation.current = null;
    setRenderPhase(undefined);
    setError("Stopped waiting. The provider may still be finishing this design.");
  }

  function toggleRegion() {
    if (region) {
      setRegion(undefined);
      return;
    }

    const x = (1 - Math.max(0.4, minRegionWidth)) / 2;
    const y = (1 - Math.max(0.4, minRegionHeight)) / 2;
    setRegion([x, y, 1 - x, 1 - y]);
    setView("design");
    stage.current?.scrollIntoView({ block: "nearest" });
  }

  function retryAnalysis() {
    analysisRequest.current = null;
    setAnalysis({ kind: "pending" });
    setAnalysisAttempt((attempt) => attempt + 1);
  }

  function toggleGuides() {
    setShowGuides(!guidesVisible);
    setView("original");
  }

  function renderStage() {
    if (view === "structure" && geometry)
      return <RoomStructure photoUrl={photo.url} geometry={geometry} />;
    if (view === "compare" && designUrl) {
      return (
        <RoomComparison
          key={`${comparisonId}:${designId}`}
          base={comparison?.url ?? photo.url}
          baseLabel={comparison?.label ?? "Original"}
          design={designUrl}
          designLabel={design?.label ?? "Design"}
        />
      );
    }
    return (
      <>
        <img
          className="studio-photo"
          src={view === "design" ? designUrl : photo.url}
          alt={
            view === "design"
              ? "Room design"
              : guidesVisible
                ? "Original room with estimated architectural seams"
                : "Original room"
          }
        />
        {view === "design" && region && (
          <RefinementArea
            region={region}
            minWidth={minRegionWidth}
            minHeight={minRegionHeight}
            disabled={working}
            onChange={setRegion}
            onDragging={setDraggingRegion}
          />
        )}
        {guidesVisible && geometry && (
          <svg
            className="studio-guides"
            viewBox="0 0 1 1"
            preserveAspectRatio="none"
            aria-hidden="true"
          >
            {geometry.visibleWallMask && (
              <image
                data-kind="wall"
                href={`data:image/png;base64,${geometry.visibleWallMask}`}
                width="1"
                height="1"
                preserveAspectRatio="none"
                opacity="0.35"
              />
            )}
            {guideSurfaces?.map(({ contours, outline, kind }, index) => {
              const rings = contours ?? (outline ? [outline] : []);
              if (!rings.length) return null;
              const path = rings
                .map((ring) => `M${ring.map(([x, y]) => `${x},${y}`).join("L")}Z`)
                .join("");
              return (
                <path
                  key={index}
                  data-kind={kind}
                  d={path}
                  fillRule="evenodd"
                  vectorEffect="non-scaling-stroke"
                />
              );
            })}
            {geometry.edges.map(([[x1, y1], [x2, y2]], index) => (
              <line key={index} x1={x1} y1={y1} x2={x2} y2={y2} vectorEffect="non-scaling-stroke" />
            ))}
          </svg>
        )}
      </>
    );
  }

  const detected = [
    geometry?.surfaces.some(({ kind }) => kind === "floor") ? "floor" : null,
    geometry?.visibleWallMask
      ? "visible walls"
      : geometry?.visibleWallMask === undefined && wallCount
        ? `${wallCount} ${wallCount === 1 ? "wall" : "walls"}`
        : null,
    edgeCount ? `${edgeCount} ${edgeCount === 1 ? "edge" : "edges"}` : null,
  ].filter(Boolean);
  const geometryStatus =
    analysis.kind === "pending"
      ? "Reading the room locally…"
      : analysis.kind === "failed"
        ? "Room analysis unavailable"
        : detected.length
          ? `Local estimate · ${detected.join(" · ")}`
          : geometry?.depthPreview
            ? "Photo depth available"
            : "No room geometry found";

  return (
    <main className="photo-workspace" aria-label="Redesign studio">
      <div className="studio-heading-row">
        <h1 tabIndex={-1} ref={headingRef}>
          {isSample ? "Sample room" : photo.name.replace(/\.[^/.]+$/, "")}
        </h1>
        {isSample && <span className="demo-label">Demo</span>}
      </div>
      <div className="studio-grid">
        <section className="studio-main" aria-label="Room preview">
          {(design || view === "structure") && (
            <div className="studio-toolbar">
              <strong className="current-variant">
                {view === "structure" ? "Original room in 3D" : design?.label}
              </strong>
              <fieldset className="studio-views" aria-label="Room view">
                {views.map((item) => (
                  <button
                    type="button"
                    key={item}
                    aria-pressed={view === item}
                    onClick={() => {
                      setView(item);
                    }}
                    disabled={Boolean(region)}
                  >
                    {viewLabels[item]}
                  </button>
                ))}
              </fieldset>
            </div>
          )}
          <div className="studio-stage" data-composing={Boolean(composer) || undefined} ref={stage}>
            <div
              className="studio-image"
              style={{
                aspectRatio: photo.width / photo.height,
                width: `min(100%, calc(var(--studio-preview-height, 67svh) * ${photo.width / photo.height}))`,
              }}
            >
              {renderStage()}
            </div>
          </div>
          {region && view === "design" && (
            <p className="refinement-instructions" id="refinement-instructions">
              Drag to select an area. Arrow keys move it and Shift + arrow keys resize it.
            </p>
          )}
          {design?.reviewNotes?.length && (view === "design" || view === "compare") ? (
            <details className="studio-details" open key={design.id}>
              <summary>Review this draft against the original</summary>
              <ul>
                {design.reviewNotes.map((note, index) => (
                  <li key={index}>{note}</li>
                ))}
              </ul>
            </details>
          ) : null}
          <div className="studio-preview-footer">
            {view === "compare" && design && (
              <div className="studio-comparison-options">
                <label htmlFor="room-comparison-base">Compare with</label>
                <select
                  id="room-comparison-base"
                  value={comparisonId}
                  onChange={(event) => setComparisonId(event.currentTarget.value)}
                >
                  <option value="">Original</option>
                  {variants
                    .filter(({ id }) => id !== design.id)
                    .map(({ id, label }) => (
                      <option key={id} value={id}>
                        {label}
                      </option>
                    ))}
                </select>
              </div>
            )}
            {design && view !== "structure" && (
              <div className="studio-result-actions">
                {!refining && (
                  <button
                    type="button"
                    className="studio-quiet"
                    onClick={() => openComposer("refine")}
                    disabled={working}
                  >
                    Refine design
                  </button>
                )}
                <a
                  href={design.url}
                  download={design.image ? "same-angle-design.png" : "same-angle-sample.webp"}
                >
                  Download
                </a>
              </div>
            )}
          </div>
          <details className="studio-details">
            <summary>
              <span>Room layout</span>
              <span
                className="geometry-status"
                data-pending={analysis.kind === "pending" || undefined}
              >
                {geometryStatus}
              </span>
            </summary>
            <div className="studio-detail-body">
              {analysis.kind === "failed" && <p className="studio-error">{analysis.message}</p>}
              <div className="studio-detail-actions">
                {hasGuides && (
                  <button
                    className="studio-quiet"
                    type="button"
                    aria-pressed={guidesVisible}
                    disabled={Boolean(region)}
                    onClick={toggleGuides}
                  >
                    {view !== "original"
                      ? "View original with guides"
                      : guidesVisible
                        ? "Hide guides"
                        : "Show guides"}
                  </button>
                )}
                {analysis.kind === "failed" && (
                  <button className="studio-quiet" type="button" onClick={retryAnalysis}>
                    Retry analysis
                  </button>
                )}
                {hasGeometry && (
                  <button
                    className="secondary-button"
                    type="button"
                    aria-pressed={view === "structure"}
                    disabled={Boolean(region)}
                    onClick={() => {
                      if (view === "structure") setView(viewBeforeGeometry.current);
                      else {
                        viewBeforeGeometry.current = view;
                        setView("structure");
                      }
                    }}
                  >
                    {view === "structure" ? "Back to photo" : "Explore in 3D"}
                  </button>
                )}
                <button className="secondary-button" type="button" onClick={onOpenManual}>
                  Adjust floor outline
                </button>
              </div>
            </div>
          </details>
        </section>
        <aside
          className="studio-sidebar"
          aria-label={design ? "Room variants" : "Design direction"}
        >
          {composer && (
            <form className="studio-form" onSubmit={(event) => void submit(event)}>
              {!working && (
                <div className="studio-composer-heading">
                  <h2>
                    {refining ? "Refine a detail" : design ? "New variant" : "Design your room"}
                  </h2>
                  {design && (
                    <button type="button" className="studio-quiet" onClick={closeComposer}>
                      Cancel
                    </button>
                  )}
                </div>
              )}
              {renderPhase && <RenderProgress phase={renderPhase} />}
              <div className="studio-compose-fields" hidden={working}>
                <label htmlFor="room-direction">
                  {refining ? "What should change?" : "What would you change?"}
                </label>
                <textarea
                  id="room-direction"
                  ref={promptInput}
                  value={prompt}
                  onChange={(event) => setPrompt(event.currentTarget.value)}
                  placeholder={
                    refining
                      ? "For example, change only the armchair fabric to olive linen."
                      : "For example, keep my sofa and make room for a desk by the window."
                  }
                  maxLength={maxStylePrompt}
                  rows={4}
                  disabled={working}
                />
                {!refining && (
                  <div className="style-picker">
                    <label htmlFor="room-style">Need ideas?</label>
                    <select
                      id="room-style"
                      value={selectedStyle?.[1] ?? ""}
                      onChange={(event) => setPrompt(briefPrefix + event.currentTarget.value)}
                      disabled={working}
                    >
                      <option value="" disabled>
                        Explore room styles
                      </option>
                      {directions.map(([label, brief]) => (
                        <option
                          key={label}
                          value={brief}
                          disabled={briefPrefix.length + brief.length > maxStylePrompt}
                        >
                          {label}
                        </option>
                      ))}
                    </select>
                    <label htmlFor="room-furniture">Furniture</label>
                    <select
                      id="room-furniture"
                      aria-describedby="furniture-help"
                      disabled={working}
                      value={furniture ?? ""}
                      onChange={(event) => {
                        const choice = event.currentTarget.value;
                        if (choice === "") setFurniture(undefined);
                        else if (
                          choice === "replace" ||
                          choice === "keep" ||
                          choice === "rearrange" ||
                          choice === "preserve" ||
                          choice === "refurnish"
                        )
                          setFurniture(choice);
                      }}
                    >
                      <option value="">Follow my description</option>
                      {Object.entries(furniturePlans).map(([value, label]) => (
                        <option key={value} value={value}>
                          {label}
                        </option>
                      ))}
                    </select>
                    <small id="furniture-help">
                      {furniture
                        ? furnitureHelp[furniture]
                        : "Describe which pieces to keep, replace or move in your brief."}
                    </small>
                  </div>
                )}
                {refining && (
                  <button
                    type="button"
                    className="secondary-button refinement-toggle"
                    onClick={toggleRegion}
                    disabled={working}
                  >
                    {region ? "Clear area" : "Limit change to an area"}
                  </button>
                )}
              </div>
              {provider === null && !working && (
                <small className="studio-provider" id="generation-unavailable">
                  Image generation is currently unavailable.
                </small>
              )}
              {error && (
                <p className="studio-error" role="alert">
                  {error}
                </p>
              )}
              <div className="studio-action-dock">
                {renderPhase ? (
                  <div className="studio-working-dock">
                    <span>{renderPhaseTitle(renderPhase)}</span>
                    <button className="studio-quiet" type="button" onClick={stopWaiting}>
                      Stop waiting
                    </button>
                  </div>
                ) : (
                  <button
                    className="primary-button studio-generate"
                    aria-describedby={provider === null ? "generation-unavailable" : undefined}
                    type="submit"
                    disabled={!provider || !prompt.trim() || draggingRegion}
                  >
                    {refining ? "Apply change" : "Create design"}
                  </button>
                )}
              </div>
            </form>
          )}
          {variants.length > 0 && (
            <div className="studio-variant-heading">
              <h2>Variants</h2>
              <span>{variants.length}</span>
            </div>
          )}
          {variants.length > 0 && (
            <ol className="studio-variants">
              {variants.map((variant) => (
                <li key={variant.id}>
                  <button
                    className="studio-variant"
                    type="button"
                    aria-label={variant.label}
                    aria-pressed={variant.id === designId}
                    disabled={working}
                    onClick={() => {
                      if (composer)
                        drafts.current.set(`${designId}:${composer}`, {
                          prompt,
                          region,
                          furniture,
                        });
                      setComposer(null);
                      setRegion(undefined);
                      setError("");
                      selectDesign(variant, view === "compare" ? "compare" : "design");
                    }}
                  >
                    <img src={variant.url} alt="" loading="lazy" />
                    <span>
                      <strong>{variant.label}</strong>
                      {variant.furniture && (
                        <span>Furniture brief: {furniturePlans[variant.furniture]}</span>
                      )}
                      {variant.parentId && <span>Refinement</span>}
                    </span>
                  </button>
                </li>
              ))}
            </ol>
          )}
          {!composer && (
            <div className="studio-action-dock">
              {provider === null && (
                <small className="studio-provider">
                  You can browse these designs. Connect an image provider to create more.
                </small>
              )}
              <button
                className={
                  provider === null ? "secondary-button studio-new" : "primary-button studio-new"
                }
                type="button"
                onClick={() => openComposer("design")}
              >
                <span className="action-plus" aria-hidden="true" /> New variant
              </button>
            </div>
          )}
          {canUndo && !composer && (
            <button
              type="button"
              className="studio-quiet undo-design"
              onClick={undoDesign}
              disabled={working}
            >
              Undo last design
            </button>
          )}
          {active && saveMessage && (
            <div className="studio-save">
              <output>{saveMessage}</output>
              {onRetrySave && (
                <button type="button" className="studio-quiet" onClick={onRetrySave}>
                  Retry save
                </button>
              )}
              {onOpenSavedVersion && (
                <button type="button" className="studio-quiet" onClick={onOpenSavedVersion}>
                  Open saved version and keep a copy
                </button>
              )}
            </div>
          )}
        </aside>
      </div>
    </main>
  );
}
