import type { Analytics, AuditLog, Bootstrap, MediaAsset, Post } from "./types"

export async function getJson<T>(path: string): Promise<T> {
  const response = await fetch(path)
  if (response.status === 401) window.location.replace("/login")
  if (!response.ok) throw new Error(`Gagal memuat data (${response.status})`)
  return response.json()
}

export async function loadMediaData(): Promise<MediaAsset[]> {
  const response = await getJson<{ media: MediaAsset[] }>("/api/media")
  return response.media
}

export async function loadAnalyticsData(): Promise<{
  analytics: Analytics
  logs: AuditLog[]
}> {
  const [analytics, logsResponse] = await Promise.all([
    getJson<Analytics>("/api/analytics"),
    getJson<{ logs: AuditLog[] }>("/api/logs?limit=80"),
  ])
  return { analytics, logs: logsResponse.logs }
}

export async function loadCalendarData(): Promise<Bootstrap> {
  const [bootstrap, postsResponse] = await Promise.all([
    getJson<Omit<Bootstrap, "posts">>("/api/bootstrap"),
    getJson<{ posts: Post[] }>("/api/posts"),
  ])
  return { ...bootstrap, posts: postsResponse.posts }
}
