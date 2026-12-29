import { useCallback, useEffect, useMemo, useState } from "react"
import {
  Activity,
  CalendarDays,
  ChevronLeft,
  ChevronRight,
  Image,
  Layers3,
  LogOut,
  Play,
  Radio,
  Plus,
  RefreshCw,
} from "lucide-react"

import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Textarea } from "@/components/ui/textarea"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import {
  Card,
  CardContent,
  CardHeader,
  CardTitle,
} from "@/components/ui/card"

type DateParts = { year: number; month: number; day: number; dateKey: string }
type ScheduledLocal = DateParts & { timeKey: string; isoLocal?: string }

type MediaAsset = {
  id: string
  originalName: string
  mimeType: string
  mediaKind: "image" | "video" | string
  sizeBytes: number
  width?: number | null
  height?: number | null
  durationSec?: number | null
  altText?: string
  usageCount: number
  url: string
}

type Platform = {
  id: string
  label: string
  shortLabel: string
  color: string
}

type Channel = {
  id: string
  name: string
  handle?: string
  brandGroup?: string
  platform: string
  platformLabel?: string
  active: boolean
  effectiveMode: string
  connectionMode?: string
  envTokenKey?: string
  tokenConfigured?: boolean
  effectiveReason?: string
  webhookUrl?: string
  accountExternalId?: string
  dailyCap?: number
  counts?: { draft: number; scheduled: number; published: number; failed: number }
  slots?: Array<{ id: string; dayOfWeek: number; timeHhmm: string; label?: string; enabled: boolean }>
}

type Target = {
  id: string
  channelId?: string
  platform: string
  platformLabel?: string
  shortLabel?: string
  color?: string
  channelName?: string
  status: string
  scheduledLocal?: ScheduledLocal | null
  scheduledAt?: string | null
  publishedAt?: string | null
  effectiveCaption?: string
  lastError?: string | null
  publishMode?: string
  metrics?: { views: number; likes: number; comments: number; saves: number; shares: number; notes?: string }
}

type Post = {
  id: string
  title: string
  globalCaption: string
  media?: MediaAsset[]
  firstComment?: string
  pillar?: string
  targets: Target[]
}

type MetaAccount = { platform: string; id: string; name: string }
type Analytics = {
  byStatus: Record<string, number>
  byPlatform: Array<{ platform: string; label: string; color: string; draft: number; scheduled: number; published: number; failed: number; views: number; engagementRate: number | null }>
  next7Days: Array<{ dateKey: string; label: string; count: number }>
  totalViews: number
  overallEngagementRate: number | null
}
type AuditLog = { id: string; platform: string; mode: string; status: string; payloadHash?: string; message: string; createdAt: string; createdLocal?: ScheduledLocal | null }
type ImportBundle = { episodeName: string; relFolder: string; mediaCount: number; hasCaption: boolean; captionPreview?: string }
type ImportedBundle = { title: string; caption: string; sourceRef: string; skipped: string[]; media: MediaAsset[] }
type ChannelForm = { id: string | null; platform: string; name: string; handle: string; brandGroup: string; connectionMode: string; dailyCap: string; envTokenKey: string; accountExternalId: string; webhookUrl: string; dayOfWeek: string; timeHhmm: string }
type MetricsForm = { targetId: string; title: string; channelName: string; views: string; likes: string; comments: string; saves: string; shares: string }
type Bootstrap = {
  tzLabel: string
  tzOffsetMinutes: number
  livePublishEnabled: boolean
  channels: Channel[]
  platforms: Platform[]
  posts: Post[]
  meta?: Record<string, { ready: boolean; callback: string }>
  runtime?: { metaGraphVersion?: string; publicBaseUrlConfigured?: boolean; webhookSecretConfigured?: boolean }
  nowLocal?: DateParts
}

type ComposerAction = "draft" | "next_slot" | "schedule"
type ComposerForm = {
  editingPostId: string | null
  targetIds: Record<string, string>
  title: string
  pillar: string
  caption: string
  firstComment: string
  scheduledLocal: string
  channelIds: string[]
  mediaIds: string[]
}
type QueueStatus = "draft" | "scheduled" | "failed" | "published"
type CalendarMode = "month" | "week"
type CalendarCell = DateParts & { inMonth: boolean }

const MONTHS = [
  "Januari", "Februari", "Maret", "April", "Mei", "Juni",
  "Juli", "Agustus", "September", "Oktober", "November", "Desember",
]
const DAYS = ["Sen", "Sel", "Rab", "Kam", "Jum", "Sab", "Min"]

const navItems = [
  { label: "Kalender", icon: CalendarDays },
  { label: "Antrean & Draft", icon: Layers3 },
  { label: "Pustaka Media", icon: Image },
  { label: "Akun & Integrasi", icon: Radio },
  { label: "Aktivitas & Metrik", icon: Activity },
]

function pad(value: number) {
  return String(value).padStart(2, "0")
}

function makeDateParts(year: number, month: number, day: number): DateParts {
  const date = new Date(Date.UTC(year, month - 1, day))
  const actualYear = date.getUTCFullYear()
  const actualMonth = date.getUTCMonth() + 1
  const actualDay = date.getUTCDate()
  return {
    year: actualYear,
    month: actualMonth,
    day: actualDay,
    dateKey: `${actualYear}-${pad(actualMonth)}-${pad(actualDay)}`,
  }
}


function shiftDate(date: DateParts, days: number) {
  return makeDateParts(date.year, date.month, date.day + days)
}

function defaultSchedule(now?: DateParts) {
  const base = now ?? makeDateParts(new Date().getFullYear(), new Date().getMonth() + 1, new Date().getDate())
  const next = shiftDate(base, 1)
  return `${next.dateKey}T19:00`
}

function getCalendarCells(anchor: DateParts, mode: CalendarMode): { label: string; cells: CalendarCell[] } {
  if (mode === "week") {
    const weekday = new Date(Date.UTC(anchor.year, anchor.month - 1, anchor.day)).getUTCDay()
    const mondayOffset = (weekday + 6) % 7
    const first = shiftDate(anchor, -mondayOffset)
    const cells = Array.from({ length: 7 }, (_, index) => ({ ...shiftDate(first, index), inMonth: true }))
    const last = cells[cells.length - 1]
    return {
      label: `${cells[0].day} ${MONTHS[cells[0].month - 1].slice(0, 3)} – ${last.day} ${MONTHS[last.month - 1].slice(0, 3)} ${last.year}`,
      cells,
    }
  }

  const firstOfMonth = makeDateParts(anchor.year, anchor.month, 1)
  const weekday = new Date(Date.UTC(firstOfMonth.year, firstOfMonth.month - 1, 1)).getUTCDay()
  const startOffset = (weekday + 6) % 7
  const daysInMonth = new Date(Date.UTC(anchor.year, anchor.month, 0)).getUTCDate()
  const totalCells = Math.ceil((startOffset + daysInMonth) / 7) * 7
  const start = shiftDate(firstOfMonth, -startOffset)
  const cells = Array.from({ length: totalCells }, (_, index) => {
    const date = shiftDate(start, index)
    return { ...date, inMonth: date.month === anchor.month }
  })
  return { label: `${MONTHS[anchor.month - 1]} ${anchor.year}`, cells }
}

async function getJson<T>(path: string): Promise<T> {
  const response = await fetch(path)
  if (response.status === 401) window.location.replace("/login")
  if (!response.ok) throw new Error(`Gagal memuat data (${response.status})`)
  return response.json()
}

async function loadMediaData(): Promise<MediaAsset[]> {
  const response = await getJson<{ media: MediaAsset[] }>("/api/media")
  return response.media
}

async function loadAnalyticsData(): Promise<{ analytics: Analytics; logs: AuditLog[] }> {
  const [analytics, logsResponse] = await Promise.all([
    getJson<Analytics>("/api/analytics"),
    getJson<{ logs: AuditLog[] }>("/api/logs?limit=80"),
  ])
  return { analytics, logs: logsResponse.logs }
}

async function loadCalendarData(): Promise<Bootstrap> {
  const [bootstrap, postsResponse] = await Promise.all([
    getJson<Omit<Bootstrap, "posts">>("/api/bootstrap"),
    getJson<{ posts: Post[] }>("/api/posts"),
  ])
  return { ...bootstrap, posts: postsResponse.posts }
}

