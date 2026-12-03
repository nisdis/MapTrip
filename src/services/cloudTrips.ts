import { upload } from "@vercel/blob/client";
import { isVideo, type Trip, type TripPhoto } from "../types/trip";
import { videoExt } from "../utils/media";
import { getPhotoBlob } from "./photoStore";
import { fromStoredTrip, toStoredTrip, type StoredTrip } from "./tripStore";

/**
 * The trip as the request body: gzipped where the browser can (a long trip is
 * several MB of JSON, more than a request may carry; gzip makes it ~5x smaller).
 */
async function tripBody(trip: Trip): Promise<{ body: BodyInit; type: string }> {
  // This device's bookkeeping stays on this device.
  const rest: Trip = { ...trip };
  delete rest.ownerId;
  delete rest.summaryOnly;
  delete rest.line;
  delete rest.renamed;
  const json = JSON.stringify(toStoredTrip(rest));
  if (typeof CompressionStream === "undefined") return { body: json, type: "application/json" };
  const stream = new Blob([json]).stream().pipeThrough(new CompressionStream("gzip"));
  return { body: await new Response(stream).blob(), type: "application/gzip" };
}

export const cloudPhotoPath = (userId: string, photoId: string, ext = "jpg") => `trips/${userId}/${photoId}.${ext}`;

/** True if the trip has photos that aren't in the cloud yet. */
export function hasUnsyncedPhotos(trip: Trip): boolean {
  return (trip.photos ?? []).some((p) => !p.cloudPath);
}

/** Uploads one photo or video to its place in the private cloud store; returns that path (null if it's not on this device). */
export async function uploadPhoto(userId: string, photo: TripPhoto): Promise<string | null> {
  const blob = await getPhotoBlob(photo.id);
  if (!blob) return null;
  const video = isVideo(photo) && !!photo.mime;
  const path = cloudPhotoPath(userId, photo.id, video ? videoExt(photo.mime!) : "jpg");
  await upload(path, blob, {
    access: "private",
    contentType: video ? photo.mime : "image/jpeg",
    handleUploadUrl: "/api/photos/upload",
    // Videos are large: send them in parts (retried separately).
    multipart: video,
  });
  return path;
}

async function uploadPhotos(userId: string, photos: TripPhoto[]): Promise<TripPhoto[]> {
  const result: TripPhoto[] = [];
  for (const photo of photos) {
    if (photo.cloudPath) {
      result.push(photo);
      continue;
    }
    const path = await uploadPhoto(userId, photo);
    if (!path) continue; // photo no longer on this device; skip it
    result.push({ ...photo, cloudPath: path });
  }
  return result;
}

/**
 * Uploads any pending photos, then saves the trip for the signed-in user.
 * Returns the trip as it should now be stored locally.
 */
export async function saveTripToCloud(trip: Trip, userId: string): Promise<Trip> {
  let photos = trip.photos;
  try {
    if (photos?.length) photos = await uploadPhotos(userId, photos);
  } catch (e) {
    throw new Error(
      e instanceof Error && e.message ? `Photo upload failed: ${e.message}` : "Photo upload failed",
    );
  }
  const toSave: Trip = { ...trip, photos };

  let response: Response;
  try {
    const { body, type } = await tripBody(toSave);
    response = await fetch("/api/trips", {
      method: "POST",
      headers: { "Content-Type": type },
      body,
    });
  } catch {
    throw new Error("You appear to be offline. Try again when connected.");
  }
  if (response.status === 401) throw new Error("Please sign in to save to the cloud");
  if (response.status === 413) throw new Error("This trip is too large to save to the cloud");
  const body = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(body.message || "Failed to save to cloud");
  const saved: Trip = { ...toSave, cloudSyncedAt: body.syncedAt as number };
  delete saved.renamed; // the new name went up with the rest
  return saved;
}

/**
 * Sends a new name for a trip already in the account. Returns when the account
 * was updated, or null if the trip isn't in the account (any more).
 */
