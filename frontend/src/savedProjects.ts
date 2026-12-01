import type { FloorDraft } from "./floorDraft";
import { isRoomGeometry, type RoomGeometry, type FurniturePlan } from "./roomRedesign";

export type SavedVariant = {
  id: string;
  label: string;
  brief: string;
  image: Blob;
  parentId?: string;
  reviewNotes?: string[];
  furniture?: FurniturePlan;
};

type VariantDetails = Omit<SavedVariant, "image">;

export type SavedProject = {
  id: string;
  name: string;
  geometry?: RoomGeometry;
  original: Blob;
  variants?: SavedVariant[];
  thumbnail?: string;
  draft: FloorDraft;
  updatedAt: number;
  revision: number;
};

export type ProjectSummary = Pick<
  SavedProject,
  "id" | "name" | "updatedAt" | "revision" | "thumbnail"
> & {
  variantCount: number;
};

export function summarizeProject({
  id,
  name,
  updatedAt,
  revision,
  thumbnail,
  variants,
}: SavedProject): ProjectSummary {
  return { id, name, updatedAt, revision, thumbnail, variantCount: variants?.length ?? 0 };
}

type StoredImage = Blob | { bytes: ArrayBuffer; mimeType: string };
type ProjectDraft = Omit<SavedProject, "original" | "variants" | "geometry"> & {
  variants?: VariantDetails[];
  hasGeometry?: boolean;
  design?: StoredImage;
  designVersion?: string;
};
type OriginalPhoto = { id: string; original: StoredImage };
type StoredDesign = { id: string; image: StoredImage };
const encodedImages = new WeakMap<Blob, Promise<StoredImage>>();

function designRecordId(projectId: string, variantId?: string): string {
  return variantId ? `design:${projectId}:${variantId}` : `design:${projectId}`;
}

function encodeImage(image: Blob): Promise<StoredImage> {
  const cached = encodedImages.get(image);
  if (cached) return cached;

  // Some WebKit environments cannot store a File or Blob directly in IndexedDB.
  const encoded = image.arrayBuffer().then((bytes) => ({ bytes, mimeType: image.type }));
  encodedImages.set(image, encoded);
  void encoded.catch(() => encodedImages.delete(image));
  return encoded;
}

function decodeImage(image: StoredImage): Blob {
  if (image instanceof Blob) return image;

  const decoded = new Blob([image.bytes], { type: image.mimeType });
  encodedImages.set(decoded, Promise.resolve(image));
  return decoded;
}

function readProject(transaction: IDBTransaction, id: string): () => SavedProject | undefined {
  const room: IDBRequest<ProjectDraft | undefined> = transaction.objectStore(projectStore).get(id);
  const photos = transaction.objectStore(photoStore);
  const original: IDBRequest<OriginalPhoto | undefined> = photos.get(id);
  const geometry = photos.get(`geometry:${id}`);
  const legacy: IDBRequest<StoredDesign | undefined> = photos.get(designRecordId(id));
  const storedVariants: [VariantDetails, IDBRequest<StoredDesign | undefined>][] = [];

  room.onsuccess = () => {
    for (const variant of room.result?.variants ?? []) {
      storedVariants.push([variant, photos.get(designRecordId(id, variant.id))]);
    }
  };

  return () => {
    if (!room.result || !original.result) return;

    const {
      design,
      designVersion,
      hasGeometry: _hasGeometry,
      variants: details,
      ...project
    } = room.result;
    const variants = storedVariants.flatMap(([variant, request]) =>
      request.result ? [{ ...variant, image: decodeImage(request.result.image) }] : [],
    );
    const previous = legacy.result?.image ?? design;
    if (!details && previous) {
      variants.push({
        id: designVersion ?? "legacy",
        label: "Variant 1",
        brief: "",
        image: decodeImage(previous),
      });
    }

    return {
      ...project,
      geometry: isRoomGeometry(geometry.result?.geometry) ? geometry.result.geometry : undefined,
      original: decodeImage(original.result.original),
      variants,
    };
  };
}

async function encodeVariants(variants: SavedVariant[] = []) {
  return Promise.all(
    variants.map(async ({ image, ...details }) => ({
      details,
      image: await encodeImage(image),
    })),
  );
}

const projectStore = "rooms";
const photoStore = "photos";

export class ProjectConflict extends Error {}

function openDatabase(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const open = indexedDB.open("same-angle-studio", 1);

    open.onupgradeneeded = () => {
      open.result.createObjectStore(projectStore, { keyPath: "id" });
      open.result.createObjectStore(photoStore, { keyPath: "id" });
    };

    open.onsuccess = () => resolve(open.result);
    open.onerror = () => reject(open.error);
  });
}

async function transaction<T>(
  mode: IDBTransactionMode,
  operation: (transaction: IDBTransaction) => () => T,
): Promise<T> {
  const database = await openDatabase();

  try {
    return await new Promise((resolve, reject) => {
      const transaction = database.transaction([projectStore, photoStore], mode);
      const read = operation(transaction);

      transaction.oncomplete = () => {
        try {
          resolve(read());
        } catch (error) {
          reject(error);
        }
      };
      transaction.onabort = () =>
        reject(transaction.error ?? new Error("Local project storage was interrupted."));
    });
  } finally {
    database.close();
  }
}

