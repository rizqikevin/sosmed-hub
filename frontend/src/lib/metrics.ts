import type { Target } from "./types"

const META_PLATFORMS = new Set(["facebook", "instagram", "threads"])

export function canSyncMetaTarget(
  target: Pick<
    Target,
    "platform" | "status" | "publishMode" | "externalPostId"
  >
) {
  return (
    target.status === "published" &&
    target.publishMode === "live" &&
    Boolean(target.externalPostId) &&
    META_PLATFORMS.has(target.platform)
  )
}

export function isAutoSyncedNote(notes?: string | null) {
  return Boolean(notes && notes.trim().toLowerCase().startsWith("auto-sync meta"))
}
