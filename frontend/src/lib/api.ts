import type {
  Analytics,
  AssistantActionOutcome,
  AssistantActionProposal,
  AuditLog,
  AutomationLog,
  AutomationRule,
  AutomationSimResult,
  AutomationStatus,
  Bootstrap,
  ContentTemplate,
  MediaAsset,
  Post,
  ShortLink,
} from "./types"

type HttpError = Error & { status?: number }

export async function throwResponseError(
  response: Response,
  fallback: string
): Promise<never> {
  if (response.status === 401) window.location.replace("/login")
  let message = `${fallback} (${response.status})`
  try {
    const body = (await response.json()) as { error?: unknown }
    if (typeof body?.error === "string" && body.error.trim())
      message = body.error.trim()
  } catch {
    // Abaikan jika body bukan JSON.
  }
  const error = new Error(message) as HttpError
  error.status = response.status
  throw error
}

export async function getJson<T>(path: string): Promise<T> {
  const response = await fetch(path)
  if (!response.ok) await throwResponseError(response, "Gagal memuat data")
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

export async function postAssistantChat(payload: {
  message: string
  history: { role: string; content: string }[]
  planId?: string
}): Promise<{
  reply: string
  planId?: string | null
  sources?: { title: string; url: string }[]
  items?: { date: string; title: string; caption: string }[]
  actionProposal?: AssistantActionProposal | null
}> {
  const response = await fetch("/api/assistant/chat", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  })
  if (!response.ok)
    await throwResponseError(response, "Asisten gagal merespons")
  return response.json()
}

export async function postAssistantConfirm(planId: string): Promise<{
  count: number
}> {
  const response = await fetch("/api/assistant/confirm", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ planId }),
  })
  if (!response.ok) await throwResponseError(response, "Gagal menyimpan draft")
  return response.json()
}

export async function postAssistantPlanShortcuts(payload: {
  planId: string
  mode: "by_date" | "next_slot"
  timeHhmm?: string
}): Promise<{ actionProposal: AssistantActionProposal }> {
  const response = await fetch("/api/assistant/plan-shortcuts", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  })
  if (!response.ok)
    await throwResponseError(response, "Gagal menyiapkan shortcut jadwal")
  return response.json()
}

export async function postAssistantActionConfirm(payload: {
  actionId: string
  acknowledge?: boolean
}): Promise<AssistantActionOutcome> {
  const response = await fetch("/api/assistant/actions/confirm", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  })
  if (!response.ok)
    await throwResponseError(response, "Gagal menjalankan aksi")
  return response.json()
}

export async function postAssistantActionCancel(actionId: string): Promise<{
  actionId: string
  status: "cancelled"
}> {
  const response = await fetch("/api/assistant/actions/cancel", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ actionId }),
  })
  if (!response.ok)
    await throwResponseError(response, "Gagal membatalkan aksi")
  return response.json()
}

export async function loadAutomationsData(): Promise<{
  status: AutomationStatus
  rules: AutomationRule[]
  logs: AutomationLog[]
}> {
  const [status, rulesRes, logsRes] = await Promise.all([
    getJson<AutomationStatus>("/api/automations/status"),
    getJson<{ rules: AutomationRule[] }>("/api/automations/rules"),
    getJson<{ logs: AutomationLog[] }>("/api/automations/logs?limit=60"),
  ])
  return { status, rules: rulesRes.rules, logs: logsRes.logs }
}

export async function saveAutomationRule(
  payload: Record<string, unknown>,
  id?: string | null
): Promise<{ rule: AutomationRule }> {
  const url = id
    ? `/api/automations/rules/${encodeURIComponent(id)}`
    : "/api/automations/rules"
  const response = await fetch(url, {
    method: id ? "PUT" : "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  })
  if (!response.ok)
    await throwResponseError(response, "Gagal menyimpan aturan auto-reply")
  return response.json()
}

export async function deleteAutomationRule(
  id: string
): Promise<{ deleted: boolean }> {
  const response = await fetch(
    `/api/automations/rules/${encodeURIComponent(id)}`,
    { method: "DELETE" }
  )
  if (!response.ok)
    await throwResponseError(response, "Gagal menghapus aturan auto-reply")
  return response.json()
}

export async function simulateAutomation(payload: {
  platform: "instagram" | "facebook" | "threads"
  channelId: string
  mediaId: string
  commenterName: string
  commentText: string
  isNestedReply: boolean
}): Promise<AutomationSimResult> {
  const response = await fetch("/api/automations/simulate", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  })
  if (!response.ok)
    await throwResponseError(response, "Gagal menjalankan simulasi komentar")
  return response.json()
}

export async function loadTemplatesData(): Promise<ContentTemplate[]> {
  const response = await getJson<{ templates: ContentTemplate[] }>(
    "/api/templates"
  )
  return response.templates
}

export async function saveContentTemplate(
  payload: Record<string, unknown>,
  id?: string | null
): Promise<{ template: ContentTemplate }> {
  const url = id ? `/api/templates/${encodeURIComponent(id)}` : "/api/templates"
  const response = await fetch(url, {
    method: id ? "PUT" : "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  })
  if (!response.ok)
    await throwResponseError(response, "Gagal menyimpan template konten")
  return response.json()
}

export async function deleteContentTemplate(
  id: string
): Promise<{ deleted: boolean }> {
  const response = await fetch(`/api/templates/${encodeURIComponent(id)}`, {
    method: "DELETE",
  })
  if (!response.ok)
    await throwResponseError(response, "Gagal menghapus template konten")
  return response.json()
}

export async function markTemplateUsed(
  id: string
): Promise<{ template: ContentTemplate }> {
  const response = await fetch(
    `/api/templates/${encodeURIComponent(id)}/use`,
    { method: "POST" }
  )
  if (!response.ok)
    await throwResponseError(response, "Gagal mencatat pemakaian template")
  return response.json()
}

export async function loadShortLinksData(): Promise<ShortLink[]> {
  const response = await getJson<{ links: ShortLink[] }>("/api/links")
  return response.links
}

export async function saveShortLink(
  payload: Record<string, unknown>,
  id?: string | null
): Promise<{ link: ShortLink }> {
  const url = id ? `/api/links/${encodeURIComponent(id)}` : "/api/links"
  const response = await fetch(url, {
    method: id ? "PUT" : "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  })
  if (!response.ok)
    await throwResponseError(response, "Gagal menyimpan short link")
  return response.json()
}

export async function deleteShortLink(
  id: string
): Promise<{ deleted: boolean }> {
  const response = await fetch(`/api/links/${encodeURIComponent(id)}`, {
    method: "DELETE",
  })
  if (!response.ok)
    await throwResponseError(response, "Gagal menghapus short link")
  return response.json()
}
