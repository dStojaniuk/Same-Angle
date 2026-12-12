import { useCallback, useEffect, useRef, useState, type ChangeEvent } from "react";

import sampleDesign from "./assets/room-redesign.webp";
import { detectedFloorDraft, type FloorDraft } from "./floorDraft";
import { openRoomPhoto, sampleRoom, type RoomPhoto } from "./photo";
import { PhotoStudio, type StudioVariant } from "./PhotoStudio";
import { RoomComparison } from "./RoomComparison";
import { RoomEditor } from "./RoomEditor";
import type { RoomGeometry, RoomGuide } from "./roomRedesign";
import {
  copyConflictedDraft,
  deleteProject,
  getProject,
  getProjects,
  ProjectConflict,
  saveProject,
  summarizeProject,
  type ProjectSummary,
  type SavedProject,
} from "./savedProjects";

type SaveSession = { readonly baseRevision: number };
type ActiveRoom = { photo: RoomPhoto; restoredVariants?: StudioVariant[]; unsaved?: boolean } & (
  | { project?: never; saveSession?: never }
  | { project: SavedProject; saveSession: SaveSession }
);
type SaveState = "saving" | "saved" | "failed" | "conflict";
type PendingEdit = { project: SavedProject; session: SaveSession };
type PhotoToOpen =
  | { original: Blob; name: string }
  | { projectId: string; preserveDraft?: PendingEdit };

const saveMessages: Record<SaveState, string> = {
  saving: "Saving project…",
  saved: "Saved in this browser",
  failed: "Project could not be saved in this browser",
  conflict: "Unsaved: this project changed in another tab.",
};

function OpeningPhotoLabel({ idle }: { idle: string }) {
  const [visible, setVisible] = useState(false);
  useEffect(() => {
    const timer = window.setTimeout(() => setVisible(true), 500);
    return () => window.clearTimeout(timer);
  }, []);
  return visible ? "Opening photo…" : idle;
}

