import type {
  AssistantActionOutcome,
  AssistantActionPreview,
  AssistantActionPreviewItem,
  AssistantActionProposal,
  AssistantActionResultItem,
  AssistantActionStatus,
  AssistantHistoryEntry,
  AssistantItem,
  AssistantMessage,
  AssistantRisk,
  AssistantSession,
  AssistantSource,
} from "./types"

const STORAGE_KEY = "sosmedhub.assistant.sessions.v1"
const MAX_HISTORY = 20
const MAX_CONTENT = 12000

const VALID_RISKS = new Set<AssistantRisk>(["low", "medium", "high"])
const VALID_ACTION_STATUSES = new Set<AssistantActionStatus>([
  "pending",
  "blocked",
  "executed",
  "partial",
  "failed",
  "cancelled",
  "expired",
])

export const EXAMPLE_PROMPTS = [
  {
    label: "Edukasi 7 hari",
    prompt:
      "Buat rencana konten 7 hari tentang edukasi kartu RFID untuk mahasiswa, gaya santai dan praktis.",
  },
  {
    label: "Promosi unit 7 hari",
    prompt:
      "Susun rencana konten 7 hari untuk promosi layanan kampus dengan hook kuat, poin ringkas, dan CTA jelas.",
  },
  {
    label: "Riset tren 7 hari",
    prompt:
      "Riset tren konten media sosial terbaru lalu susun rencana 7 hari berdasarkan temuan tersebut dan sebutkan sumbernya.",
  },
  {
    label: "Behind the scenes 7 hari",
    prompt:
      "Buat rencana konten 7 hari seri behind the scenes tim dengan caption personal dan hashtag relevan.",
  },
]

export const SHORTCUT_PROMPTS = [
  {
    label: "Tinjau antrean jatuh tempo",
    prompt: "Jalankan antrean jadwal yang sudah jatuh tempo sekarang.",
  },
  {
    label: "Isi slot berikutnya",
    prompt: "Masukkan semua draft saya ke slot kosong berikutnya.",
  },
  {
    label: "Muat contoh demo",
    prompt: "Muat postingan contoh simulasi untuk uji kalender.",
  },
]

export const REVISION_PROMPTS = [
  {
    label: "Nada lebih santai",
    prompt:
      "Ubah nada caption hari 1 sampai 3 agar lebih santai, pertahankan bagian lainnya.",
  },
  {
    label: "Perkuat CTA",
    prompt: "Perkuat CTA di hari 5 dan 7 tanpa mengubah judul.",
  },
  {
    label: "Revisi berbasis riset",
    prompt:
      "Riset referensi terbaru lalu revisi caption hari 2 dan 4, sebutkan sumbernya.",
  },
]

