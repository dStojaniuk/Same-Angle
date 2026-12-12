import { useEffect, useRef, useState, type FormEvent } from "react";

import sampleDesign from "./assets/room-redesign.webp";
import warmDesign from "./assets/room-warm.webp";
import { sampleRoom, type RoomPhoto } from "./photo";
import { RefinementArea } from "./RefinementArea";
import { RoomComparison } from "./RoomComparison";
import { alignConnectedGuides, remainingEstimates } from "./roomConstraints";
import { alignRoomEdge, readGuidePixels } from "./roomGuideAlignment";
import { RoomGuideMarker, RoomGuideOverlay } from "./RoomGuides";
import {
  furnitureHelp,
  furniturePlans,
  maxRoomGuides,
  readRoomGeometry,
  redesignRoom,
  type EditRegion,
  type FurniturePlan,
  type GuideKind,
  type RoomEdge,
  type RoomGeometry,
  type RoomGuide,
  type RoomProvider,
} from "./roomRedesign";
import { RoomStructure } from "./RoomStructure";
import type { SavedVariant } from "./savedProjects";
import { RenderProgress, type RenderPhase } from "./StudioRenderProgress";
import { designBrief, stylePresets, variantDraft, type StylePreset } from "./stylePresets";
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
type GuideEdit = {
  index: number;
  alignment?:
    | { kind: "reading" | "unchanged" | "unavailable" }
    | { kind: "preview"; edge: RoomEdge; guides: RoomGuide[] };
};
const guideLabels = {
  fixed: "Fixed edge",
  direction: "Surface direction",
  clearance: "Keep-clear area",
};