export function App() {
  const [manual, setManual] = useState(window.location.pathname === "/editor");
  const [welcome, setWelcome] = useState(!manual);
  const [room, setRoom] = useState<ActiveRoom & { selection: number }>({
    photo: sampleRoom,
    selection: 0,
  });
  const [detectedFloor, setDetectedFloor] = useState<{ photo: RoomPhoto; draft: FloorDraft }>();
  const [opening, setOpening] = useState<PhotoToOpen>();
  const loading = Boolean(opening);
  const uploading = Boolean(opening && "original" in opening);
  const [recoveringConflict, setRecoveringConflict] = useState(false);
  const [error, setError] = useState("");
  const [projects, setProjects] = useState<ProjectSummary[] | null>(null);
  const [projectsUnavailable, setProjectsUnavailable] = useState(false);
  const [showProjects, setShowProjects] = useState(false);
  const [saveStates, setSaveStates] = useState<Record<string, SaveState>>({});

  const input = useRef<HTMLInputElement>(null);
  const requestId = useRef(0);
  const activeVariantUrls = useRef<string[]>([]);
  const activeObjectUrl = useRef<string | null>(null);
  const focusSelectedHeading = useRef(false);
  const projectListRead = useRef({ id: 0, failed: false });
  const saveQueue = useRef(Promise.resolve());
  const recentEdits = useRef(new Map<string, PendingEdit>());
  const committed = useRef(new Map<string, SavedProject>());
  const lastProjectEdits = useRef(new WeakMap<SaveSession, SavedProject>());
  const savedRevisions = useRef(new WeakMap<SaveSession, number>());

  const temporary = useRef(new WeakSet<SaveSession>());
  const deleting = useRef(new Set<string>());
  const unsaved = room.unsaved;
  const saveState = !unsaved && room.project && (saveStates[room.project.id] ?? "saved");
  const saveMessage = saveState ? saveMessages[saveState] : "";

  const refreshProjects = useCallback(async () => {
    const read = projectListRead.current;
    const id = ++read.id;
    const beforeRead = new Map(committed.current);

    try {
      const stored = await getProjects();
      if (id !== read.id) return;

      const latest = new Map(stored.map((project) => [project.id, project]));

      // The read can finish after a draft has been saved or edited in this tab.
      for (const [projectId, project] of committed.current) {
        const fromStorage = latest.get(projectId);
        if (
          beforeRead.get(projectId) !== project &&
          (!fromStorage || (fromStorage.revision ?? 0) < project.revision)
        ) {
          latest.set(projectId, summarizeProject(project));
        }
      }

      for (const [projectId, { project }] of recentEdits.current) {
        latest.set(projectId, summarizeProject(project));
      }

      setProjects([...latest.values()]);
      read.failed = false;
      setProjectsUnavailable(false);
    } catch {
      if (id !== read.id) return;

      read.failed = true;
      setProjectsUnavailable(true);
    }
  }, []);

  const queueSave = useCallback(
    (project: SavedProject, session: SaveSession) => {
      if (deleting.current.has(project.id)) return;
      const edit = { project, session };
      lastProjectEdits.current.set(session, project);
      recentEdits.current.set(project.id, edit);
      setSaveStates((current) => ({ ...current, [project.id]: "saving" }));
      setProjects((current) => [
        summarizeProject(project),
        ...(current ?? []).filter(({ id }) => id !== project.id),
      ]);

      const write = saveQueue.current.then(async () => {
        // Reading a newer draft in another editor session cannot advance this edit's revision.
        const revision = savedRevisions.current.get(session) ?? session.baseRevision;
        const saved = await saveProject(project, revision);
        savedRevisions.current.set(session, saved.revision);
        committed.current.set(project.id, saved);
        return saved;
      });
      saveQueue.current = write.then(
        () => undefined,
        () => undefined,
      );
      void write.then(
        (saved) => {
          if (projectListRead.current.failed) void refreshProjects();
          if (recentEdits.current.get(project.id) !== edit) return;

          recentEdits.current.delete(project.id);
          setProjects((current) => [
            summarizeProject(saved),
            ...(current ?? []).filter(({ id }) => id !== saved.id),
          ]);
          setSaveStates((current) => ({ ...current, [project.id]: "saved" }));
        },
        (error: unknown) => {
          if (recentEdits.current.get(project.id) === edit) {
            setSaveStates((current) => ({
              ...current,
              [project.id]: error instanceof ProjectConflict ? "conflict" : "failed",
            }));
          }
        },
      );
    },
    [refreshProjects],
  );

  const updateProject = useCallback(
    (
      change:
        | Pick<SavedProject, "draft">
        | Pick<SavedProject, "variants">
        | Pick<SavedProject, "geometry">
        | Pick<SavedProject, "requirementsText">
        | Pick<SavedProject, "guides">,
    ) => {
      if (!room.project) return;

      const project = lastProjectEdits.current.get(room.saveSession) ?? room.project;
      const next = { ...project, ...change, updatedAt: Date.now() };
      if (temporary.current.has(room.saveSession))
        lastProjectEdits.current.set(room.saveSession, next);
      else queueSave(next, room.saveSession);
    },
    [room.project, room.saveSession, queueSave],
  );

  const onGeometry = useCallback(
    (geometry: RoomGeometry) => {
      updateProject({ geometry });
      const draft = detectedFloorDraft(geometry, room.photo);
      if (draft) setDetectedFloor({ photo: room.photo, draft });
    },
    [updateProject, room.photo],
  );

  const onDraftChange = useCallback(
    (draft: FloorDraft) => updateProject({ draft }),
    [updateProject],
  );
  const onVariantsChange = useCallback(
    (variants: StudioVariant[]) => {
      const urls = variants.map(({ url }) => url);
      for (const previous of activeVariantUrls.current) {
        if (!urls.includes(previous)) URL.revokeObjectURL(previous);
      }
      activeVariantUrls.current = urls;
      updateProject({ variants: variants.map(({ url: _url, ...saved }) => saved) });
    },
    [updateProject],
  );
  const onGuidesChange = useCallback(
    (guides: RoomGuide[]) => updateProject({ guides }),
    [updateProject],
  );

  function selectRoom(next: ActiveRoom) {
    // Preview URLs live for the selected room, including across React Fast Refresh.
    if (activeObjectUrl.current) URL.revokeObjectURL(activeObjectUrl.current);

    activeVariantUrls.current.forEach((url) => URL.revokeObjectURL(url));

    activeObjectUrl.current = next.photo.url.startsWith("blob:") ? next.photo.url : null;
    const restoredVariants = next.project?.variants?.map((variant) => ({
      ...variant,
      url: URL.createObjectURL(variant.image),
    }));
    activeVariantUrls.current = restoredVariants?.map(({ url }) => url) ?? [];
    const floor = next.project?.geometry && detectedFloorDraft(next.project.geometry, next.photo);
    setDetectedFloor(floor ? { photo: next.photo, draft: floor } : undefined);
    setRoom((previous) => ({ ...next, restoredVariants, selection: previous.selection + 1 }));
    setWelcome(false);
    setShowProjects(false);
  }

  async function findProject(id: string): Promise<PendingEdit> {
    const project = await getProject(id).catch(() => committed.current.get(id));
    const unsaved = recentEdits.current.get(id);
    if (unsaved) return unsaved;

    if (!project) throw new Error("The saved project could not be opened. Try again.");

    return { project, session: { baseRevision: project.revision ?? 0 } };
  }

  function confirmReplacingPhoto() {
    if (!room.unsaved || !room.project) return true;
    const draft = lastProjectEdits.current.get(room.saveSession);
    if (!draft) return true;
    const floorChanged =
      draft.draft.outline !== room.project.draft.outline ||
      draft.draft.corners !== room.project.draft.corners;
    if (
      !(
        draft.requirementsText?.trim() ||
        draft.guides?.length ||
        draft.variants?.length ||
        floorChanged
      )
    )
      return true;

    return window.confirm(
      "This project has unsaved changes. Replace it and discard them? Choose Cancel to keep working or save the project.",
    );
  }

  async function loadPhoto(source: PhotoToOpen) {
    const request = ++requestId.current;
    const preserveDraft = "projectId" in source ? source.preserveDraft : undefined;
    let preparedPhoto: RoomPhoto | undefined;

    setError("");
    setOpening(source);
    if (preserveDraft) setRecoveringConflict(true);

    try {
      const selected =
        "projectId" in source
          ? (preserveDraft ?? (await findProject(source.projectId)))
          : undefined;
      if (request !== requestId.current) return;
      const input = "original" in source ? source : selected?.project;
      if (!input) throw new Error("The saved project could not be opened. Try again.");

      const { original, name } = input;
      const id = selected?.project.id ?? crypto.randomUUID();
      const photo = await openRoomPhoto(original, name, !selected);
      preparedPhoto = photo;
      if (request !== requestId.current || !confirmReplacingPhoto()) return;

      if (preserveDraft) {
        const recovery = await copyConflictedDraft(preserveDraft.project).catch(() => {
          throw new Error("The draft copy could not be saved. Your draft is still here.");
        });
        const { copy, saved: stored } = recovery;
        committed.current.set(copy.id, copy);
        if (recentEdits.current.get(id) !== preserveDraft) {
          setProjects((current) => [summarizeProject(copy), ...(current ?? [])]);
          throw new Error("The draft changed during recovery. Your latest edits are still here.");
        }

        recentEdits.current.delete(id);
        if (stored) committed.current.set(id, stored);
        else committed.current.delete(id);
        setProjects((current) => [
          summarizeProject(copy),
          ...(stored ? [summarizeProject(stored)] : []),
          ...(current ?? []).filter((project) => project.id !== id),
        ]);
        setSaveStates((current) => ({ ...current, [id]: "saved" }));
        void refreshProjects();

        if (request !== requestId.current) return;

        const project = stored ?? copy;
        focusSelectedHeading.current = true;
        selectRoom({
          photo: { ...photo, name: project.name },
          project,
          saveSession: { baseRevision: project.revision ?? 0 },
        });
      } else if (selected) {
        const lastWrite = committed.current.get(id);
        const newest =
          lastWrite && lastWrite.revision > selected.project.revision
            ? { project: lastWrite, session: { baseRevision: lastWrite.revision } }
            : selected;
        const { project, session } = recentEdits.current.get(id) ?? newest;
        focusSelectedHeading.current = true;
        selectRoom({ photo, project, saveSession: session });
      } else {
        const project = {
          id,
          name,
          original,
          thumbnail: photo.thumbnail,
          draft: { outline: photo.outline, corners: null },
          updatedAt: Date.now(),
          revision: 0,
        };
        const saveSession = { baseRevision: 0 };

        focusSelectedHeading.current = !manual;
        temporary.current.add(saveSession);
        selectRoom({ photo, project, saveSession, unsaved: true });
      }
      preparedPhoto = undefined;
    } catch (reason) {
      if (request === requestId.current) {
        setError(reason instanceof Error ? reason.message : "The photo could not be opened.");
      }
    } finally {
      if (preparedPhoto) URL.revokeObjectURL(preparedPhoto.url);
      if (request === requestId.current) setOpening(undefined);
      if (preserveDraft) setRecoveringConflict(false);
    }
  }

  function handleUpload(event: ChangeEvent<HTMLInputElement>) {
    const file = event.currentTarget.files?.[0];
    event.currentTarget.value = "";
    if (file) void loadPhoto({ original: file, name: file.name });
  }

  function openProject(project: ProjectSummary) {
    void loadPhoto({ projectId: project.id });
  }

  function openSavedVersion() {
    if (!room.project || loading || recoveringConflict) return;

    const preserveDraft = recentEdits.current.get(room.project.id);
    if (!preserveDraft) return;

    void loadPhoto({ projectId: room.project.id, preserveDraft });
  }

  function openHome() {
    requestId.current += 1;
    setOpening(undefined);
    setError("");
    setManual(false);
    setWelcome(true);
    setShowProjects(false);
  }

  function openSample() {
    if (!confirmReplacingPhoto()) return;

    requestId.current += 1;
    setOpening(undefined);
    setError("");
    focusSelectedHeading.current = true;
    selectRoom({ photo: sampleRoom });
  }

  function closeProjects() {
    if (opening && "projectId" in opening) {
      requestId.current += 1;
      setOpening(undefined);
    }
    setShowProjects(false);
  }

  function toggleProjects() {
    if (showProjects) return closeProjects();
    void refreshProjects();
    setShowProjects(true);
  }

  function focusHeading(heading: HTMLHeadingElement | null) {
    if (heading && focusSelectedHeading.current) {
      focusSelectedHeading.current = false;
      heading.focus();
    }
  }

  function saveCurrentProject() {
    if (!room.project || !temporary.current.delete(room.saveSession)) return;
    setRoom((current) => ({ ...current, unsaved: false }));
    queueSave(lastProjectEdits.current.get(room.saveSession) ?? room.project, room.saveSession);
  }

  async function removeProject(project: ProjectSummary) {
    if (
      deleting.current.has(project.id) ||
      !window.confirm(`Delete “${project.name}” and its saved variants from this device?`)
    )
      return;
    const selection = requestId.current;
    deleting.current.add(project.id);
    try {
      await saveQueue.current;
      await deleteProject(project.id, project.revision);
      recentEdits.current.delete(project.id);
      committed.current.delete(project.id);
      if (room.project?.id === project.id && selection === requestId.current) {
        selectRoom({ photo: sampleRoom });
        setWelcome(true);
        setManual(false);
        setShowProjects(true);
      }
      await refreshProjects();
    } catch (reason) {
      setError(
        reason instanceof ProjectConflict
          ? "This project changed. Check its latest version before deleting."
          : "The project could not be deleted.",
      );
      await refreshProjects();
    } finally {
      deleting.current.delete(project.id);
    }
  }

  function retrySave() {
    if (!room.project) return;

    const edit = recentEdits.current.get(room.project.id);

    if (edit) queueSave({ ...edit.project, updatedAt: Date.now() }, edit.session);
  }

  const studioVisible = !manual && !welcome && !showProjects;

  return (
    <div className="same-angle" data-screen={manual ? "manual" : welcome ? "welcome" : "studio"}>
      <header className="app-header" inert={recoveringConflict}>
        <div className="header-content">
          <button type="button" className="brand" onClick={openHome}>
            <span className="brand-mark" aria-hidden="true" />
            Same Angle
          </button>
          <nav className="header-actions" aria-label="Studio navigation">
            {unsaved && !showProjects && !welcome && (
              <button
                className="primary-button"
                type="button"
                disabled={loading}
                onClick={saveCurrentProject}
              >
                Save project
              </button>
            )}
            {manual && (
              <button
                type="button"
                className="text-button"
                onClick={() => {
                  closeProjects();
                  setManual(false);
                }}
              >
                Redesign studio
              </button>
            )}
            <button
              type="button"
              className="text-button"
              aria-expanded={showProjects}
              aria-controls="saved-projects"
              onClick={toggleProjects}
            >
              Saved projects
            </button>
            {(!welcome || showProjects) && (
              <button
                type="button"
                className="secondary-button"
                disabled={uploading}
                aria-busy={uploading}
                onClick={() => input.current?.click()}
              >
                {uploading ? <OpeningPhotoLabel idle="Open photo" /> : "Open photo"}
              </button>
            )}
          </nav>
          <input
            type="file"
            aria-label="Room photo"
            accept="image/jpeg,image/png,.jpg,.jpeg,.png"
            hidden
            ref={input}
            onChange={handleUpload}
          />
        </div>
      </header>
      {error && (
        <p className="notice error" role="alert">
          {error}
        </p>
      )}
      <section
        id="saved-projects"
        className="project-tray"
        hidden={!showProjects}
        inert={recoveringConflict}
        aria-labelledby="saved-projects-title"
      >
        <div className="project-list-heading">
          <h1 id="saved-projects-title">Projects on this device</h1>
          <button type="button" className="text-button" onClick={closeProjects}>
            {manual ? "Back to editor" : welcome ? "Back to home" : "Back to room"}
          </button>
        </div>
        {projectsUnavailable && <p>Local project storage is unavailable.</p>}
        {projects === null ? (
          projectsUnavailable ? null : (
            <output>Loading projects…</output>
          )
        ) : projects.length === 0 ? (
          unsaved ? (
            <p>
              Your current room is still a draft. Return to it and choose Save project to keep it in
              this browser.
            </p>
          ) : (
            <p>Open a photo to start a project.</p>
          )
        ) : (
          <ul className="project-list">
            {[...projects]
              .sort((a, b) => b.updatedAt - a.updatedAt)
              .map((project) => (
                <li key={project.id}>
                  <button
                    type="button"
                    className="project-card"
                    onClick={() => openProject(project)}
                  >
                    {project.thumbnail && <img src={project.thumbnail} alt="" loading="lazy" />}
                    <span className="project-card-caption">
                      <strong>
                        {opening && "projectId" in opening && opening.projectId === project.id ? (
                          <OpeningPhotoLabel idle={project.name} />
                        ) : (
                          project.name
                        )}
                      </strong>
                      <span>
                        {project.variantCount} {project.variantCount === 1 ? "variant" : "variants"}
                      </span>
                      <time dateTime={new Date(project.updatedAt).toISOString()}>
                        {new Date(project.updatedAt).toLocaleDateString()}
                      </time>
                      {(saveStates[project.id] === "failed" ||
                        saveStates[project.id] === "conflict") && <span>Unsaved in this tab</span>}
                    </span>
                  </button>
                  <button
                    type="button"
                    className="text-button project-delete"
                    disabled={loading || saveStates[project.id] === "saving"}
                    aria-label={`Delete ${project.name}`}
                    onClick={() => void removeProject(project)}
                  >
                    Delete
                  </button>
                </li>
              ))}
          </ul>
        )}
      </section>
      {welcome && !showProjects && (
        <main className="welcome-view" inert={loading}>
          <figure className="welcome-proof">
            <div className="welcome-result">
              <RoomComparison
                base={sampleRoom.url}
                baseLabel="Original"
                design={sampleDesign}
                designLabel="Natural textures"
              />
            </div>
            <figcaption>
              <span>Sample living room</span>
              <button type="button" className="text-button" onClick={openSample}>
                See demo <span className="action-arrow" aria-hidden="true" />
              </button>
            </figcaption>
          </figure>
          <div className="welcome-copy">
            <h1>Redesign your room.</h1>
            <p>
              Try furniture and finishes in your own photo. Slide between the original and each
              design.
            </p>
            <button
              type="button"
              className="primary-button"
              disabled={uploading}
              aria-busy={uploading}
              onClick={() => input.current?.click()}
            >
              {uploading ? <OpeningPhotoLabel idle="Open photo" /> : "Open photo"}{" "}
              <span className="action-arrow" aria-hidden="true" />
            </button>
            {room.project && (
              <button
                type="button"
                className="text-button"
                onClick={() => {
                  focusSelectedHeading.current = true;
                  setWelcome(false);
                }}
              >
                Resume current project
              </button>
            )}
            <small>JPG or PNG up to 25 MiB</small>
          </div>
        </main>
      )}
      <div hidden={!studioVisible} inert={loading || recoveringConflict}>
        <PhotoStudio
          key={room.selection}
          photo={room.photo}
          headingRef={studioVisible ? focusHeading : undefined}
          active={studioVisible}
          initialVariants={room.restoredVariants}
          onVariantsChange={onVariantsChange}
          saveMessage={saveMessage}
          onRetrySave={saveState === "failed" ? retrySave : undefined}
          onOpenSavedVersion={saveState === "conflict" ? openSavedVersion : undefined}
          initialGeometry={room.project?.geometry}
          onGeometry={onGeometry}
          initialRequirements={room.project?.requirementsText}
          onRequirementsChange={(requirementsText) => updateProject({ requirementsText })}
          initialGuides={room.project?.guides}
          onGuidesChange={onGuidesChange}
          onOpenManual={() => setManual(true)}
        />
      </div>
      <div hidden={!manual}>
        <RoomEditor
          active={manual}
          key={room.selection}
          photo={room.photo}
          modelFloor={detectedFloor?.photo === room.photo ? detectedFloor.draft : undefined}
          initialDraft={room.project?.draft}
          onDraftChange={onDraftChange}
          saveMessage={manual ? saveMessage : ""}
          onRetrySave={saveState === "failed" ? retrySave : undefined}
          onOpenSavedVersion={saveState === "conflict" ? openSavedVersion : undefined}
          recoveringConflict={recoveringConflict}
          onOpenSample={openSample}
          headingRef={manual ? focusHeading : undefined}
        />
      </div>
    </div>
  );
}