export function newId(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function")
    return crypto.randomUUID()
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`
}

export function safeSourceUrl(raw: string): string | null {
  if (
    typeof raw !== "string" ||
    !raw.trim() ||
    raw.length > 2048 ||
    raw.includes("\0")
  )
    return null
  try {
    const url = new URL(raw)
    if (
      (url.protocol !== "https:" && url.protocol !== "http:") ||
      url.username ||
      url.password
    )
      return null
    return url.href
  } catch {
    return null
  }
}

export function sanitizeSources(sources: unknown): AssistantSource[] {
  if (!Array.isArray(sources)) return []
  return sources
    .filter(
      (source): source is AssistantSource =>
        Boolean(
          source &&
            typeof source === "object" &&
            typeof source.title === "string" &&
            typeof source.url === "string"
        )
    )
    .map((source) => ({
      title: source.title.trim().slice(0, 300) || "Sumber web",
      url: safeSourceUrl(source.url) ?? "",
    }))
    .filter((source) => Boolean(source.url))
}

export function sanitizeItems(items: unknown): AssistantItem[] {
  if (!Array.isArray(items)) return []
  return items
    .filter(
      (item): item is AssistantItem =>
        Boolean(
          item &&
            typeof item === "object" &&
            typeof item.date === "string" &&
            typeof item.title === "string" &&
            typeof item.caption === "string"
        )
    )
    .slice(0, 7)
    .map((item) => ({
      date: item.date.slice(0, 10),
      title: item.title,
      caption: item.caption,
    }))
}

function sanitizeRisk(value: unknown): AssistantRisk {
  return typeof value === "string" && VALID_RISKS.has(value as AssistantRisk)
    ? (value as AssistantRisk)
    : "low"
}

export function sanitizeActionProposal(
  raw: unknown
): AssistantActionProposal | undefined {
  if (!raw || typeof raw !== "object") return undefined
  const obj = raw as Record<string, unknown>
  const status =
    typeof obj.status === "string" &&
    VALID_ACTION_STATUSES.has(obj.status as AssistantActionStatus)
      ? (obj.status as AssistantActionStatus)
      : "pending"
  const previews: AssistantActionPreview[] = Array.isArray(obj.previews)
    ? obj.previews
        .filter(
          (entry): entry is Record<string, unknown> =>
            Boolean(entry && typeof entry === "object")
        )
        .slice(0, 10)
        .map((entry) => {
          const items: AssistantActionPreviewItem[] = Array.isArray(entry.items)
            ? entry.items
                .filter(
                  (it): it is Record<string, unknown> =>
                    Boolean(it && typeof it === "object")
                )
                .slice(0, 25)
                .map((it) => ({
                  label: typeof it.label === "string" ? it.label.slice(0, 200) : "",
                  detail:
                    typeof it.detail === "string" ? it.detail.slice(0, 300) : "",
                  ...(typeof it.status === "string"
                    ? { status: it.status.slice(0, 40) }
                    : {}),
                }))
            : []
          const warnings = Array.isArray(entry.warnings)
            ? entry.warnings
                .filter((w): w is string => typeof w === "string")
                .slice(0, 10)
                .map((w) => w.slice(0, 300))
            : []
          return {
            type: typeof entry.type === "string" ? entry.type.slice(0, 60) : "",
            title:
              typeof entry.title === "string"
                ? entry.title.slice(0, 180)
                : "Aksi",
            summary:
              typeof entry.summary === "string"
                ? entry.summary.slice(0, 400)
                : "",
            risk: sanitizeRisk(entry.risk),
            ...(typeof entry.publishMode === "string"
              ? { publishMode: entry.publishMode.slice(0, 30) }
              : {}),
            items,
            warnings,
            ...(typeof entry.blockedReason === "string" && entry.blockedReason
              ? { blockedReason: entry.blockedReason.slice(0, 400) }
              : {}),
          }
        })
    : []
  return {
    actionId: typeof obj.actionId === "string" ? obj.actionId : null,
    status,
    risk: sanitizeRisk(obj.risk),
    summary:
      typeof obj.summary === "string" ? obj.summary.slice(0, 400) : "Tinjau aksi",
    previews,
  }
}

export function sanitizeActionOutcome(
  raw: unknown
): AssistantActionOutcome | undefined {
  if (!raw || typeof raw !== "object") return undefined
  const obj = raw as Record<string, unknown>
  if (typeof obj.actionId !== "string") return undefined
  const status =
    obj.status === "executed" ||
    obj.status === "partial" ||
    obj.status === "failed" ||
    obj.status === "cancelled"
      ? obj.status
      : "executed"
  const results: AssistantActionResultItem[] = Array.isArray(obj.results)
    ? obj.results
        .filter(
          (entry): entry is Record<string, unknown> =>
            Boolean(entry && typeof entry === "object")
        )
        .slice(0, 20)
        .map((entry) => ({
          ok: Boolean(entry.ok),
          type: typeof entry.type === "string" ? entry.type.slice(0, 60) : "",
          message:
            typeof entry.message === "string" ? entry.message.slice(0, 400) : "",
          ...(Array.isArray(entry.details)
            ? {
                details: entry.details
                  .filter((d): d is string => typeof d === "string")
                  .slice(0, 15)
                  .map((d) => d.slice(0, 240)),
              }
            : {}),
          ...(typeof entry.navigateTo === "string"
            ? { navigateTo: entry.navigateTo.slice(0, 40) }
            : {}),
        }))
    : []
  return {
    actionId: obj.actionId,
    status,
    summary:
      typeof obj.summary === "string" ? obj.summary.slice(0, 400) : "",
    results,
    ...(obj.alreadyExecuted ? { alreadyExecuted: true } : {}),
  }
}

export function toHistory(
  messages: AssistantMessage[]
): AssistantHistoryEntry[] {
  return messages
    .filter(
      (message) =>
        (message.role === "user" || message.role === "assistant") &&
        typeof message.content === "string"
    )
    .slice(-MAX_HISTORY)
    .map((message) => ({
      role: message.role,
      content: message.content.replace(/\0/g, "").trim().slice(0, MAX_CONTENT),
    }))
    .filter((message) => Boolean(message.content))
}

const dateFormatter = new Intl.DateTimeFormat("id-ID", {
  weekday: "short",
  day: "numeric",
  month: "short",
  year: "numeric",
  timeZone: "UTC",
})

export function formatItemDate(dateKey: string): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateKey)
  if (!match) return dateKey
  const date = new Date(
    Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]))
  )
  return Number.isNaN(date.getTime()) ? dateKey : dateFormatter.format(date)
}

export function createAssistantSession(): AssistantSession {
  const now = Date.now()
  return {
    id: newId(),
    title: "Sesi baru",
    createdAt: now,
    updatedAt: now,
    messages: [],
    planId: null,
    planConfirmed: false,
    planStale: false,
  }
}

export function sessionTitleFrom(message: string): string {
  const clean = message.replace(/\s+/g, " ").trim()
  return clean.length > 48 ? `${clean.slice(0, 47)}…` : clean || "Sesi baru"
}

function isSession(value: unknown): value is AssistantSession {
  if (!value || typeof value !== "object") return false
  const session = value as Partial<AssistantSession>
  return (
    typeof session.id === "string" &&
    typeof session.title === "string" &&
    typeof session.createdAt === "number" &&
    typeof session.updatedAt === "number" &&
    Array.isArray(session.messages)
  )
}

export function loadSessions(): AssistantSession[] {
  try {
    const raw = localStorage.getItem(STORAGE_KEY)
    if (!raw) return []
    const parsed: unknown = JSON.parse(raw)
    if (!Array.isArray(parsed)) return []
    return parsed.filter(isSession).map((session) => ({
      ...session,
      messages: session.messages
        .filter(
          (message): message is AssistantMessage =>
            Boolean(
              message &&
                (message.role === "user" || message.role === "assistant") &&
                typeof message.content === "string"
            )
        )
        .map((message) => ({
          ...message,
          ...(message.actionProposal
            ? { actionProposal: sanitizeActionProposal(message.actionProposal) }
            : {}),
          ...(message.actionOutcome
            ? { actionOutcome: sanitizeActionOutcome(message.actionOutcome) }
            : {}),
        })),
      planId: typeof session.planId === "string" ? session.planId : null,
      planConfirmed: Boolean(session.planConfirmed),
      planStale: Boolean(session.planStale),
    }))
  } catch {
    return []
  }
}

export function saveSessions(sessions: AssistantSession[]): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(sessions.slice(0, 20)))
  } catch {
    // Penyimpanan tidak tersedia; riwayat tetap berada di memori.
  }
}