export async function renameCloudTrip(id: string, name: string): Promise<number | null> {
  const res = await fetch(`/api/trips?id=${encodeURIComponent(id)}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name }),
  });
  if (res.status === 404) return null;
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body.message || "Couldn't rename the trip in your account");
  return body.syncedAt as number;
}

/** Every trip in the account, without tracks (to list them on any device). */
export async function listCloudTrips(): Promise<Trip[]> {
  const res = await fetch("/api/trips");
  if (!res.ok) throw new Error("Couldn't load your trips");
  const body = (await res.json()) as { trips: Trip[] };
  return body.trips.map((t) => ({ ...t, summaryOnly: true }));
}

/** One trip in full, to open it on this device. */
export async function fetchCloudTrip(id: string): Promise<Trip> {
  let res: Response;
  try {
    res = await fetch(`/api/trips?id=${encodeURIComponent(id)}`);
  } catch {
    throw new Error("Connect to the internet to open this trip the first time.");
  }
  if (res.status === 404) throw new Error("This trip is no longer in your account.");
  if (!res.ok) throw new Error("Couldn't download the trip");
  const { trip } = (await res.json()) as { trip: StoredTrip };
  const full = fromStoredTrip(trip);
  delete full.summaryOnly;
  delete full.line;
  return full;
}

/** Removes a trip from the account (and so from its share link, Explore and other devices). */
export async function deleteCloudTrip(id: string): Promise<void> {
  const res = await fetch(`/api/trips?id=${encodeURIComponent(id)}`, { method: "DELETE" });
  // Already gone counts as done.
  if (!res.ok && res.status !== 404) throw new Error("Couldn't delete the trip from your account");
}

// Deletions made offline, sent when the connection is back (so the trip
// doesn't stay in the account, on its share link, or come back on sync).
const DELETES_KEY = "pendingTripDeletes";

export function pendingDeletes(): string[] {
  try {
    const v = JSON.parse(localStorage.getItem(DELETES_KEY) ?? "[]");
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];
  } catch {
    return [];
  }
}

function setPendingDeletes(ids: string[]) {
  try {
    localStorage.setItem(DELETES_KEY, JSON.stringify(ids));
  } catch {
    /* storage unavailable: the delete is retried from the trip's next sync */
  }
}

export const queueDelete = (id: string) => setPendingDeletes([...new Set([...pendingDeletes(), id])]);
export const unqueueDelete = (id: string) => setPendingDeletes(pendingDeletes().filter((x) => x !== id));

// Photos uploaded for a live share whose trip was then discarded: deleted
// from the cloud, now or (offline) on the next sync.
const PHOTO_DELETES_KEY = "pendingPhotoDeletes";

export function pendingPhotoDeletes(): string[] {
  try {
    const v = JSON.parse(localStorage.getItem(PHOTO_DELETES_KEY) ?? "[]");
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];
  } catch {
    return [];
  }
}

function setPendingPhotoDeletes(ids: string[]) {
  try {
    if (ids.length) localStorage.setItem(PHOTO_DELETES_KEY, JSON.stringify(ids));
    else localStorage.removeItem(PHOTO_DELETES_KEY);
  } catch {
    /* storage unavailable: tried once, now */
  }
}

/** Sends the queued photo deletions; any that fail stay queued. */
export async function flushPhotoDeletes(): Promise<void> {
  const ids = pendingPhotoDeletes();
  if (!ids.length) return;
  const res = await fetch("/api/photos/delete", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ ids: ids.slice(0, 200) }),
  });
  // Signed out: kept for when you sign in again. Bad ids (400) are dropped.
  if (!res.ok && res.status !== 400) throw new Error("Couldn't delete the photos");
  const sent = new Set(ids.slice(0, 200));
  setPendingPhotoDeletes(pendingPhotoDeletes().filter((id) => !sent.has(id)));
}

/** Deletes these photos from the cloud (now if online, else on the next sync). */
export function deleteCloudPhotos(ids: string[]): void {
  if (!ids.length) return;
  setPendingPhotoDeletes([...new Set([...pendingPhotoDeletes(), ...ids])]);
  void flushPhotoDeletes().catch(() => undefined);
}