export function getProjects(): Promise<ProjectSummary[]> {
  return transaction("readonly", (transaction) => {
    const rooms: IDBRequest<ProjectDraft[]> = transaction.objectStore(projectStore).getAll();
    const photoKeys = transaction.objectStore(photoStore).getAllKeys();

    return () => {
      const originals = new Set(photoKeys.result);
      return rooms.result.flatMap(
        ({ id, name, updatedAt, revision, thumbnail, variants, design, designVersion }) =>
          originals.has(id)
            ? [
                {
                  id,
                  name,
                  updatedAt,
                  revision,
                  thumbnail,
                  variantCount: variants?.length ?? Number(Boolean(design || designVersion)),
                },
              ]
            : [],
      );
    };
  });
}

export function getProject(id: string): Promise<SavedProject | undefined> {
  return transaction("readonly", (transaction) => readProject(transaction, id));
}

export async function copyConflictedDraft({
  original,
  variants,
  ...draft
}: SavedProject): Promise<{ copy: SavedProject; saved: SavedProject } | undefined> {
  const copy = {
    ...draft,
    id: crypto.randomUUID(),
    name: `${draft.name} (local draft)`,
    updatedAt: Date.now(),
    revision: 1,
  };

  const [storedOriginal, storedVariants] = await Promise.all([
    encodeImage(original),
    encodeVariants(variants),
  ]);

  // The saved revision and the local copy must belong to the same transaction.
  return transaction("readwrite", (transaction) => {
    const rooms = transaction.objectStore(projectStore);
    const photos = transaction.objectStore(photoStore);
    const readSaved = readProject(transaction, draft.id);
    const savedRoom: IDBRequest<ProjectDraft | undefined> = rooms.get(draft.id);
    const savedOriginal: IDBRequest<OriginalPhoto | undefined> = photos.get(draft.id);

    savedOriginal.onsuccess = () => {
      if (!savedRoom.result || !savedOriginal.result) return;

      const { geometry, ...metadata } = copy;
      if (geometry) photos.add({ id: `geometry:${copy.id}`, geometry });
      rooms.add({
        ...metadata,
        hasGeometry: Boolean(geometry),
        variants: storedVariants.map(({ details }) => details),
      });
      photos.add({ id: copy.id, original: storedOriginal });
      for (const { details, image } of storedVariants) {
        photos.add({ id: designRecordId(copy.id, details.id), image });
      }
    };

    return () => {
      const saved = readSaved();
      return saved && { copy: { ...copy, original, variants }, saved };
    };
  });
}

export async function saveProject(
  { original, variants, geometry, ...project }: SavedProject,
  expectedRevision: number,
): Promise<SavedProject> {
  let conflict = false;
  const revision = expectedRevision + 1;
  const [storedOriginal, storedVariants] = await Promise.all([
    expectedRevision === 0 ? encodeImage(original) : undefined,
    encodeVariants(variants),
  ]);

  try {
    return await transaction("readwrite", (transaction) => {
      const rooms = transaction.objectStore(projectStore);
      const existing: IDBRequest<ProjectDraft | undefined> = rooms.get(project.id);

      existing.onsuccess = () => {
        if ((existing.result?.revision ?? 0) !== expectedRevision) {
          conflict = true;
          transaction.abort();
          return;
        }

        const photos = transaction.objectStore(photoStore);
        const details = storedVariants.map((variant) => variant.details);
        if (geometry && !existing.result?.hasGeometry)
          photos.put({ id: `geometry:${project.id}`, geometry });
        rooms.put({
          ...project,
          hasGeometry: Boolean(geometry || existing.result?.hasGeometry),
          variants: details,
          revision,
        });
        if (!existing.result && storedOriginal) {
          photos.add({ id: project.id, original: storedOriginal });
        }

        const before = new Set(existing.result?.variants?.map(({ id }) => id));
        const after = new Set(details.map(({ id }) => id));
        for (const { details, image } of storedVariants) {
          if (!before.has(details.id))
            photos.put({ id: designRecordId(project.id, details.id), image });
        }
        for (const id of before) {
          if (!after.has(id)) photos.delete(designRecordId(project.id, id));
        }
        if (existing.result && !existing.result.variants) photos.delete(designRecordId(project.id));
      };

      return () => ({ ...project, original, variants, geometry, revision });
    });
  } catch (error) {
    if (conflict) throw new ProjectConflict();
    throw error;
  }
}

export function deleteProject(id: string, expectedRevision: number): Promise<void> {
  let conflict = false;
  return transaction("readwrite", (transaction) => {
    const rooms = transaction.objectStore(projectStore);
    const photos = transaction.objectStore(photoStore);
    const entry: IDBRequest<ProjectDraft | undefined> = rooms.get(id);
    entry.onsuccess = () => {
      if (entry.result && (entry.result.revision ?? 0) !== expectedRevision) {
        conflict = true;
        return;
      }
      for (const variant of entry.result?.variants ?? [])
        photos.delete(designRecordId(id, variant.id));
      photos.delete(designRecordId(id));
      photos.delete(`geometry:${id}`);
      photos.delete(id);
      rooms.delete(id);
    };
    return () => {
      if (conflict) throw new ProjectConflict();
    };
  });
}