function GuideNumbers({ guides }: { guides: RoomGuide[] }) {
  return guides.map((guide, index) => {
    // Stay clear of shared corners and of the comparison slider at the center.
    const [x, y] =
      guide.kind === "clearance"
        ? [(guide.region[0] + guide.region[2]) / 2, guide.region[1]]
        : guide.edge[0].map((start, axis) => start + (guide.edge[1][axis] - start) / 3);
    return (
      <span
        aria-hidden="true"
        key={index}
        className="studio-guide-number"
        data-kind={guide.kind}
        style={{
          left: `clamp(12px, ${x * 100}%, 100% - 12px)`,
          top: `clamp(12px, ${y * 100}%, 100% - 12px)`,
        }}
      >
        {index + 1}
      </span>
    );
  });
}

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
    brief: "Use an oak coffee table, a linen sofa and an olive armchair.",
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
export function PhotoStudio({
  photo,
  headingRef,
  active,
  initialVariants,
  onVariantsChange,
  initialGeometry,
  onGeometry,
  initialRequirements,
  onRequirementsChange,
  initialGuides,
  onGuidesChange,
  onOpenManual,
  saveMessage,
  onRetrySave,
  onOpenSavedVersion,
}: {
  photo: RoomPhoto;
  headingRef?: (element: HTMLHeadingElement | null) => void;
  active: boolean;
  initialVariants?: StudioVariant[];
  onVariantsChange: (variants: StudioVariant[]) => void;
  initialGeometry?: RoomGeometry;
  onGeometry: (geometry: RoomGeometry) => void;
  initialRequirements?: string;
  onRequirementsChange: (text: string) => void;
  initialGuides?: RoomGuide[];
  onGuidesChange: (guides: RoomGuide[]) => void;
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
  const [showGuides, setShowGuides] = useState(false);
  const [guidePanelOpen, setGuidePanelOpen] = useState(false);
  const [requirementsText, setRequirementsText] = useState(initialRequirements ?? "");
  const [guides, setGuides] = useState(initialGuides ?? []);
  const [guideKind, setGuideKind] = useState<GuideKind>();
  const [guideEdit, setGuideEdit] = useState<GuideEdit>();
  const [showComparisonGuides, setShowComparisonGuides] = useState(false);
  const [provider, setProvider] = useState<RoomProvider | null>();
  const [furniture, setFurniture] = useState<FurniturePlan>();
  const [preset, setPreset] = useState<StylePreset | null>(null);
  const [prompt, setPrompt] = useState("");
  const [region, setRegion] = useState<EditRegion>();
  const [draggingRegion, setDraggingRegion] = useState(false);
  const analysisRequest = useRef<AnalysisRequest | null>(null);
  const [renderPhase, setRenderPhase] = useState<RenderPhase>();
  const [error, setError] = useState("");
  const generation = useRef<AbortController | null>(null);
  const promptInput = useRef<HTMLTextAreaElement>(null);
  const drafts = useRef(
    new Map<
      string,
      { prompt: string; preset: StylePreset | null; region?: EditRegion; furniture?: FurniturePlan }
    >(),
  );
  const focusPrompt = useRef(false);
  const viewBeforeGeometry = useRef<PhotoView>("original");
  const stage = useRef<HTMLDivElement>(null);

  const minRegionWidth = Math.min(1, minEditSidePx / photo.width);
  const minRegionHeight = Math.min(1, minEditSidePx / photo.height);
  const design = variants.find(({ id }) => id === designId);
  const comparison = variants.find(({ id }) => id === comparisonId);
  const designUrl = design?.url ?? "";
  const refining = composer === "refine";
  const working = Boolean(renderPhase);
  const brief = designBrief(prompt, preset);
  const briefTooLong = brief.length > maxStylePrompt;
  const promptLimit = preset ? maxStylePrompt - preset.description.length - 2 : maxStylePrompt;
  const geometry = analysis.kind === "ready" ? analysis.geometry : undefined;
  const requirements = requirementsText
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);
  const invalidRequirements =
    requirements.length > 12 || requirements.some((line) => line.length > 160);
  const previewEdges = remainingEstimates(geometry?.edges ?? [], guides);
  const hasGeometry = Boolean(geometry?.depthPreview || geometry?.surfaces.length);
  // Older analyses only have projected planes. A null semantic mask means no visible wall.
  const guideSurfaces = geometry?.surfaces.filter(
    (surface) => surface.kind !== "wall" || geometry.visibleWallMask === undefined,
  );
  const hasGuides = Boolean(
    geometry?.visibleWallMask ||
    previewEdges.length ||
    guideSurfaces?.some(({ contours, outline }) => (contours ? contours.length : outline)),
  );
  const guidesVisible = view === "original" && showGuides && hasGuides && !guideKind && !guideEdit;
  const editedGuide = guideEdit && guides[guideEdit.index];
  const alignment = view === "original" ? guideEdit?.alignment : undefined;
  const showOriginalGuides =
    comparisonId === "" && Boolean(design?.guides?.length || design?.estimatedEdges?.length);
  const canEditGuides = !refining && !working;
  const canMarkGuides = canEditGuides && guides.length < maxRoomGuides;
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
    return () => {
      analysisRequest.current?.controller.abort();
      analysisRequest.current = null;
      generation.current?.abort();
    };
  }, []);

  useEffect(() => {
    if (composer && focusPrompt.current) {
      focusPrompt.current = false;
      const input = promptInput.current;
      input?.form?.scrollIntoView({ block: "nearest" });
      input?.focus({ preventScroll: true });
    }
  }, [composer]);

  function updateVariants(next: DisplayVariant[]) {
    setVariants(next);
    onVariantsChange(next.filter((variant): variant is StudioVariant => Boolean(variant.image)));
  }

  function selectDesign(variant: DisplayVariant, nextView: PhotoView) {
    setGuideKind(undefined);
    setGuideEdit(undefined);
    setDesignId(variant.id);
    setComparisonId(variant.parentId ?? "");
    setView(nextView);
  }

  function closeComposer() {
    drafts.current.delete(`${designId}:${composer}`);
    setComposer(null);
    setPreset(null);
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
      setPreset(draft.preset);
      setRegion(draft.region);
    } else if (next === "design" && design) {
      const history = [design];
      let parentId = design.parentId;
      for (const variant of [...variants].reverse()) {
        if (variant.id === parentId) {
          history.unshift(variant);
          parentId = variant.parentId;
        }
      }
      const inherited = variantDraft(history);
      setPrompt(inherited.prompt);
      setPreset(inherited.preset);
    } else {
      setPreset(null);
      setPrompt("");
    }
    setError("");
    if (next === "refine") {
      setGuideKind(undefined);
      setView("design");
    }
    focusPrompt.current = true;
    setComposer(next);
  }

  function undoDesign() {
    const removed = variants.at(-1);
    const next = variants.slice(0, -1);
    const previous = next.find(({ id }) => id === removed?.parentId) ?? next.at(-1);
    updateVariants(next);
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
    if (
      !provider ||
      generation.current ||
      !brief ||
      briefTooLong ||
      invalidRequirements ||
      draggingRegion ||
      guideKind
    )
      return;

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
      const usedGuides = !revision && guides.length ? guides : undefined;
      const pending = analysis.kind === "pending" ? analysisRequest.current : null;
      const renderGeometry = revision
        ? undefined
        : pending
          ? await waitForGeometry(pending.result, controller.signal)
          : geometry;
      controller.signal.throwIfAborted();
      const estimatedEdges = remainingEstimates(renderGeometry?.edges ?? [], guides);
      const { image: result, reviewNotes } = await redesignRoom(
        photo,
        brief,
        provider,
        estimatedEdges ?? [],
        controller.signal,
        {
          furniture: refining ? undefined : furniture,
          requirements,
          guides: usedGuides,
          revision: revision && { image: revision, region },
          onRequest: () => setRenderPhase("rendering"),
          onProgress: (phase) => {
            if (generation.current === controller) setRenderPhase(phase);
          },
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

      let label = preset?.name ?? `Variant ${variants.length + 1}`;
      for (let index = 2; variants.some((item) => item.label === label); index++) {
        label = `${preset?.name ?? "Variant"} ${index}`;
      }
      const variant: StudioVariant = {
        id: crypto.randomUUID(),
        label,
        ...(refining && design ? { parentId: design.id } : {}),
        furniture: refining ? design?.furniture : furniture,
        brief: prompt.trim(),
        preset,
        requirements,
        image: result,
        reviewNotes: reviewNotes ?? (refining ? design?.reviewNotes : undefined),
        guides: usedGuides,
        estimatedEdges: estimatedEdges?.length ? estimatedEdges : undefined,
        url: resultUrl,
      };
      resultUrl = undefined;
      updateVariants([...variants, variant]);
      setCanUndo(true);
      selectDesign(variant, refining || usedGuides || reviewNotes?.length ? "compare" : "design");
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
    setError(
      provider === "codex"
        ? "Stopped waiting. The local Codex job is being cancelled."
        : "Stopped waiting. The provider may still be finishing this design.",
    );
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
    setGuideEdit(undefined);
    setShowGuides(!guidesVisible);
    setView("original");
  }

  function updateGuides(next: RoomGuide[]) {
    setGuides(next);
    onGuidesChange(next);
    if (next.length >= maxRoomGuides) setGuideKind(undefined);
  }

  function startMarking(kind: GuideKind) {
    setGuideEdit(undefined);
    setView("original");
    setGuideKind(kind);
    stage.current?.scrollIntoView({ block: "nearest" });
  }

  function replaceSelectedGuide(guide: RoomGuide) {
    if (!guideEdit) return;

    updateGuides(guides.map((current, index) => (index === guideEdit.index ? guide : current)));
    setGuideEdit({ index: guideEdit.index });
    setGuideKind(undefined);
  }

  async function suggestAlignment() {
    if (!guideEdit || !editedGuide || editedGuide.kind === "clearance") return;

    const pending: GuideEdit = { index: guideEdit.index, alignment: { kind: "reading" } };
    setView("original");
    setGuideEdit(pending);
    stage.current?.scrollIntoView({ block: "start" });
    let next: GuideEdit["alignment"];
    try {
      const edge = alignRoomEdge(await readGuidePixels(photo.url), editedGuide.edge);
      const proposed = edge && alignConnectedGuides(guides, guideEdit.index, edge);
      next =
        edge && proposed && proposed !== guides
          ? { kind: "preview", edge, guides: proposed }
          : { kind: "unchanged" };
    } catch {
      next = { kind: "unavailable" };
    }
    setGuideEdit((current) => (current === pending ? { ...pending, alignment: next } : current));
  }

  function renderStage() {
    if (view === "structure" && geometry)
      return <RoomStructure photoUrl={photo.url} geometry={geometry} />;
    if (view === "compare" && designUrl) {
      return (
        <>
          <RoomComparison
            key={`${comparisonId}:${designId}`}
            base={comparison?.url ?? photo.url}
            baseLabel={comparison?.label ?? "Original"}
            design={designUrl}
            designLabel={design?.label ?? "Design"}
          />
          {showOriginalGuides && showComparisonGuides && (
            <>
              <RoomGuideOverlay guides={design?.guides} estimatedEdges={design?.estimatedEdges} />
              {design?.guides && <GuideNumbers guides={design.guides} />}
            </>
          )}
        </>
      );
    }
    if (view === "original" && guideKind) {
      return (
        <RoomGuideMarker
          key={`${guideKind}:${guideEdit?.index ?? "new"}`}
          kind={guideKind}
          photo={photo}
          guides={guideEdit ? guides.filter((_, index) => index !== guideEdit.index) : guides}
          onGuide={guideEdit ? replaceSelectedGuide : (guide) => updateGuides([...guides, guide])}
          onFinish={() => setGuideKind(undefined)}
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
              : guidesVisible && previewEdges.length
                ? "Original room with estimated architectural seams"
                : guidesVisible
                  ? "Original room with estimated surfaces"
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
        {view === "original" && guidePanelOpen && (
          <RoomGuideOverlay
            guides={
              guideEdit && alignment?.kind === "preview"
                ? alignment.guides.map((item, i) => (i === guideEdit.index ? guides[i] : item))
                : guides
            }
            selectedIndex={guideEdit?.index}
            alignedEdge={alignment?.kind === "preview" ? alignment.edge : undefined}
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
            {previewEdges.map(([[x1, y1], [x2, y2]], index) => (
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
                {view === "structure"
                  ? "Original room in 3D"
                  : view === "original"
                    ? "Original photo"
                    : design?.label}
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
                    disabled={Boolean(region || guideKind)}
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
          <div className="studio-preview-footer">
            {view === "compare" && design && (variants.length > 1 || showOriginalGuides) && (
              <div className="studio-comparison-options">
                {variants.length > 1 && (
                  <div className="studio-compare-with">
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
                {showOriginalGuides && (
                  <label className="studio-reference-toggle">
                    <input
                      type="checkbox"
                      checked={showComparisonGuides}
                      onChange={(event) => setShowComparisonGuides(event.currentTarget.checked)}
                    />
                    Show guides
                  </label>
                )}
              </div>
            )}
            {design && !region && (view === "compare" || view === "design") && (
              <div className="studio-result-actions">
                {!composer && (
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
          {design?.requirements?.length && (view === "design" || view === "compare") ? (
            <details
              className="studio-details studio-review-notes"
              key={"requirements-" + design.id}
            >
              <summary>
                <span>Requirements used for this design</span>
              </summary>
              <div className="studio-detail-body">
                {design.parentId && (
                  <p>Refinements skip automatic review. Check these requirements on the photo.</p>
                )}
                <ul>
                  {design.requirements.map((item, index) => (
                    <li key={index}>{item}</li>
                  ))}
                </ul>
              </div>
            </details>
          ) : null}
          {design?.reviewNotes?.length && (view === "design" || view === "compare") ? (
            <details
              className="studio-details studio-review-notes"
              key={design.id}
              open={!design.parentId}
            >
              <summary>
                <span>Review notes</span>
                <span className="geometry-status">
                  {design.parentId
                    ? "Earlier draft"
                    : design.reviewNotes.length === 1
                      ? "1 note"
                      : `${design.reviewNotes.length} notes`}
                </span>
              </summary>
              <div className="studio-detail-body">
                {design.parentId && (
                  <p>
                    These notes come from the earlier draft. Check which details still need
                    attention.
                  </p>
                )}
                <ul>
                  {design.reviewNotes.map((note, index) => (
                    <li key={index}>{note}</li>
                  ))}
                </ul>
              </div>
            </details>
          ) : null}
          <div className="studio-photo-tools" hidden={Boolean(region)}>
            <details
              className="studio-details"
              onToggle={({ currentTarget }) => {
                setGuidePanelOpen(currentTarget.open);
                if (!currentTarget.open) {
                  setGuideKind(undefined);
                  setGuideEdit(undefined);
                }
              }}
            >
              <summary>
                <span>Perspective guides</span>
                {guides.length > 0 && (
                  <span className="geometry-status">{guides.length} marked</span>
                )}
              </summary>
              <div className="studio-detail-body">
                {!guideKind && (
                  <p>
                    Choose a tool, then mark two points on the original. Trace a fixed edge along a
                    door or corner, follow the direction of a surface or mark a passage to keep
                    clear.
                  </p>
                )}
                <div className="studio-detail-actions">
                  {!(guideKind && guideEdit) && (
                    <>
                      <button
                        className="secondary-button"
                        type="button"
                        aria-pressed={guideKind === "fixed"}
                        disabled={!canMarkGuides}
                        onClick={() => startMarking("fixed")}
                      >
                        Mark fixed edges
                      </button>
                      <button
                        className="secondary-button"
                        type="button"
                        aria-pressed={guideKind === "direction"}
                        disabled={!canMarkGuides}
                        onClick={() => startMarking("direction")}
                      >
                        Mark surface directions
                      </button>
                      <button
                        className="secondary-button"
                        type="button"
                        aria-pressed={guideKind === "clearance"}
                        disabled={!canMarkGuides}
                        onClick={() => startMarking("clearance")}
                      >
                        Mark keep-clear area
                      </button>
                    </>
                  )}
                  {guideKind && (
                    <button
                      className="secondary-button"
                      type="button"
                      onClick={() => setGuideKind(undefined)}
                    >
                      Finish marking
                    </button>
                  )}
                  {guides.length > 0 && !guideKind && (
                    <button
                      className="studio-quiet"
                      type="button"
                      disabled={!canEditGuides}
                      onClick={() => {
                        setGuideEdit(undefined);
                        updateGuides(guides.slice(0, -1));
                      }}
                    >
                      Remove last guide
                    </button>
                  )}
                </div>
                {guides.length > 0 && !guideKind && (
                  <div className="studio-guide-adjustment">
                    <div className="studio-detail-actions">
                      <label htmlFor="guide-to-adjust">Guide to adjust</label>
                      <select
                        id="guide-to-adjust"
                        value={guideEdit?.index ?? ""}
                        disabled={!canEditGuides}
                        onChange={(event) => {
                          const value = event.currentTarget.value;
                          setGuideEdit(value === "" ? undefined : { index: Number(value) });
                          setView("original");
                        }}
                      >
                        <option value="">Choose a guide</option>
                        {guides.map(({ kind }, index) => (
                          <option key={index} value={index}>
                            {guideLabels[kind]} {index + 1}
                          </option>
                        ))}
                      </select>
                    </div>
                    {editedGuide && (
                      <div className="studio-detail-actions">
                        {alignment?.kind === "preview" && editedGuide.kind !== "clearance" ? (
                          <>
                            <button
                              type="button"
                              className="secondary-button"
                              disabled={!canEditGuides}
                              onClick={() => {
                                updateGuides(alignment.guides);
                                setGuideEdit({ index: guideEdit.index });
                              }}
                            >
                              Use aligned line
                            </button>
                            <button
                              type="button"
                              className="studio-quiet"
                              onClick={() => setGuideEdit({ index: guideEdit.index })}
                            >
                              Discard preview
                            </button>
                          </>
                        ) : (
                          editedGuide.kind !== "clearance" && (
                            <button
                              type="button"
                              className="secondary-button"
                              disabled={!canEditGuides || alignment?.kind === "reading"}
                              onClick={() => void suggestAlignment()}
                            >
                              Suggest alignment
                            </button>
                          )
                        )}
                        {alignment?.kind !== "preview" && (
                          <button
                            type="button"
                            className="studio-quiet"
                            disabled={!canEditGuides}
                            onClick={() => {
                              setGuideEdit({ index: guideEdit.index });
                              setView("original");
                              setGuideKind(editedGuide.kind);
                              stage.current?.scrollIntoView({ block: "start" });
                            }}
                          >
                            Redraw selected guide
                          </button>
                        )}
                      </div>
                    )}
                    {alignment && (
                      <output>
                        {alignment.kind === "reading"
                          ? "Reading the photo…"
                          : alignment.kind === "preview"
                            ? "Dashed line is current. Solid line is proposed."
                            : alignment.kind === "unchanged"
                              ? "No clearer edge found nearby."
                              : "Could not read the original photo."}
                      </output>
                    )}
                  </div>
                )}
              </div>
            </details>
            <details className="studio-details">
              <summary>
                <span>Room layout</span>
              </summary>
              <div className="studio-detail-body">
                <output className="geometry-status">{geometryStatus}</output>
                {analysis.kind === "failed" && <p className="studio-error">{analysis.message}</p>}
                <div className="studio-detail-actions">
                  {hasGuides && (
                    <button
                      className="studio-quiet"
                      type="button"
                      aria-pressed={guidesVisible}
                      disabled={Boolean(region || guideKind)}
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
                      disabled={Boolean(region || guideKind)}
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
          </div>
        </section>
        <aside
          className="studio-sidebar"
          aria-label={design ? "Room variants" : "Design direction"}
        >
          {composer && (
            <form className="studio-form" onSubmit={(event) => void submit(event)}>
              {!working && design && (
                <div className="studio-composer-heading">
                  <h2>{refining ? "Refine a detail" : "New variant"}</h2>
                  <button type="button" className="studio-quiet" onClick={closeComposer}>
                    Cancel
                  </button>
                </div>
              )}
              {renderPhase && <RenderProgress phase={renderPhase} onStop={stopWaiting} />}
              <div className="studio-compose-fields" hidden={working}>
                <label htmlFor="room-direction" className={design ? undefined : "first-direction"}>
                  {refining ? "What should change?" : "What would you change?"}
                </label>
                <textarea
                  id="room-direction"
                  ref={promptInput}
                  value={prompt}
                  onChange={(event) => setPrompt(event.currentTarget.value)}
                  placeholder={
                    refining
                      ? "Change just the armchair fabric to olive linen."
                      : "Keep my sofa and add a desk by the window."
                  }
                  maxLength={maxStylePrompt}
                  aria-describedby={briefTooLong ? "room-direction-limit" : undefined}
                  rows={4}
                  disabled={working}
                />
                {briefTooLong && (
                  <p className="studio-error" id="room-direction-limit">
                    Shorten this brief to {promptLimit.toLocaleString("en-US")} characters before
                    generating.
                  </p>
                )}
                {!refining && (
                  <details className="studio-details studio-style-options">
                    <summary>
                      <span>Style and furniture</span>
                      {(preset || furniture) && (
                        <span className="geometry-status">
                          {[preset?.name, furniture && furniturePlans[furniture]]
                            .filter(Boolean)
                            .join(" · ")}
                        </span>
                      )}
                    </summary>
                    <div className="studio-detail-body style-picker">
                      <label htmlFor="room-style">Style preset</label>
                      <select
                        id="room-style"
                        value={preset?.name ?? ""}
                        onChange={(event) => {
                          const name = event.currentTarget.value;
                          setPreset(stylePresets.find((style) => style.name === name) ?? null);
                        }}
                        aria-describedby={preset ? "style-description" : undefined}
                        disabled={working}
                      >
                        <option value="">No preset</option>
                        {stylePresets.map((style) => (
                          <option
                            key={style.name}
                            value={style.name}
                            disabled={designBrief(prompt, style).length > maxStylePrompt}
                          >
                            {style.name}
                          </option>
                        ))}
                      </select>
                      {preset && <small id="style-description">{preset.description}</small>}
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
                        <option value="">Use description</option>
                        {Object.entries(furniturePlans).map(([value, label]) => (
                          <option key={value} value={value}>
                            {label}
                          </option>
                        ))}
                      </select>
                      <small id="furniture-help">
                        {furniture
                          ? furnitureHelp[furniture]
                          : "Specify any exceptions in your description."}
                      </small>
                    </div>
                  </details>
                )}
                <details className="studio-details studio-style-options">
                  <summary>
                    <span>Project requirements</span>
                    {requirements.length > 0 && (
                      <span className="geometry-status">{requirements.length} pinned</span>
                    )}
                  </summary>
                  <div className="studio-detail-body">
                    <label htmlFor="room-requirements">Keep in every design</label>
                    <textarea
                      id="room-requirements"
                      rows={3}
                      value={requirementsText}
                      placeholder={"Keep the window clear\nKeep the oak floor"}
                      aria-describedby="requirement-help"
                      disabled={working}
                      onChange={(event) => {
                        setRequirementsText(event.currentTarget.value);
                        onRequirementsChange(event.currentTarget.value);
                      }}
                    />
                    <small id="requirement-help">
                      One per line. These apply to all new variants and refinements. Check each
                      result against the list.
                    </small>
                  </div>
                </details>
                {invalidRequirements && (
                  <p className="studio-error" role="alert">
                    Use up to 12 requirements of 160 characters each.
                  </p>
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
              {!working && (
                <small className="studio-provider" id="generation-provider">
                  {provider === undefined
                    ? "Checking whether rendering is available…"
                    : provider === "codex"
                      ? "Sends your photo and instructions to OpenAI through your Codex account."
                      : provider === "openai"
                        ? "Sends the photo and brief to OpenAI using the configured API key."
                        : "Rendering is unavailable. You can keep editing. We’ll check again automatically."}
                </small>
              )}
              {error && (
                <p className="studio-error" role="alert">
                  {error}
                </p>
              )}
              {!renderPhase && (
                <div className="studio-action-dock">
                  <button
                    className="primary-button studio-generate"
                    aria-describedby="generation-provider"
                    type="submit"
                    disabled={
                      !provider ||
                      !brief ||
                      briefTooLong ||
                      invalidRequirements ||
                      draggingRegion ||
                      Boolean(guideKind)
                    }
                  >
                    {refining ? "Apply change" : "Create design"}
                  </button>
                </div>
              )}
            </form>
          )}
          {variants.length > 0 && (
            <div className="studio-variant-heading">
              <h2>Variants</h2>
              {!composer && (
                <button
                  className={
                    provider === null ? "secondary-button studio-new" : "primary-button studio-new"
                  }
                  type="button"
                  onClick={() => openComposer("design")}
                >
                  <span className="action-plus" aria-hidden="true" /> New variant
                </button>
              )}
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
                    aria-describedby={
                      variant.image && variant.brief ? `variant-brief-${variant.id}` : undefined
                    }
                    aria-pressed={variant.id === designId}
                    disabled={working}
                    onClick={() => {
                      if (composer)
                        drafts.current.set(`${designId}:${composer}`, {
                          prompt,
                          preset,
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
                      {variant.furniture && <span>{furniturePlans[variant.furniture]}</span>}
                      {variant.parentId && <span>Refinement</span>}
                      {variant.image && variant.brief && (
                        <span
                          id={`variant-brief-${variant.id}`}
                          className="variant-brief"
                          title={variant.brief}
                        >
                          {variant.brief}
                        </span>
                      )}
                    </span>
                  </button>
                </li>
              ))}
            </ol>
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