export function App() {
  const [data, setData] = useState<Bootstrap | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)
  const [mode, setMode] = useState<CalendarMode>("month")
  const [view, setView] = useState<"calendar" | "queue" | "media" | "accounts" | "analytics" | "importer">("calendar")
  const [importBundles, setImportBundles] = useState<ImportBundle[]>([])
  const [importBaseDir, setImportBaseDir] = useState("")
  const [importBusy, setImportBusy] = useState(false)
  const [importError, setImportError] = useState<string | null>(null)
  const [accountBusy, setAccountBusy] = useState(false)
  const [channelDialogOpen, setChannelDialogOpen] = useState(false)
  const [channelForm, setChannelForm] = useState<ChannelForm | null>(null)
  const [metricsDialogOpen, setMetricsDialogOpen] = useState(false)
  const [metricsForm, setMetricsForm] = useState<MetricsForm | null>(null)
  const [accountError, setAccountError] = useState<string | null>(null)
  const [metaAccounts, setMetaAccounts] = useState<MetaAccount[]>([])
  const [analytics, setAnalytics] = useState<Analytics | null>(null)
  const [logs, setLogs] = useState<AuditLog[]>([])
  const [media, setMedia] = useState<MediaAsset[]>([])
  const [mediaSearch, setMediaSearch] = useState("")
  const [mediaKindFilter, setMediaKindFilter] = useState<"all" | "image" | "video">("all")
  const [mediaBusy, setMediaBusy] = useState(false)
  const [mediaError, setMediaError] = useState<string | null>(null)
  const [platformFilter, setPlatformFilter] = useState("all")
  const [queueSearch, setQueueSearch] = useState("")
  const [queueChannelFilter, setQueueChannelFilter] = useState("all")
  const [queueStatusFilter, setQueueStatusFilter] = useState<QueueStatus | "all">("all")
  const [queueBusyTargetId, setQueueBusyTargetId] = useState<string | null>(null)
  const [queueError, setQueueError] = useState<string | null>(null)
  const [anchor, setAnchor] = useState<DateParts | null>(null)
  const [composerOpen, setComposerOpen] = useState(false)
  const [composerBusy, setComposerBusy] = useState(false)
  const [composerError, setComposerError] = useState<string | null>(null)
  const [reschedulingTargetId, setReschedulingTargetId] = useState<string | null>(null)
  const [rescheduleError, setRescheduleError] = useState<string | null>(null)
  const [composer, setComposer] = useState<ComposerForm>({
    editingPostId: null,
    targetIds: {},
    title: "",
    pillar: "Edukasi Teknologi",
    caption: "",
    firstComment: "",
    scheduledLocal: "",
    channelIds: [],
    mediaIds: [],
  })

  const refresh = useCallback(async () => {
    setLoading(true)
    try {
      const [next, nextMedia, analyticsData] = await Promise.all([loadCalendarData(), loadMediaData(), loadAnalyticsData()])
      setData(next)
      setAnalytics(analyticsData.analytics)
      setLogs(analyticsData.logs)
      setMedia(nextMedia)
      setAnchor((current) => current ?? next.nowLocal ?? makeDateParts(new Date().getFullYear(), new Date().getMonth() + 1, new Date().getDate()))
      setError(null)
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Gagal memuat kalender")
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    let cancelled = false
    Promise.all([loadCalendarData(), loadMediaData(), loadAnalyticsData()])
      .then(([next, nextMedia, analyticsData]) => {
        if (cancelled) return
        setAnalytics(analyticsData.analytics)
        setLogs(analyticsData.logs)
        if (cancelled) return
        setData(next)
        setMedia(nextMedia)
        setAnchor(next.nowLocal ?? makeDateParts(new Date().getFullYear(), new Date().getMonth() + 1, new Date().getDate()))
        setError(null)
      })
      .catch((reason) => {
        if (!cancelled) setError(reason instanceof Error ? reason.message : "Gagal memuat data")
      })
      .finally(() => {
        if (!cancelled) setLoading(false)
      })
    return () => { cancelled = true }
  }, [])

  const activeChannels = useMemo(() => data?.channels.filter((channel) => channel.active) ?? [], [data?.channels])
  const posts = useMemo(() => data?.posts ?? [], [data?.posts])
  const platformMap = useMemo(() => new Map((data?.platforms ?? []).map((platform) => [platform.id, platform])), [data?.platforms])
  const events = useMemo(() => posts.flatMap((post) => post.targets
    .filter((target) => target.scheduledLocal && (platformFilter === "all" || target.platform === platformFilter))
    .map((target) => ({ post, target, scheduled: target.scheduledLocal as ScheduledLocal }))
  ), [posts, platformFilter])
  const eventsByDate = useMemo(() => {
    const grouped = new Map<string, typeof events>()
    for (const event of events) grouped.set(event.scheduled.dateKey, [...(grouped.get(event.scheduled.dateKey) ?? []), event])
    for (const group of grouped.values()) group.sort((a, b) => a.scheduled.timeKey.localeCompare(b.scheduled.timeKey))
    return grouped
  }, [events])
  const calendar = getCalendarCells(anchor ?? makeDateParts(new Date().getFullYear(), new Date().getMonth() + 1, new Date().getDate()), mode)
  const todayKey = data?.nowLocal?.dateKey
  const scheduledCount = posts.reduce((count, post) => count + post.targets.filter((target) => target.status === "scheduled").length, 0)
  const usedPlatforms = [...new Set(activeChannels.map((channel) => channel.platform))]
  const filteredMedia = useMemo(() => media.filter((asset) => {
    const query = mediaSearch.trim().toLowerCase()
    return (mediaKindFilter === "all" || asset.mediaKind === mediaKindFilter) && (!query || `${asset.originalName} ${asset.altText ?? ""}`.toLowerCase().includes(query))
  }), [media, mediaKindFilter, mediaSearch])
  const queueEntries = useMemo(() => posts.flatMap((post) => post.targets
    .filter((target) => queueChannelFilter === "all" || target.channelId === queueChannelFilter)
    .map((target) => ({ post, target, status: target.status === "publishing" ? "scheduled" as QueueStatus : target.status as QueueStatus }))
    .filter(({ post, target, status }) => {
      if (queueStatusFilter !== "all" && status !== queueStatusFilter) return false
      const query = queueSearch.trim().toLowerCase()
      return !query || `${post.title} ${post.globalCaption} ${post.pillar ?? ""} ${target.channelName ?? ""}`.toLowerCase().includes(query)
    })
  ), [posts, queueChannelFilter, queueStatusFilter, queueSearch])

  function moveCalendar(direction: number) {
    const current = anchor ?? makeDateParts(new Date().getFullYear(), new Date().getMonth() + 1, new Date().getDate())
    setAnchor(shiftDate(current, mode === "month" ? direction * 28 : direction * 7))
  }

  function goToday() {
    if (data?.nowLocal) setAnchor(data.nowLocal)
  }

  function openComposer() {
    const firstChannel = activeChannels.find((channel) => channel.effectiveMode === "live") ?? activeChannels[0]
    setComposer({
      editingPostId: null,
      targetIds: {},
      title: "",
      pillar: "Edukasi Teknologi",
      caption: "",
      firstComment: "",
      scheduledLocal: defaultSchedule(data?.nowLocal),
      channelIds: firstChannel ? [firstChannel.id] : [],
      mediaIds: [],
    })
    setComposerError(null)
    setComposerOpen(true)
  }

  function openComposerForPost(post: Post, target: Target) {
    const targets = post.targets.filter((item) => item.channelId)
    const firstSchedule = target.scheduledLocal
    setComposer({
      editingPostId: post.id,
      targetIds: Object.fromEntries(targets.map((item) => [item.channelId as string, item.id])),
      title: post.title,
      pillar: post.pillar ?? "Umum",
      caption: post.globalCaption,
      firstComment: post.firstComment ?? "",
      scheduledLocal: firstSchedule?.isoLocal ?? `${firstSchedule?.dateKey ?? ""}T${firstSchedule?.timeKey ?? "19:00"}`,
      channelIds: targets.map((item) => item.channelId as string),
      mediaIds: (post.media ?? []).map((item) => item.id),
    })
    setComposerError(null)
    setComposerOpen(true)
  }

  function updateComposer<K extends keyof ComposerForm>(field: K, value: ComposerForm[K]) {
    setComposer((current) => ({ ...current, [field]: value }))
  }

  async function rescheduleTarget(targetId: string, dateKey: string) {
    setReschedulingTargetId(targetId)
    setRescheduleError(null)
    try {
      const response = await fetch(`/api/targets/${encodeURIComponent(targetId)}/reschedule`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ dateKey }),
      })
      const result = await response.json().catch(() => ({}))
      if (!response.ok) throw new Error(result.error || `Gagal memindahkan jadwal (${response.status})`)
      await refresh()
    } catch (reason) {
      setRescheduleError(reason instanceof Error ? reason.message : "Gagal memindahkan jadwal")
    } finally {
      setReschedulingTargetId(null)
    }
  }

  async function saveComposer(action: ComposerAction) {
    if (!composer.channelIds.length) return setComposerError("Pilih minimal satu channel.")
    if (action === "schedule" && !composer.scheduledLocal) return setComposerError("Isi waktu jadwal terlebih dahulu.")
    setComposerBusy(true)
    setComposerError(null)
    try {
      const endpoint = composer.editingPostId ? `/api/posts/${encodeURIComponent(composer.editingPostId)}` : "/api/posts"
      const targets = composer.channelIds.map((channelId) => ({
        id: composer.targetIds[channelId],
        channelId,
        status: action === "schedule" ? "scheduled" : action === "draft" ? "draft" : undefined,
        clearSchedule: action === "draft",
        scheduledLocal: action === "schedule" ? composer.scheduledLocal : undefined,
      }))
      const response = await fetch(endpoint, {
        method: composer.editingPostId ? "PUT" : "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          title: composer.title,
          globalCaption: composer.caption,
          firstComment: composer.firstComment,
          pillar: composer.pillar,
          action,
          scheduledLocal: action === "schedule" ? composer.scheduledLocal : undefined,
          mediaIds: composer.mediaIds,
          targets,
        }),
      })
      const result = await response.json().catch(() => ({}))
      if (!response.ok) throw new Error(result.error || `Gagal menyimpan (${response.status})`)
      setComposerOpen(false)
      await refresh()
    } catch (reason) {
      setComposerError(reason instanceof Error ? reason.message : "Gagal menyimpan postingan")
    } finally {
      setComposerBusy(false)
    }
  }

  async function uploadMediaFiles(files: FileList | File[]) {
    const selected = Array.from(files)
    if (!selected.length) return
    setMediaBusy(true)
    setMediaError(null)
    try {
      for (const file of selected) {
        const response = await fetch("/api/media/upload", {
          method: "POST",
          headers: { "Content-Type": file.type || "application/octet-stream", "X-Filename": encodeURIComponent(file.name) },
          body: file,
        })
        const result = await response.json().catch(() => ({}))
        if (!response.ok) throw new Error(result.error || `Gagal unggah ${file.name}`)
      }
      setMedia(await loadMediaData())
    } catch (reason) {
      setMediaError(reason instanceof Error ? reason.message : "Gagal mengunggah media")
    } finally {
      setMediaBusy(false)
    }
  }

  async function deleteMedia(asset: MediaAsset) {
    if (!window.confirm(`Hapus ${asset.originalName} dari pustaka?`)) return
    setMediaBusy(true)
    setMediaError(null)
    try {
      const response = await fetch(`/api/media/${encodeURIComponent(asset.id)}`, { method: "DELETE" })
      const result = await response.json().catch(() => ({}))
      if (!response.ok) throw new Error(result.error || `Gagal menghapus (${response.status})`)
      setMedia((current) => current.filter((item) => item.id !== asset.id))
    } catch (reason) {
      setMediaError(reason instanceof Error ? reason.message : "Gagal menghapus media")
    } finally {
      setMediaBusy(false)
    }
  }

  function useMediaInComposer(asset: MediaAsset) {
    openComposer()
    setComposer((current) => ({ ...current, mediaIds: [asset.id] }))
  }

  async function scanImporter() {
    setImportBusy(true)
    setImportError(null)
    try {
      const result = await getJson<{ exists: boolean; baseDir: string; bundles: ImportBundle[] }>("/api/importer/scan")
      setImportBaseDir(result.baseDir)
      setImportBundles(result.bundles)
    } catch (reason) {
      setImportError(reason instanceof Error ? reason.message : "Gagal memindai folder Importer")
    } finally {
      setImportBusy(false)
    }
  }

  async function loadImporterBundle(bundle: ImportBundle) {
    setImportBusy(true)
    setImportError(null)
    try {
      const response = await fetch("/api/importer/load", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ relFolder: bundle.relFolder }),
      })
      const result = await response.json().catch(() => ({})) as ImportedBundle
      if (!response.ok) throw new Error((result as ImportedBundle & { error?: string }).error || `Gagal memuat bundle (${response.status})`)
      setComposer({
        editingPostId: null,
        targetIds: {},
        title: result.title || "",
        pillar: "Edukasi Teknologi",
        caption: result.caption || "",
        firstComment: "",
        scheduledLocal: defaultSchedule(data?.nowLocal),
        channelIds: activeChannels[0] ? [activeChannels[0].id] : [],
        mediaIds: result.media.map((asset) => asset.id),
      })
      setComposerError(result.skipped?.length ? `Sebagian media dilewati: ${result.skipped.join(", ")}` : null)
      setComposerOpen(true)
    } catch (reason) {
      setImportError(reason instanceof Error ? reason.message : "Gagal memuat bundle")
    } finally {
      setImportBusy(false)
    }
  }

  async function loadMetaAccounts() {
    try {
      const result = await getJson<{ accounts: MetaAccount[] }>("/api/meta/accounts")
      setMetaAccounts(result.accounts)
    } catch (reason) {
      setAccountError(reason instanceof Error ? reason.message : "Gagal memuat akun Meta")
    }
  }

  function openChannelEditor(channel?: Channel) {
    setChannelForm({
      id: channel?.id ?? null,
      platform: channel?.platform ?? data?.platforms[0]?.id ?? "instagram",
      name: channel?.name ?? "",
      handle: channel?.handle ?? "",
      brandGroup: channel?.brandGroup ?? "Utama",
      connectionMode: channel?.connectionMode ?? "dry_run",
      dailyCap: String(channel?.dailyCap ?? 3),
      envTokenKey: channel?.envTokenKey ?? "",
      accountExternalId: channel?.accountExternalId ?? "",
      webhookUrl: channel?.webhookUrl ?? "",
      dayOfWeek: "1",
      timeHhmm: "19:00",
    })
    setChannelDialogOpen(true)
  }

  async function saveChannelForm() {
    if (!channelForm?.name.trim()) return setAccountError("Nama channel wajib diisi.")
    setAccountBusy(true)
    setAccountError(null)
    try {
      const response = await fetch(channelForm.id ? `/api/channels/${encodeURIComponent(channelForm.id)}` : "/api/channels", {
        method: channelForm.id ? "PUT" : "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...channelForm, dailyCap: Number(channelForm.dailyCap) || 3 }),
      })
      const result = await response.json().catch(() => ({}))
      if (!response.ok) throw new Error(result.error || `Gagal menyimpan channel (${response.status})`)
      setChannelDialogOpen(false)
      await refresh()
    } catch (reason) {
      setAccountError(reason instanceof Error ? reason.message : "Gagal menyimpan channel")
    } finally {
      setAccountBusy(false)
    }
  }

  async function deleteChannel(channel: Channel) {
    if (!window.confirm(`Hapus channel "${channel.name}" beserta jadwalnya?`)) return
    setAccountBusy(true)
    setAccountError(null)
    try {
      const response = await fetch(`/api/channels/${encodeURIComponent(channel.id)}`, { method: "DELETE" })
      const result = await response.json().catch(() => ({}))
      if (!response.ok) throw new Error(result.error || `Gagal menghapus channel (${response.status})`)
      await refresh()
    } catch (reason) {
      setAccountError(reason instanceof Error ? reason.message : "Gagal menghapus channel")
    } finally {
      setAccountBusy(false)
    }
  }

  async function addChannelSlot(channelId: string, dayOfWeek: number, timeHhmm: string) {
    setAccountBusy(true)
    setAccountError(null)
    try {
      const response = await fetch(`/api/channels/${encodeURIComponent(channelId)}/slots`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ dayOfWeek, timeHhmm }) })
      const result = await response.json().catch(() => ({}))
      if (!response.ok) throw new Error(result.error || `Gagal menambah slot (${response.status})`)
      await refresh()
    } catch (reason) {
      setAccountError(reason instanceof Error ? reason.message : "Gagal menambah slot")
    } finally {
      setAccountBusy(false)
    }
  }

  async function deleteChannelSlot(slotId: string) {
    setAccountBusy(true)
    setAccountError(null)
    try {
      const response = await fetch(`/api/slots/${encodeURIComponent(slotId)}`, { method: "DELETE" })
      const result = await response.json().catch(() => ({}))
      if (!response.ok) throw new Error(result.error || `Gagal menghapus slot (${response.status})`)
      await refresh()
    } catch (reason) {
      setAccountError(reason instanceof Error ? reason.message : "Gagal menghapus slot")
    } finally {
      setAccountBusy(false)
    }
  }

  function openMetricsEditor(post: Post, target: Target) {
    const metrics = target.metrics ?? { views: 0, likes: 0, comments: 0, saves: 0, shares: 0 }
    setMetricsForm({ targetId: target.id, title: post.title || "Postingan", channelName: target.channelName ?? target.platformLabel ?? target.platform, views: String(metrics.views), likes: String(metrics.likes), comments: String(metrics.comments), saves: String(metrics.saves), shares: String(metrics.shares) })
    setMetricsDialogOpen(true)
  }

  async function saveMetrics() {
    if (!metricsForm) return
    setQueueBusyTargetId(metricsForm.targetId)
    setQueueError(null)
    try {
      const response = await fetch(`/api/targets/${encodeURIComponent(metricsForm.targetId)}/metrics`, { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ views: Number(metricsForm.views) || 0, likes: Number(metricsForm.likes) || 0, comments: Number(metricsForm.comments) || 0, saves: Number(metricsForm.saves) || 0, shares: Number(metricsForm.shares) || 0 }) })
      const result = await response.json().catch(() => ({}))
      if (!response.ok) throw new Error(result.error || `Gagal menyimpan metrik (${response.status})`)
      setMetricsDialogOpen(false)
      await refresh()
    } catch (reason) {
      setQueueError(reason instanceof Error ? reason.message : "Gagal menyimpan metrik")
    } finally {
      setQueueBusyTargetId(null)
    }
  }

  async function updateChannel(channelId: string, payload: Record<string, unknown>) {
    setAccountBusy(true)
    setAccountError(null)
    try {
      const response = await fetch(`/api/channels/${encodeURIComponent(channelId)}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      })
      const result = await response.json().catch(() => ({}))
      if (!response.ok) throw new Error(result.error || `Gagal memperbarui channel (${response.status})`)
      await refresh()
    } catch (reason) {
      setAccountError(reason instanceof Error ? reason.message : "Gagal memperbarui channel")
    } finally {
      setAccountBusy(false)
    }
  }

  async function connectMetaAccount(account: MetaAccount) {
    setAccountBusy(true)
    setAccountError(null)
    try {
      const response = await fetch("/api/meta/connect", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(account),
      })
      const result = await response.json().catch(() => ({}))
      if (!response.ok) throw new Error(result.error || `Gagal menghubungkan akun (${response.status})`)
      setMetaAccounts((current) => current.filter((item) => item !== account))
      await refresh()
    } catch (reason) {
      setAccountError(reason instanceof Error ? reason.message : "Gagal menghubungkan akun")
    } finally {
      setAccountBusy(false)
    }
  }

  async function disconnectMetaAccount(channelId: string) {
    if (!window.confirm("Putuskan koneksi Meta dan nonaktifkan channel ini?")) return
    setAccountBusy(true)
    setAccountError(null)
    try {
      const response = await fetch("/api/meta/disconnect", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ channelId }),
      })
      const result = await response.json().catch(() => ({}))
      if (!response.ok) throw new Error(result.error || `Gagal memutuskan koneksi (${response.status})`)
      await refresh()
    } catch (reason) {
      setAccountError(reason instanceof Error ? reason.message : "Gagal memutuskan koneksi")
    } finally {
      setAccountBusy(false)
    }
  }

  async function runSchedulerTick() {
    setQueueBusyTargetId("scheduler")
    setQueueError(null)
    try {
      const response = await fetch("/api/scheduler/tick", { method: "POST" })
      const result = await response.json().catch(() => ({}))
      if (!response.ok) throw new Error(result.error || `Gagal menjalankan antrean (${response.status})`)
      await refresh()
    } catch (reason) {
      setQueueError(reason instanceof Error ? reason.message : "Gagal menjalankan antrean")
    } finally {
      setQueueBusyTargetId(null)
    }
  }

  async function runQueueAction(targetId: string, path: string, method: "POST" | "DELETE") {
    setQueueBusyTargetId(targetId)
    setQueueError(null)
    try {
      const response = await fetch(`/api/targets/${encodeURIComponent(targetId)}${path}`, { method })
      const result = await response.json().catch(() => ({}))
      if (!response.ok) throw new Error(result.error || `Aksi antrean gagal (${response.status})`)
      await refresh()
    } catch (reason) {
      setQueueError(reason instanceof Error ? reason.message : "Aksi antrean gagal")
    } finally {
      setQueueBusyTargetId(null)
    }
  }

  async function deleteQueueTarget(targetId: string) {
    if (!window.confirm("Hapus target postingan ini?")) return
    await runQueueAction(targetId, "", "DELETE")
  }

  async function publishQueueTarget(targetId: string) {
    if (!window.confirm("Proses target sekarang sesuai mode channel?")) return
    await runQueueAction(targetId, "/publish-now", "POST")
  }

  return (
    <div className="min-h-svh bg-background text-foreground">
      <aside className="fixed inset-y-0 left-0 hidden w-64 border-r bg-sidebar p-5 lg:flex lg:flex-col">
        <div className="flex items-center gap-3">
          <div className="grid size-9 place-items-center rounded-lg bg-primary text-primary-foreground"><CalendarDays className="size-5" /></div>
          <div><p className="font-semibold tracking-tight">SosmedHub</p><p className="text-xs text-muted-foreground">{data?.tzLabel ?? "WIB"}</p></div>
        </div>
        <Button className="mt-7 w-full justify-start gap-2" onClick={openComposer}><Plus className="size-4" />Buat Postingan</Button>
        <nav className="mt-6 grid gap-1" aria-label="Navigasi utama">
          {navItems.map(({ label, icon: Icon }, index) => <Button key={label} variant={(index === 0 && view === "calendar") || (index === 1 && view === "queue") || (index === 2 && view === "media") || (index === 3 && view === "accounts") || (index === 4 && view === "analytics") ? "secondary" : "ghost"} className="justify-start gap-3" disabled={index > 4} onClick={() => { if (index === 0) setView("calendar"); if (index === 1) setView("queue"); if (index === 2) setView("media"); if (index === 3) { setView("accounts"); void loadMetaAccounts() } if (index === 4) setView("analytics") }}><Icon className="size-4" />{label}{index === 1 && <span className="ml-auto text-xs">{scheduledCount}</span>}</Button>)}
        </nav>
        <div className="mt-auto space-y-3 border-t pt-4">
          <Badge variant={data?.livePublishEnabled ? "destructive" : "secondary"}>{data?.livePublishEnabled ? "Live aktif" : "Simulasi Aman"}</Badge>
          <div className="flex gap-2"><Button variant="outline" size="sm" className="flex-1" onClick={() => { window.location.href = "/api/export?format=csv" }}>CSV</Button><Button variant="outline" size="sm" className="flex-1" onClick={() => { window.location.href = "/api/export?format=json" }}>JSON</Button><Button variant="ghost" size="icon" aria-label="Keluar" disabled><LogOut className="size-4" /></Button></div>
        </div>
      </aside>

      <main className="lg:pl-64">
        <header className="flex flex-wrap items-center justify-between gap-4 border-b px-5 py-5 lg:px-8">
          <div><h1 className="text-xl font-semibold tracking-tight">{view === "calendar" ? "Kalender Konten" : view === "queue" ? "Antrean & Draft" : view === "media" ? "Pustaka Media" : view === "accounts" ? "Akun & Integrasi" : view === "analytics" ? "Aktivitas & Metrik" : "Importer"}</h1><p className="text-sm text-muted-foreground">{view === "calendar" ? `Jadwal lintas platform dalam zona waktu ${data?.tzLabel ?? "WIB"}` : view === "queue" ? "Kelola draft, jadwal, kegagalan, dan postingan selesai." : view === "media" ? "Simpan, pratinjau, dan kelola aset konten." : view === "accounts" ? "Atur channel, status koneksi, dan integrasi Meta." : view === "analytics" ? "Ringkasan aktual dari database lokal dan log audit publikasi." : "Muat paket Siap Upload ke Composer."}</p></div>
          <div className="flex gap-2"><Button variant="outline" onClick={refresh} disabled={loading}><RefreshCw className={loading ? "size-4 animate-spin" : "size-4"} />Refresh</Button><Button variant="outline" onClick={() => { setView("importer"); void scanImporter() }} disabled={importBusy}><Image className="size-4" />Impor Siap Upload</Button><Button variant="outline" onClick={runSchedulerTick} disabled={queueBusyTargetId === "scheduler"}><Play className="size-4" />{queueBusyTargetId === "scheduler" ? "Menjalankan…" : "Jalankan Antrean"}</Button><Button variant="outline" onClick={() => { window.location.href = "/api/export?format=csv" }}>Export CSV</Button><Button variant="outline" onClick={() => { window.location.href = "/api/export?format=json" }}>Export JSON</Button><Button onClick={openComposer}><Plus className="size-4" />Buat Postingan</Button></div>
        </header>

        <div className="space-y-6 p-5 lg:p-8">
          {error && <Card className="border-destructive"><CardContent className="pt-6 text-destructive">{error}</CardContent></Card>}
          {queueError && view === "queue" && <Card className="border-destructive"><CardContent className="pt-6 text-destructive">{queueError}</CardContent></Card>}
          {mediaError && view === "media" && <Card className="border-destructive"><CardContent className="pt-6 text-destructive">{mediaError}</CardContent></Card>}
          {accountError && view === "accounts" && <Card className="border-destructive"><CardContent className="pt-6 text-destructive">{accountError}</CardContent></Card>}
          {importError && view === "importer" && <Card className="border-destructive"><CardContent className="pt-6 text-destructive">{importError}</CardContent></Card>}
          {view === "importer" ? <ImporterBoard baseDir={importBaseDir} bundles={importBundles} busy={importBusy} onScan={scanImporter} onLoad={loadImporterBundle} /> : view === "analytics" ? <AnalyticsBoard analytics={analytics} logs={logs} tzLabel={data?.tzLabel ?? "WIB"} onRefresh={refresh} /> : view === "accounts" ? <AccountsBoard channels={data?.channels ?? []} meta={data?.meta ?? {}} runtime={data?.runtime} metaAccounts={metaAccounts} busy={accountBusy} onRefreshMeta={loadMetaAccounts} onToggle={(channel) => updateChannel(channel.id, { active: !channel.active })} onDisconnect={disconnectMetaAccount} onConnect={connectMetaAccount} onAdd={openChannelEditor} onEdit={openChannelEditor} onDelete={deleteChannel} onDeleteSlot={deleteChannelSlot} /> : view === "media" ? <MediaBoard media={filteredMedia} search={mediaSearch} kindFilter={mediaKindFilter} busy={mediaBusy} onSearch={setMediaSearch} onKindFilter={setMediaKindFilter} onUpload={uploadMediaFiles} onUse={useMediaInComposer} onDelete={deleteMedia} /> : view === "queue" ? <QueueBoard entries={queueEntries} channels={activeChannels} search={queueSearch} channelFilter={queueChannelFilter} statusFilter={queueStatusFilter} busyTargetId={queueBusyTargetId} onSearch={setQueueSearch} onChannelFilter={setQueueChannelFilter} onStatusFilter={setQueueStatusFilter} onNew={openComposer} onEdit={openComposerForPost} onNextSlot={(targetId) => runQueueAction(targetId, "/next-slot", "POST")} onRetry={(targetId) => runQueueAction(targetId, "/retry", "POST")} onPublish={publishQueueTarget} onDelete={deleteQueueTarget} onMetrics={openMetricsEditor} /> : <Card>
            <CardHeader className="flex flex-wrap items-center justify-between gap-4 space-y-0">
              <div className="flex items-center gap-2"><Button variant="outline" size="icon" aria-label="Periode sebelumnya" onClick={() => moveCalendar(-1)}><ChevronLeft /></Button><Button variant="outline" size="icon" aria-label="Periode berikutnya" onClick={() => moveCalendar(1)}><ChevronRight /></Button><Button variant="outline" onClick={goToday}>Hari Ini</Button><CardTitle className="ml-2">{calendar.label}</CardTitle></div>
              <div className="flex rounded-md border p-1" role="group" aria-label="Mode tampilan kalender"><Button size="sm" variant={mode === "month" ? "secondary" : "ghost"} onClick={() => setMode("month")}>Bulan</Button><Button size="sm" variant={mode === "week" ? "secondary" : "ghost"} onClick={() => setMode("week")}>Minggu</Button></div>
            </CardHeader>
            <CardContent className="space-y-4">
              <div className="flex flex-wrap gap-2" aria-label="Filter platform"><Button size="sm" variant={platformFilter === "all" ? "default" : "outline"} onClick={() => setPlatformFilter("all")}>Semua</Button>{usedPlatforms.map((platformId) => { const platform = platformMap.get(platformId); return <Button key={platformId} size="sm" variant={platformFilter === platformId ? "default" : "outline"} onClick={() => setPlatformFilter(platformId)}>{platform?.shortLabel ?? platformId.toUpperCase()} {platform?.label ?? platformId}</Button> })}</div>
              <p className="text-xs text-muted-foreground">Tarik jadwal ke tanggal lain untuk reschedule; klik event untuk edit detail.</p>
              {rescheduleError && <p className="rounded-md border border-destructive/30 bg-destructive/10 px-3 py-2 text-sm text-destructive" role="alert">{rescheduleError}</p>}
              {loading && <div className="rounded-lg border border-dashed p-10 text-center text-sm text-muted-foreground">Memuat kalender…</div>}
              {!loading && !error && posts.length === 0 && <div className="rounded-lg border border-dashed p-10 text-center text-sm text-muted-foreground"><p className="font-medium text-foreground">Kalender masih kosong — belum ada jadwal tersimpan.</p><p className="mt-1">Buat postingan pertama atau impor folder Siap Upload untuk mulai menjadwalkan konten.</p></div>}
              {!loading && !error && <CalendarGrid cells={calendar.cells} todayKey={todayKey} eventsByDate={eventsByDate} platformMap={platformMap} mode={mode} onEventClick={openComposerForPost} onReschedule={rescheduleTarget} reschedulingTargetId={reschedulingTargetId} />}
            </CardContent>
          </Card>}
        </div>
      </main>

      <Dialog open={composerOpen} onOpenChange={setComposerOpen}>
        <DialogContent className="sm:max-w-2xl">
          <DialogHeader>
            <DialogTitle>{composer.editingPostId ? "Edit Postingan" : "Buat Postingan Baru"}</DialogTitle>
            <DialogDescription>{composer.editingPostId ? "Ubah isi atau waktu jadwal postingan ini." : "Tulis sekali, pilih channel, lalu simpan sebagai draft atau jadwalkan."}</DialogDescription>
          </DialogHeader>
          <div className="grid gap-4 py-2">
            <div className="grid gap-2">
              <Label htmlFor="react-composer-channels">Target akun</Label>
              <div id="react-composer-channels" className="grid gap-2 sm:grid-cols-2">
                {activeChannels.map((channel) => (
                  <label key={channel.id} className="flex cursor-pointer items-center gap-2 rounded-md border px-3 py-2 text-sm">
                    <input type="checkbox" checked={composer.channelIds.includes(channel.id)} onChange={(event) => updateComposer("channelIds", event.target.checked ? [...composer.channelIds, channel.id] : composer.channelIds.filter((id) => id !== channel.id))} />
                    <span>{channel.name}</span>
                    <span className="ml-auto text-xs text-muted-foreground">{channel.platformLabel ?? channel.platform}</span>
                  </label>
                ))}
              </div>
            </div>
            <div className="grid gap-4 sm:grid-cols-[1fr_220px]">
              <div className="grid gap-2"><Label htmlFor="react-composer-title">Judul internal / YouTube</Label><Input id="react-composer-title" value={composer.title} onChange={(event) => updateComposer("title", event.target.value)} placeholder="Misal: Cara Kerja Kartu RFID" maxLength={180} /></div>
              <div className="grid gap-2"><Label htmlFor="react-composer-pillar">Pilar konten</Label><Select value={composer.pillar} onValueChange={(value) => { if (value) updateComposer("pillar", value) }}><SelectTrigger id="react-composer-pillar" className="w-full"><SelectValue placeholder="Pilih pilar" /></SelectTrigger><SelectContent><SelectItem value="Edukasi Teknologi">Edukasi Teknologi</SelectItem><SelectItem value="Tips Praktis">Tips Praktis</SelectItem><SelectItem value="Promosi Unit">Promosi Unit</SelectItem><SelectItem value="Behind the Scenes">Behind the Scenes</SelectItem><SelectItem value="Storytelling">Storytelling</SelectItem><SelectItem value="Umum">Umum</SelectItem></SelectContent></Select></div>
            </div>
            <div className="grid gap-2"><Label htmlFor="react-composer-caption">Caption global</Label><Textarea id="react-composer-caption" value={composer.caption} onChange={(event) => updateComposer("caption", event.target.value)} placeholder="Tulis hook kuat di baris pertama, poin ringkas, CTA, dan hashtag relevan..." rows={6} /></div>
            <div className="grid gap-2"><Label htmlFor="react-composer-comment">Komentar pertama (opsional)</Label><Input id="react-composer-comment" value={composer.firstComment} onChange={(event) => updateComposer("firstComment", event.target.value)} placeholder="Pertanyaan pemantik diskusi atau tautan..." /></div>
            <div className="grid gap-2 sm:max-w-xs"><Label htmlFor="react-composer-schedule">Waktu jadwal ({data?.tzLabel ?? "WIB"})</Label><Input id="react-composer-schedule" type="datetime-local" value={composer.scheduledLocal} onChange={(event) => updateComposer("scheduledLocal", event.target.value)} /></div>
            {composerError && <p className="rounded-md border border-destructive/30 bg-destructive/10 px-3 py-2 text-sm text-destructive" role="alert">{composerError}</p>}
          </div>
          <DialogFooter className="flex-wrap sm:justify-end">
            <Button variant="outline" onClick={() => saveComposer("draft")} disabled={composerBusy}>Simpan Draft</Button>
            <Button variant="outline" onClick={() => saveComposer("next_slot")} disabled={composerBusy}>Masuk Antrean</Button>
            <Button onClick={() => saveComposer("schedule")} disabled={composerBusy}>{composerBusy ? "Menyimpan…" : "Jadwalkan"}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={channelDialogOpen} onOpenChange={setChannelDialogOpen}>
        <DialogContent className="sm:max-w-xl">
          <DialogHeader><DialogTitle>{channelForm?.id ? "Atur Channel" : "Tambah Channel Baru"}</DialogTitle><DialogDescription>Konfigurasi channel dan mode pengiriman.</DialogDescription></DialogHeader>
          {channelForm && <div className="grid gap-3">
            <div className="grid gap-2"><Label>Nama Channel</Label><Input value={channelForm.name} onChange={(event) => setChannelForm({ ...channelForm, name: event.target.value })} /></div>
            <div className="grid gap-3 sm:grid-cols-2"><div className="grid gap-2"><Label>Platform</Label><select className="h-9 rounded-md border bg-background px-3 text-sm" value={channelForm.platform} disabled={Boolean(channelForm.id)} onChange={(event) => setChannelForm({ ...channelForm, platform: event.target.value })}>{(data?.platforms ?? []).map((platform) => <option key={platform.id} value={platform.id}>{platform.label}</option>)}</select></div><div className="grid gap-2"><Label>Handle / Nama Halaman</Label><Input value={channelForm.handle} onChange={(event) => setChannelForm({ ...channelForm, handle: event.target.value })} /></div></div>
            <div className="grid gap-3 sm:grid-cols-2"><div className="grid gap-2"><Label>Grup Brand</Label><Input value={channelForm.brandGroup} onChange={(event) => setChannelForm({ ...channelForm, brandGroup: event.target.value })} /></div><div className="grid gap-2"><Label>Batas / Hari</Label><Input type="number" min="1" max="25" value={channelForm.dailyCap} onChange={(event) => setChannelForm({ ...channelForm, dailyCap: event.target.value })} /></div></div>
            <div className="grid gap-2"><Label>Mode Pengiriman</Label><select className="h-9 rounded-md border bg-background px-3 text-sm" value={channelForm.connectionMode} disabled={channelForm.envTokenKey === "META_OAUTH"} onChange={(event) => setChannelForm({ ...channelForm, connectionMode: event.target.value })}><option value="dry_run">Simulasi Lokal Aman (Dry-Run)</option><option value="live">Meta Graph API</option><option value="webhook">Webhook HTTPS</option></select></div>
            <div className="grid gap-2"><Label>Nama Env Variable Token</Label><Input className="font-mono" value={channelForm.envTokenKey} disabled={channelForm.envTokenKey === "META_OAUTH"} onChange={(event) => setChannelForm({ ...channelForm, envTokenKey: event.target.value })} /></div>
            <div className="grid gap-2"><Label>Account / Page ID</Label><Input className="font-mono" value={channelForm.accountExternalId} disabled={channelForm.envTokenKey === "META_OAUTH"} onChange={(event) => setChannelForm({ ...channelForm, accountExternalId: event.target.value })} /></div>
            <div className="grid gap-2"><Label>URL Webhook</Label><Input className="font-mono" value={channelForm.webhookUrl} disabled={channelForm.envTokenKey === "META_OAUTH"} onChange={(event) => setChannelForm({ ...channelForm, webhookUrl: event.target.value })} /></div>
            {channelForm.id && <div className="grid gap-2 border-t pt-3"><Label>Tambah Slot Mingguan</Label><div className="flex gap-2"><select className="h-9 rounded-md border bg-background px-2 text-sm" value={channelForm.dayOfWeek} onChange={(event) => setChannelForm({ ...channelForm, dayOfWeek: event.target.value })}>{["Min", "Sen", "Sel", "Rab", "Kam", "Jum", "Sab"].map((day, index) => <option key={day} value={index}>{day}</option>)}</select><Input type="time" value={channelForm.timeHhmm} onChange={(event) => setChannelForm({ ...channelForm, timeHhmm: event.target.value })} /><Button type="button" onClick={() => addChannelSlot(channelForm.id!, Number(channelForm.dayOfWeek), channelForm.timeHhmm)} disabled={accountBusy}>Tambah Slot</Button></div></div>}
          </div>}
          <DialogFooter><Button variant="outline" onClick={() => setChannelDialogOpen(false)}>Batal</Button><Button onClick={saveChannelForm} disabled={accountBusy}>{accountBusy ? "Menyimpan…" : "Simpan"}</Button></DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={metricsDialogOpen} onOpenChange={setMetricsDialogOpen}>
        <DialogContent className="sm:max-w-lg"><DialogHeader><DialogTitle>Catat Metrik Aktual</DialogTitle><DialogDescription>{metricsForm?.channelName} · {metricsForm?.title}</DialogDescription></DialogHeader>{metricsForm && <div className="grid grid-cols-2 gap-3">{(["views", "likes", "comments", "saves", "shares"] as const).map((field) => <div key={field} className="grid gap-2"><Label>{field === "comments" ? "Komentar" : field[0].toUpperCase() + field.slice(1)}</Label><Input type="number" min="0" value={metricsForm[field]} onChange={(event) => setMetricsForm({ ...metricsForm, [field]: event.target.value })} /></div>)}</div>}<DialogFooter><Button variant="outline" onClick={() => setMetricsDialogOpen(false)}>Batal</Button><Button onClick={saveMetrics} disabled={queueBusyTargetId === metricsForm?.targetId}>Simpan Metrik</Button></DialogFooter></DialogContent>
      </Dialog>
    </div>
  )
}

function ImporterBoard({ baseDir, bundles, busy, onScan, onLoad }: { baseDir: string; bundles: ImportBundle[]; busy: boolean; onScan: () => void; onLoad: (bundle: ImportBundle) => void }) {
  return <div className="space-y-4">
    <Card><CardContent className="flex flex-wrap items-center justify-between gap-4 pt-6"><div><p className="font-medium">Folder Siap Upload</p><p className="mt-1 text-xs text-muted-foreground">{baseDir ? `Sumber: ${baseDir}` : "Belum dipindai"}</p></div><Button onClick={onScan} disabled={busy}><RefreshCw className={busy ? "size-4 animate-spin" : "size-4"} />{busy ? "Memindai…" : "Scan Ulang"}</Button></CardContent></Card>
    {bundles.length === 0 ? <Card><CardContent className="py-12 text-center text-sm text-muted-foreground"><p className="font-medium text-foreground">Belum ada folder “Siap Upload”.</p><p className="mt-1">Scan folder importer untuk menemukan paket konten lokal.</p></CardContent></Card> : <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">{bundles.map((bundle) => <Card key={bundle.relFolder}><CardHeader><CardTitle className="text-base">{bundle.episodeName}</CardTitle></CardHeader><CardContent className="space-y-3"><p className="font-mono text-xs text-muted-foreground">{bundle.relFolder}</p><div className="flex gap-2 text-xs text-muted-foreground"><Badge variant="secondary">{bundle.mediaCount} media</Badge><Badge variant="outline">Caption {bundle.hasCaption ? "ada" : "tidak ada"}</Badge></div>{bundle.captionPreview && <p className="line-clamp-4 whitespace-pre-line text-sm text-muted-foreground">{bundle.captionPreview}…</p>}<Button className="w-full" onClick={() => onLoad(bundle)} disabled={busy}>Muat ke Draft</Button></CardContent></Card>)}</div>}
  </div>
}

function AnalyticsBoard({ analytics, logs, tzLabel, onRefresh }: { analytics: Analytics | null; logs: AuditLog[]; tzLabel: string; onRefresh: () => void }) {
  const summary = analytics ?? { byStatus: {}, byPlatform: [], next7Days: [], totalViews: 0, overallEngagementRate: null }
  const maxDay = Math.max(1, ...summary.next7Days.map((day) => day.count))
  const number = (value: number) => value.toLocaleString("id-ID")
  return <div className="space-y-4">
    <div className="flex justify-end"><Button variant="outline" onClick={onRefresh}><RefreshCw className="size-4" />Refresh Analytics</Button></div>
    <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4"><MetricCard label="Terjadwal" value={number(summary.byStatus.scheduled ?? 0)} note={`Menunggu waktu ${tzLabel}`} /><MetricCard label="Terbit" value={number(summary.byStatus.published ?? 0)} note={`${number(summary.byStatus.simulated ?? 0)} simulasi · ${number(summary.byStatus.forwarded ?? 0)} webhook`} /><MetricCard label="Total Tayangan" value={number(summary.totalViews)} note="Input manual dari database lokal" /><MetricCard label="Engagement Rate" value={summary.overallEngagementRate === null ? "—" : `${summary.overallEngagementRate}%`} note={summary.totalViews > 0 ? "Interaksi / Tayangan" : "Isi metrik post terbit"} /></div>
    <div className="grid gap-4 xl:grid-cols-[1.2fr_1fr]"><Card><CardHeader><CardTitle>Distribusi per Platform</CardTitle></CardHeader><CardContent><div className="overflow-x-auto"><table className="w-full text-sm"><thead className="border-b text-left text-xs text-muted-foreground"><tr><th className="px-2 py-2">Platform</th><th className="px-2 py-2 text-right">Draft</th><th className="px-2 py-2 text-right">Jadwal</th><th className="px-2 py-2 text-right">Terbit</th><th className="px-2 py-2 text-right">Views</th><th className="px-2 py-2 text-right">ER</th></tr></thead><tbody>{summary.byPlatform.length ? summary.byPlatform.map((row) => <tr key={row.platform} className="border-b last:border-0"><td className="px-2 py-3 font-medium"><span className="mr-2 inline-block size-2 rounded-full" style={{ backgroundColor: row.color }} />{row.label}</td><td className="px-2 py-3 text-right">{row.draft}</td><td className="px-2 py-3 text-right">{row.scheduled}</td><td className="px-2 py-3 text-right">{row.published}</td><td className="px-2 py-3 text-right">{number(row.views)}</td><td className="px-2 py-3 text-right">{row.engagementRate === null ? "—" : `${row.engagementRate}%`}</td></tr>) : <tr><td colSpan={6} className="px-2 py-6 text-center text-muted-foreground">Belum ada data platform.</td></tr>}</tbody></table></div></CardContent></Card>
      <Card><CardHeader><CardTitle>Cakupan Jadwal 7 Hari ({tzLabel})</CardTitle></CardHeader><CardContent><div className="flex h-56 items-end gap-2">{summary.next7Days.map((day) => <div key={day.dateKey} className="flex h-full flex-1 flex-col items-center justify-end gap-2"><span className="font-mono text-xs font-semibold">{day.count}</span><div className="w-full rounded-t-md bg-primary/80" style={{ height: `${Math.max(day.count ? 8 : 2, (day.count / maxDay) * 150)}px` }} /><span className="font-mono text-[10px] text-muted-foreground">{day.label}</span></div>)}</div></CardContent></Card></div>
    <Card><CardHeader><CardTitle>Log Audit Publikasi Terbaru</CardTitle></CardHeader><CardContent><div className="overflow-x-auto"><table className="w-full text-sm"><thead className="border-b text-left text-xs text-muted-foreground"><tr><th className="px-2 py-2">Waktu ({tzLabel})</th><th className="px-2 py-2">Platform</th><th className="px-2 py-2">Mode</th><th className="px-2 py-2">Hash</th><th className="px-2 py-2">Catatan</th></tr></thead><tbody>{logs.length ? logs.map((log) => <tr key={log.id} className="border-b last:border-0"><td className="whitespace-nowrap px-2 py-3 font-mono text-xs">{log.createdLocal ? `${log.createdLocal.dateKey} ${log.createdLocal.timeKey}` : log.createdAt}</td><td className="px-2 py-3">{log.platform}</td><td className="px-2 py-3"><Badge variant={log.status === "published" ? "secondary" : "destructive"}>{log.mode}</Badge></td><td className="px-2 py-3 font-mono text-xs text-muted-foreground">{log.payloadHash || "—"}</td><td className="px-2 py-3">{log.message}</td></tr>) : <tr><td colSpan={5} className="px-2 py-6 text-center text-muted-foreground">Belum ada log eksekusi.</td></tr>}</tbody></table></div></CardContent></Card>
  </div>
}

function MetricCard({ label, value, note }: { label: string; value: string; note: string }) {
  return <Card><CardContent className="pt-6"><p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">{label}</p><p className="mt-2 text-3xl font-semibold tracking-tight">{value}</p><p className="mt-2 text-xs text-muted-foreground">{note}</p></CardContent></Card>
}

function AccountsBoard({ channels, meta, runtime, metaAccounts, busy, onRefreshMeta, onToggle, onDisconnect, onConnect, onAdd, onEdit, onDelete, onDeleteSlot }: {
  channels: Channel[]
  meta: Record<string, { ready: boolean; callback: string }>
  runtime?: { metaGraphVersion?: string; publicBaseUrlConfigured?: boolean; webhookSecretConfigured?: boolean }
  metaAccounts: MetaAccount[]
  busy: boolean
  onRefreshMeta: () => void
  onToggle: (channel: Channel) => void
  onDisconnect: (channelId: string) => void
  onConnect: (account: MetaAccount) => void
  onAdd: () => void
  onEdit: (channel: Channel) => void
  onDelete: (channel: Channel) => void
  onDeleteSlot: (slotId: string) => void
}) {
  const platformLabel = (platform: string) => platform === "facebook" ? "Facebook Page & Instagram" : "Threads"
  return <div className="space-y-4">
    <Card><CardHeader><CardTitle>Integrasi Meta</CardTitle></CardHeader><CardContent className="space-y-4"><p className="text-sm text-muted-foreground">Token OAuth disimpan terenkripsi di server. Hubungkan akun Meta untuk publikasi live.</p><div className="grid gap-3 md:grid-cols-2">{(["facebook", "threads"] as const).map((provider) => { const app = meta[provider]; return <div key={provider} className="rounded-lg border p-4"><p className="font-medium">{platformLabel(provider)}</p><p className="mt-1 text-xs text-muted-foreground">{app?.ready ? "Aplikasi siap dihubungkan." : "App ID, App Secret, dan vault key belum lengkap."}</p>{app?.ready ? <a className="mt-3 inline-flex h-9 items-center rounded-md bg-primary px-3 text-sm font-medium text-primary-foreground" href={`/auth/meta/${provider}/start`}>Hubungkan lewat {provider === "facebook" ? "Facebook" : "Threads"}</a> : <code className="mt-3 block break-all rounded bg-muted p-2 text-xs">{app?.callback ?? `/auth/meta/${provider}/callback`}</code>}</div>})}</div>{metaAccounts.length > 0 && <div className="rounded-lg border bg-muted/30 p-4"><div className="flex items-center justify-between gap-3"><p className="font-medium">Akun ditemukan</p><Button size="sm" variant="outline" onClick={onRefreshMeta} disabled={busy}>Refresh</Button></div><div className="mt-3 grid gap-2">{metaAccounts.map((account) => <div key={`${account.platform}:${account.id}`} className="flex flex-wrap items-center justify-between gap-3 rounded-md border bg-background px-3 py-2"><span className="text-sm">{account.platform} · {account.name}</span><Button size="sm" onClick={() => onConnect(account)} disabled={busy}>Aktifkan channel live</Button></div>)}</div></div>}<div className="flex flex-wrap gap-2 text-xs text-muted-foreground"><span className="rounded-full border px-2 py-1">Graph: {runtime?.metaGraphVersion ?? "v27.0"}</span><span className="rounded-full border px-2 py-1">Media publik: {runtime?.publicBaseUrlConfigured ? "siap" : "belum diatur"}</span><span className="rounded-full border px-2 py-1">Webhook secret: {runtime?.webhookSecretConfigured ? "aktif" : "kosong"}</span></div></CardContent></Card>
    <div className="flex justify-end"><Button onClick={onAdd}><Plus className="size-4" />Tambah Channel</Button></div><div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">{channels.map((channel) => <Card key={channel.id}><CardHeader className="flex-row items-start justify-between space-y-0"><div><CardTitle className="text-base">{channel.name}</CardTitle><p className="mt-1 text-xs text-muted-foreground">{channel.handle || channel.platformLabel} · {channel.brandGroup || "Utama"}</p></div><Badge variant={channel.effectiveMode === "dry_run" ? "secondary" : "default"}>{channel.effectiveMode === "dry_run" ? "Simulasi Aman" : channel.effectiveMode.toUpperCase()}</Badge></CardHeader><CardContent className="space-y-4"><div className="grid grid-cols-3 gap-2 text-center"><div className="rounded-md bg-muted/50 p-2"><p className="font-semibold">{channel.counts?.draft ?? 0}</p><p className="text-[11px] text-muted-foreground">Draft</p></div><div className="rounded-md bg-muted/50 p-2"><p className="font-semibold">{channel.counts?.scheduled ?? 0}</p><p className="text-[11px] text-muted-foreground">Terjadwal</p></div><div className="rounded-md bg-muted/50 p-2"><p className="font-semibold">{channel.counts?.published ?? 0}</p><p className="text-[11px] text-muted-foreground">Terbit</p></div></div><p className="text-xs text-muted-foreground"><span className="font-medium text-foreground">Status API:</span> {channel.effectiveReason ?? "Tidak ada keterangan"}</p><div className="flex flex-wrap gap-1.5">{(channel.slots ?? []).map((slot) => <span key={slot.id} className="inline-flex items-center gap-1 rounded-full border px-2 py-1 text-xs">{["Min", "Sen", "Sel", "Rab", "Kam", "Jum", "Sab"][slot.dayOfWeek]} {slot.timeHhmm}<button type="button" className="text-destructive" aria-label={`Hapus slot ${slot.timeHhmm}`} onClick={() => onDeleteSlot(slot.id)} disabled={busy}>×</button></span>)}{!(channel.slots ?? []).length && <span className="text-xs text-muted-foreground">Belum ada slot mingguan.</span>}</div><div className="flex items-center justify-between border-t pt-3"><div className="flex gap-1"><Button size="sm" variant="outline" onClick={() => onEdit(channel)} disabled={busy}>Atur</Button><Button size="sm" variant="ghost" className="text-destructive hover:text-destructive" onClick={() => onDelete(channel)} disabled={busy}>Hapus</Button></div><label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={channel.active} disabled={busy} onChange={() => onToggle(channel)} />Channel aktif</label>{channel.envTokenKey === "META_OAUTH" && channel.tokenConfigured && <Button size="sm" variant="ghost" className="text-destructive hover:text-destructive" onClick={() => onDisconnect(channel.id)} disabled={busy}>Putuskan Meta</Button>}</div></CardContent></Card>)}</div>
  </div>
}

function formatBytes(bytes: number) {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

function MediaBoard({ media, search, kindFilter, busy, onSearch, onKindFilter, onUpload, onUse, onDelete }: {
  media: MediaAsset[]
  search: string
  kindFilter: "all" | "image" | "video"
  busy: boolean
  onSearch: (value: string) => void
  onKindFilter: (value: "all" | "image" | "video") => void
  onUpload: (files: FileList) => void
  onUse: (asset: MediaAsset) => void
  onDelete: (asset: MediaAsset) => void
}) {
  return <div className="space-y-4">
    <Card><CardContent className="flex flex-wrap items-center gap-3 pt-6">
      <Input className="max-w-sm" type="search" placeholder="Cari nama file atau alt text..." value={search} onChange={(event) => onSearch(event.target.value)} />
      <select className="h-9 rounded-md border bg-background px-3 text-sm" value={kindFilter} onChange={(event) => onKindFilter(event.target.value as "all" | "image" | "video")}><option value="all">Semua tipe</option><option value="image">Gambar</option><option value="video">Video</option></select>
      <label className={`ml-auto inline-flex h-9 cursor-pointer items-center gap-2 rounded-md bg-primary px-4 text-sm font-medium text-primary-foreground ${busy ? "pointer-events-none opacity-50" : ""}`}><Plus className="size-4" />Unggah Media<input className="sr-only" type="file" multiple accept="image/png,image/jpeg,image/webp,image/gif,video/mp4,video/quicktime" disabled={busy} onChange={(event) => { if (event.target.files) onUpload(event.target.files); event.target.value = "" }} /></label>
    </CardContent></Card>
    {media.length === 0 ? <Card><CardContent className="py-12 text-center text-sm text-muted-foreground"><p className="font-medium text-foreground">Pustaka media masih kosong.</p><p className="mt-1">Unggah gambar atau video untuk dipakai di Composer.</p></CardContent></Card> : <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">{media.map((asset) => <Card key={asset.id} className="overflow-hidden"><div className="aspect-video bg-muted">{asset.mediaKind === "image" ? <img className="size-full object-cover" src={asset.url} alt={asset.altText || asset.originalName} loading="lazy" /> : <video className="size-full object-cover" src={asset.url} muted controls preload="metadata" />}</div><CardContent className="space-y-2 p-4"><p className="truncate font-medium" title={asset.originalName}>{asset.originalName}</p><p className="text-xs text-muted-foreground">{asset.width && asset.height ? `${asset.width}×${asset.height}` : asset.mediaKind.toUpperCase()} · {formatBytes(asset.sizeBytes)}{asset.durationSec ? ` · ${asset.durationSec}s` : ""}</p><p className="text-xs text-muted-foreground">Dipakai: {asset.usageCount} post</p><div className="flex gap-1"><Button size="sm" variant="outline" onClick={() => onUse(asset)} disabled={busy}>Pakai di Post</Button><Button size="sm" variant="ghost" className="text-destructive hover:text-destructive" onClick={() => onDelete(asset)} disabled={busy}>Hapus</Button></div></CardContent></Card>)}</div>}
  </div>
}

function QueueBoard({ entries, channels, search, channelFilter, statusFilter, busyTargetId, onSearch, onChannelFilter, onStatusFilter, onNew, onEdit, onNextSlot, onRetry, onPublish, onDelete, onMetrics }: {
  entries: Array<{ post: Post; target: Target; status: QueueStatus }>
  channels: Channel[]
  search: string
  channelFilter: string
  statusFilter: QueueStatus | "all"
  busyTargetId: string | null
  onSearch: (value: string) => void
  onChannelFilter: (value: string) => void
  onStatusFilter: (value: QueueStatus | "all") => void
  onNew: () => void
  onEdit: (post: Post, target: Target) => void
  onNextSlot: (targetId: string) => void
  onRetry: (targetId: string) => void
  onPublish: (targetId: string) => void
  onDelete: (targetId: string) => void
  onMetrics: (post: Post, target: Target) => void
}) {
  const columns: Array<{ key: QueueStatus; label: string }> = [
    { key: "draft", label: "Draft" },
    { key: "scheduled", label: "Terjadwal" },
    { key: "failed", label: "Gagal" },
    { key: "published", label: "Selesai" },
  ]
  const columnEntries = (status: QueueStatus) => entries.filter((entry) => entry.status === status)

  return <div className="space-y-4">
    <Card><CardContent className="flex flex-wrap items-center gap-3 pt-6">
      <Input className="max-w-sm" type="search" placeholder="Cari judul, caption, pilar..." value={search} onChange={(event) => onSearch(event.target.value)} />
      <select className="h-9 rounded-md border bg-background px-3 text-sm" value={channelFilter} onChange={(event) => onChannelFilter(event.target.value)}><option value="all">Semua channel</option>{channels.map((channel) => <option key={channel.id} value={channel.id}>{channel.name}</option>)}</select>
      <select className="h-9 rounded-md border bg-background px-3 text-sm" value={statusFilter} onChange={(event) => onStatusFilter(event.target.value as QueueStatus | "all")}><option value="all">Semua status</option>{columns.map((column) => <option key={column.key} value={column.key}>{column.label}</option>)}</select>
      <Button className="ml-auto" onClick={onNew}><Plus className="size-4" />Buat Postingan</Button>
    </CardContent></Card>
    <div className="grid gap-4 xl:grid-cols-4">{columns.map((column) => { const items = columnEntries(column.key); return <Card key={column.key} className="min-h-48"><CardHeader className="flex-row items-center justify-between space-y-0 pb-3"><CardTitle className="text-sm">{column.label}</CardTitle><Badge variant="secondary">{items.length}</Badge></CardHeader><CardContent className="grid gap-3">{items.length === 0 && <p className="text-xs text-muted-foreground">Tidak ada item.</p>}{items.map(({ post, target }) => { const busy = busyTargetId === target.id; return <article key={target.id} className="rounded-lg border p-3"><div className="flex items-start justify-between gap-2"><div><p className="text-xs font-semibold">{target.channelName ?? target.platformLabel ?? target.platform}</p><p className="mt-1 font-medium">{post.title || "Tanpa judul"}</p></div><Badge variant={column.key === "failed" ? "destructive" : "outline"}>{column.label}</Badge></div><p className="mt-2 line-clamp-3 text-xs text-muted-foreground">{target.effectiveCaption || post.globalCaption || "(Media saja)"}</p><p className="mt-2 text-xs text-muted-foreground">{target.scheduledLocal ? `${target.scheduledLocal.dateKey} · ${target.scheduledLocal.timeKey}` : "Belum dijadwalkan"}</p>{target.lastError && <p className="mt-2 rounded bg-destructive/10 p-2 text-xs text-destructive">{target.lastError}</p>}<div className="mt-3 flex flex-wrap gap-1.5"><Button size="sm" variant="ghost" onClick={() => onEdit(post, target)} disabled={busy}>Edit</Button>{column.key === "draft" && <Button size="sm" variant="ghost" onClick={() => onNextSlot(target.id)} disabled={busy}>Slot berikutnya</Button>}{column.key === "failed" && <Button size="sm" onClick={() => onRetry(target.id)} disabled={busy}>Coba ulang</Button>}{column.key !== "published" && <Button size="sm" variant="outline" onClick={() => onPublish(target.id)} disabled={busy}>{busy ? "Memproses…" : "Dry-Run"}</Button>}{column.key === "published" && <Button size="sm" variant="outline" onClick={() => onMetrics(post, target)} disabled={busy}>Catat Metrik</Button>}<Button size="sm" variant="ghost" className="text-destructive hover:text-destructive" onClick={() => onDelete(target.id)} disabled={busy}>Hapus</Button></div></article>})}</CardContent></Card> })}</div>
  </div>
}

function CalendarGrid({ cells, todayKey, eventsByDate, platformMap, mode, onEventClick, onReschedule, reschedulingTargetId }: { cells: CalendarCell[]; todayKey?: string; eventsByDate: Map<string, Array<{ post: Post; target: Target; scheduled: ScheduledLocal }>>; platformMap: Map<string, Platform>; mode: CalendarMode; onEventClick: (post: Post, target: Target) => void; onReschedule: (targetId: string, dateKey: string) => Promise<void>; reschedulingTargetId: string | null }) {
  const [dragOverDate, setDragOverDate] = useState<string | null>(null)

  return <div className="overflow-x-auto rounded-lg border"><div className="min-w-[720px]"><div className="grid grid-cols-7 border-b bg-muted/50">{DAYS.map((day) => <div key={day} className="border-r px-3 py-2 text-xs font-semibold text-muted-foreground last:border-r-0">{day}</div>)}</div><div className={`grid grid-cols-7 ${mode === "week" ? "[&>div]:min-h-[360px]" : ""}`}>{cells.map((cell) => { const events = eventsByDate.get(cell.dateKey) ?? []; return <div key={cell.dateKey} className={`min-h-32 border-b border-r p-2 last:border-r-0 ${cell.inMonth ? "bg-card" : "bg-muted/30 text-muted-foreground"} ${cell.dateKey === todayKey ? "bg-primary/5" : ""} ${dragOverDate === cell.dateKey ? "bg-primary/10 ring-2 ring-inset ring-primary/40" : ""}`} onDragOver={(event) => { event.preventDefault(); event.dataTransfer.dropEffect = "move"; setDragOverDate(cell.dateKey) }} onDrop={(event) => { event.preventDefault(); setDragOverDate(null); const targetId = event.dataTransfer.getData("text/plain"); if (targetId) void onReschedule(targetId, cell.dateKey) }}><div className="mb-2 flex items-center justify-between"><span className={`font-mono text-xs ${cell.dateKey === todayKey ? "rounded-full bg-primary px-2 py-0.5 text-primary-foreground" : ""}`}>{cell.day}</span><Plus className="size-3 text-muted-foreground" /></div><div className="grid gap-1.5">{events.map(({ post, target, scheduled }) => { const platform = platformMap.get(target.platform); const moving = reschedulingTargetId === target.id; return <button type="button" key={target.id} draggable={!moving} aria-label={`Pindahkan ${post.title || "postingan"} ke tanggal lain`} className={`rounded-md border-l-2 bg-muted/40 px-2 py-1.5 text-left hover:bg-muted ${moving ? "cursor-wait opacity-60" : "cursor-grab"}`} onClick={() => onEventClick(post, target)} onDragStart={(event) => { event.dataTransfer.effectAllowed = "move"; event.dataTransfer.setData("text/plain", target.id) }} style={{ borderLeftColor: target.color ?? platform?.color ?? "currentColor" }} title={`${target.channelName ?? platform?.label ?? target.platform} · ${scheduled.timeKey} WIB`}><div className="flex items-center gap-1.5 font-mono text-[10px] text-muted-foreground"><span className="font-bold">{target.shortLabel ?? platform?.shortLabel ?? target.platform.slice(0, 2).toUpperCase()}</span><span>{scheduled.timeKey}</span></div><p className="mt-0.5 line-clamp-2 break-words text-xs font-medium">{moving ? "Memindahkan…" : post.title || target.effectiveCaption || "Tanpa judul"}</p></button> })}</div></div> })}</div></div></div>
}

export default App
