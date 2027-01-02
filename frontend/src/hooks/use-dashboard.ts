import { useCallback, useEffect, useMemo, useState } from "react"

import {
  defaultSchedule,
  getCalendarCells,
  makeDateParts,
  shiftDate,
} from "@/lib/date"
import { canSyncMetaTarget } from "@/lib/metrics"
import {
  getJson,
  loadAnalyticsData,
  loadCalendarData,
  loadMediaData,
  loadShortLinksData,
  loadTemplatesData,
  markTemplateUsed,
} from "@/lib/api"
import type {
  Analytics,
  AuditLog,
  Bootstrap,
  CalendarMode,
  Channel,
  ChannelForm,
  ComposerAction,
  ComposerForm,
  ContentTemplate,
  DateParts,
  ImportedBundle,
  ImportBundle,
  MediaAsset,
  MetaAccount,
  MetricsForm,
  Post,
  QueueStatus,
  ScheduledLocal,
  ShortLink,
  Target,
} from "@/lib/types"

export type DashboardView =
  | "calendar"
  | "queue"
  | "media"
  | "templates"
  | "accounts"
  | "analytics"
  | "importer"
  | "assistant"
  | "carousel"
  | "automations"

export function useDashboard() {
  const [data, setData] = useState<Bootstrap | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)
  const [mode, setMode] = useState<CalendarMode>("month")
  const [view, setView] = useState<DashboardView>("calendar")
  const [importBundles, setImportBundles] = useState<ImportBundle[]>([])
  const [importBaseDir, setImportBaseDir] = useState("")
  const [importBusy, setImportBusy] = useState(false)
  const [importError, setImportError] = useState<string | null>(null)
  const [accountBusy, setAccountBusy] = useState(false)
  const [channelDialogOpen, setChannelDialogOpen] = useState(false)
  const [channelForm, setChannelForm] = useState<ChannelForm | null>(null)
  const [metricsDialogOpen, setMetricsDialogOpen] = useState(false)
  const [metricsForm, setMetricsForm] = useState<MetricsForm | null>(null)
  const [metricsSyncBusy, setMetricsSyncBusy] = useState(false)
  const [metricsSyncNotice, setMetricsSyncNotice] = useState<string | null>(
    null
  )
  const [metricsSyncError, setMetricsSyncError] = useState<string | null>(null)
  const [metricsSyncTargetId, setMetricsSyncTargetId] = useState<string | null>(
    null
  )
  const [metricsDialogNotice, setMetricsDialogNotice] = useState<string | null>(
    null
  )
  const [metricsDialogError, setMetricsDialogError] = useState<string | null>(
    null
  )
  const [accountError, setAccountError] = useState<string | null>(null)
  const [metaAccounts, setMetaAccounts] = useState<MetaAccount[]>([])
  const [analytics, setAnalytics] = useState<Analytics | null>(null)
  const [logs, setLogs] = useState<AuditLog[]>([])
  const [media, setMedia] = useState<MediaAsset[]>([])
  const [templates, setTemplates] = useState<ContentTemplate[]>([])
  const [links, setLinks] = useState<ShortLink[]>([])
  const [mediaSearch, setMediaSearch] = useState("")
  const [mediaKindFilter, setMediaKindFilter] = useState<
    "all" | "image" | "video"
  >("all")
  const [mediaBusy, setMediaBusy] = useState(false)
  const [mediaError, setMediaError] = useState<string | null>(null)
  const [platformFilter, setPlatformFilter] = useState("all")
  const [queueSearch, setQueueSearch] = useState("")
  const [queueChannelFilter, setQueueChannelFilter] = useState("all")
  const [queueStatusFilter, setQueueStatusFilter] = useState<
    QueueStatus | "all"
  >("all")
  const [queueBusyTargetId, setQueueBusyTargetId] = useState<string | null>(
    null
  )
  const [queueError, setQueueError] = useState<string | null>(null)
  const [queueNotice, setQueueNotice] = useState<string | null>(null)
  const [anchor, setAnchor] = useState<DateParts | null>(null)
  const [composerOpen, setComposerOpen] = useState(false)
  const [composerBusy, setComposerBusy] = useState(false)
  const [composerError, setComposerError] = useState<string | null>(null)
  const [aiBusy, setAiBusy] = useState(false)
  const [aiError, setAiError] = useState<string | null>(null)
  const [reschedulingTargetId, setReschedulingTargetId] = useState<
    string | null
  >(null)
  const [rescheduleError, setRescheduleError] = useState<string | null>(null)
  const [composer, setComposer] = useState<ComposerForm>({
    editingPostId: null,
    targetIds: {},
    overrides: {},
    title: "",
    pillar: "Edukasi Teknologi",
    caption: "",
    firstComment: "",
    aiPrompt: "",
    aiTone: "personal",
    postFormat: "auto",
    scheduledLocal: "",
    channelIds: [],
    mediaIds: [],
  })

  const refreshTemplatesAndLinks = useCallback(async () => {
    const [nextTemplates, nextLinks] = await Promise.all([
      loadTemplatesData(),
      loadShortLinksData(),
    ])
    setTemplates(nextTemplates)
    setLinks(nextLinks)
  }, [])

  const refresh = useCallback(async () => {
    setLoading(true)
    try {
      const [next, nextMedia, analyticsData, nextTemplates, nextLinks] =
        await Promise.all([
          loadCalendarData(),
          loadMediaData(),
          loadAnalyticsData(),
          loadTemplatesData(),
          loadShortLinksData(),
        ])
      setData(next)
      setAnalytics(analyticsData.analytics)
      setLogs(analyticsData.logs)
      setMedia(nextMedia)
      setTemplates(nextTemplates)
      setLinks(nextLinks)
      setAnchor(
        (current) =>
          current ??
          next.nowLocal ??
          makeDateParts(
            new Date().getFullYear(),
            new Date().getMonth() + 1,
            new Date().getDate()
          )
      )
      setError(null)
    } catch (reason) {
      setError(
        reason instanceof Error ? reason.message : "Gagal memuat kalender"
      )
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    let cancelled = false
    Promise.all([
      loadCalendarData(),
      loadMediaData(),
      loadAnalyticsData(),
      loadTemplatesData(),
      loadShortLinksData(),
    ])
      .then(([next, nextMedia, analyticsData, nextTemplates, nextLinks]) => {
        if (cancelled) return
        setAnalytics(analyticsData.analytics)
        setLogs(analyticsData.logs)
        setData(next)
        setMedia(nextMedia)
        setTemplates(nextTemplates)
        setLinks(nextLinks)
        setAnchor(
          next.nowLocal ??
            makeDateParts(
              new Date().getFullYear(),
              new Date().getMonth() + 1,
              new Date().getDate()
            )
        )
        setError(null)
      })
      .catch((reason) => {
        if (!cancelled)
          setError(
            reason instanceof Error ? reason.message : "Gagal memuat data"
          )
      })
      .finally(() => {
        if (!cancelled) setLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [])

  const activeChannels = useMemo(
    () => data?.channels.filter((channel) => channel.active) ?? [],
    [data?.channels]
  )
  const posts = useMemo(() => data?.posts ?? [], [data?.posts])
  const platformMap = useMemo(
    () =>
      new Map(
        (data?.platforms ?? []).map((platform) => [platform.id, platform])
      ),
    [data?.platforms]
  )
  const events = useMemo(
    () =>
      posts.flatMap((post) =>
        post.targets
          .filter(
            (target) =>
              target.scheduledLocal &&
              (platformFilter === "all" || target.platform === platformFilter)
          )
          .map((target) => ({
            post,
            target,
            scheduled: target.scheduledLocal as ScheduledLocal,
          }))
      ),
    [posts, platformFilter]
  )
  const eventsByDate = useMemo(() => {
    const grouped = new Map<string, typeof events>()
    for (const event of events)
      grouped.set(event.scheduled.dateKey, [
        ...(grouped.get(event.scheduled.dateKey) ?? []),
        event,
      ])
    for (const group of grouped.values())
      group.sort((a, b) =>
        a.scheduled.timeKey.localeCompare(b.scheduled.timeKey)
      )
    return grouped
  }, [events])
  const calendar = getCalendarCells(
    anchor ??
      makeDateParts(
        new Date().getFullYear(),
        new Date().getMonth() + 1,
        new Date().getDate()
      ),
    mode
  )
  const todayKey = data?.nowLocal?.dateKey
  const scheduledCount = posts.reduce(
    (count, post) =>
      count +
      post.targets.filter((target) => target.status === "scheduled").length,
    0
  )
  const usedPlatforms = [
    ...new Set(activeChannels.map((channel) => channel.platform)),
  ]
  const filteredMedia = useMemo(
    () =>
      media.filter((asset) => {
        const query = mediaSearch.trim().toLowerCase()
        return (
          (mediaKindFilter === "all" || asset.mediaKind === mediaKindFilter) &&
          (!query ||
            `${asset.originalName} ${asset.altText ?? ""}`
              .toLowerCase()
              .includes(query))
        )
      }),
    [media, mediaKindFilter, mediaSearch]
  )
  const queueEntries = useMemo(
    () =>
      posts.flatMap((post) =>
        post.targets
          .filter(
            (target) =>
              queueChannelFilter === "all" ||
              target.channelId === queueChannelFilter
          )
          .map((target) => ({
            post,
            target,
            status:
              target.status === "publishing"
                ? ("scheduled" as QueueStatus)
                : (target.status as QueueStatus),
          }))
          .filter(({ post, target, status }) => {
            if (queueStatusFilter !== "all" && status !== queueStatusFilter)
              return false
            const query = queueSearch.trim().toLowerCase()
            return (
              !query ||
              `${post.title} ${post.globalCaption} ${post.pillar ?? ""} ${target.channelName ?? ""}`
                .toLowerCase()
                .includes(query)
            )
          })
      ),
    [posts, queueChannelFilter, queueStatusFilter, queueSearch]
  )

  function moveCalendar(direction: number) {
    const current =
      anchor ??
      makeDateParts(
        new Date().getFullYear(),
        new Date().getMonth() + 1,
        new Date().getDate()
      )
    setAnchor(
      shiftDate(current, mode === "month" ? direction * 28 : direction * 7)
    )
  }

  function goToday() {
    if (data?.nowLocal) setAnchor(data.nowLocal)
  }

  function openComposer() {
    const firstChannel =
      activeChannels.find((channel) => channel.effectiveMode === "live") ??
      activeChannels[0]
    setComposer({
      editingPostId: null,
      targetIds: {},
      overrides: {},
      title: "",
      pillar: "Edukasi Teknologi",
      caption: "",
      firstComment: "",
      aiPrompt: "",
      aiTone: "personal",
      postFormat: "auto",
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
      isAiCarousel: post.sourceRef?.startsWith("carousel-ai:"),
      targetIds: Object.fromEntries(
        targets.map((item) => [item.channelId as string, item.id])
      ),
      overrides: Object.fromEntries(targets.map((item) => [item.channelId, {
        caption: item.captionOverride ?? "",
        title: item.titleOverride ?? "",
        firstComment: item.firstCommentOverride ?? "",
      }])),
      title: post.title,
      pillar: post.pillar ?? "Umum",
      caption: post.globalCaption,
      firstComment: post.firstComment ?? "",
      aiPrompt: "",
      aiTone: "personal",
      postFormat: target.postFormat ?? "auto",
      scheduledLocal:
        firstSchedule?.isoLocal ??
        `${firstSchedule?.dateKey ?? ""}T${firstSchedule?.timeKey ?? "19:00"}`,
      channelIds: targets.map((item) => item.channelId as string),
      mediaIds: (post.media ?? []).map((item) => item.id),
    })
    setComposerError(null)
    setComposerOpen(true)
  }

  function makeFreshComposer(): ComposerForm {
    const firstChannel =
      activeChannels.find((channel) => channel.effectiveMode === "live") ??
      activeChannels[0]
    return {
      editingPostId: null,
      targetIds: {},
      overrides: {},
      title: "",
      pillar: "Edukasi Teknologi",
      caption: "",
      firstComment: "",
      aiPrompt: "",
      aiTone: "personal",
      postFormat: "auto",
      scheduledLocal: defaultSchedule(data?.nowLocal),
      channelIds: firstChannel ? [firstChannel.id] : [],
      mediaIds: [],
    }
  }

  function applyTemplateToComposer(template: ContentTemplate) {
    setComposer((current) => {
      const base = composerOpen ? current : makeFreshComposer()
      const snippet = template.content.trim()
      if (!snippet) return base
      const next = { ...base }
      if (!composerOpen && template.niche.trim()) {
        next.pillar = template.niche.trim()
      }
      if (template.kind === "caption") {
        next.caption = template.content
      } else if (template.kind === "hook") {
        next.caption = base.caption.trim()
          ? `${snippet}\n\n${base.caption}`
          : template.content
      } else if (template.kind === "cta" || template.kind === "hashtags") {
        next.caption = base.caption.trim()
          ? `${base.caption.trim()}\n\n${snippet}`
          : template.content
      } else if (template.kind === "first_comment") {
        next.firstComment = base.firstComment.trim()
          ? `${base.firstComment.trim()}\n\n${snippet}`
          : template.content
      }
      return next
    })
    if (!composerOpen) {
      setComposerError(null)
      setComposerOpen(true)
    }
    void markTemplateUsed(template.id)
      .then(({ template: updated }) => {
        setTemplates((current) =>
          current.map((item) => (item.id === updated.id ? updated : item))
        )
      })
      .catch(() => {
        // Penghitung pemakaian bersifat non-blokir.
      })
  }

  function appendLinkToComposer(
    link: ShortLink,
    field: "caption" | "firstComment"
  ) {
    setComposer((current) => {
      const base = composerOpen ? current : makeFreshComposer()
      const next = { ...base }
      if (!composerOpen && link.niche.trim()) {
        next.pillar = link.niche.trim()
      }
      const existing = next[field].trim()
      next[field] = existing ? `${existing}\n${link.shortUrl}` : link.shortUrl
      return next
    })
    if (!composerOpen) {
      setComposerError(null)
      setComposerOpen(true)
    }
  }

  function updateComposer<K extends keyof ComposerForm>(
    field: K,
    value: ComposerForm[K]
  ) {
    setComposer((current) => ({ ...current, [field]: value }))
  }

  async function generateComposerContent(mode: "generate" | "improve" = "generate") {
    setAiBusy(true)
    setAiError(null)
    try {
      const response = await fetch("/api/ai/generate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          topic: composer.aiPrompt,
          currentCaption: composer.caption,
          currentTitle: composer.title,
          platform: activeChannels
            .filter((channel) => composer.channelIds.includes(channel.id))
            .map((channel) => channel.platformLabel ?? channel.platform)
            .join(", "),
          tone: composer.aiTone,
          format: mode,
        }),
      })
      const result = await response.json().catch(() => ({}))
      if (!response.ok) throw new Error(result.error || `AI gagal (${response.status})`)
      const hashtags = Array.isArray(result.hashtags)
        ? result.hashtags.map(String).filter(Boolean).map((tag: string) => tag.startsWith("#") ? tag : `#${tag}`).join(" ")
        : ""
      setComposer((current) => ({
        ...current,
        title: result.title || current.title,
        caption: result.caption ? `${result.caption}${hashtags ? `\\n\\n${hashtags}` : ""}` : current.caption,
        firstComment: result.firstComment || current.firstComment,
      }))
    } catch (reason) {
      setAiError(reason instanceof Error ? reason.message : "AI gagal membuat konten")
    } finally {
      setAiBusy(false)
    }
  }

  async function rescheduleTarget(targetId: string, dateKey: string) {
    setReschedulingTargetId(targetId)
    setRescheduleError(null)
    try {
      const response = await fetch(
        `/api/targets/${encodeURIComponent(targetId)}/reschedule`,
        {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ dateKey }),
        }
      )
      const result = await response.json().catch(() => ({}))
      if (!response.ok)
        throw new Error(
          result.error || `Gagal memindahkan jadwal (${response.status})`
        )
      await refresh()
    } catch (reason) {
      setRescheduleError(
        reason instanceof Error ? reason.message : "Gagal memindahkan jadwal"
      )
    } finally {
      setReschedulingTargetId(null)
    }
  }

  async function saveComposer(action: ComposerAction) {
    if (!composer.channelIds.length)
      return setComposerError("Pilih minimal satu channel.")
    if (action === "schedule" && !composer.scheduledLocal)
      return setComposerError("Isi waktu jadwal terlebih dahulu.")
    if (action === "schedule" && composer.isAiCarousel &&
        !window.confirm(`Jadwalkan carousel untuk ${composer.scheduledLocal} (${data?.tzLabel ?? "WIB"})?`)) return
    setComposerBusy(true)
    setComposerError(null)
    try {
      const endpoint = composer.editingPostId
        ? `/api/posts/${encodeURIComponent(composer.editingPostId)}`
        : "/api/posts"
      const targets = composer.channelIds.map((channelId) => ({
        id: composer.targetIds[channelId],
        channelId,
        captionOverride: composer.overrides[channelId]?.caption,
        titleOverride: composer.overrides[channelId]?.title,
        firstCommentOverride: composer.overrides[channelId]?.firstComment,
        status:
          action === "schedule"
            ? "scheduled"
            : action === "draft"
              ? "draft"
              : undefined,
        clearSchedule: action === "draft",
        scheduledLocal:
          action === "schedule" ? composer.scheduledLocal : undefined,
      }))
      const response = await fetch(endpoint, {
        method: composer.editingPostId ? "PUT" : "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          title: composer.title,
          globalCaption: composer.caption,
          firstComment: composer.firstComment,
          pillar: composer.pillar,
          postFormat: composer.postFormat,
          action,
          scheduledLocal:
            action === "schedule" ? composer.scheduledLocal : undefined,
          mediaIds: composer.mediaIds,
          targets,
        }),
      })
      const result = await response.json().catch(() => ({}))
      if (!response.ok) {
        const details = Array.isArray(result.details)
          ? result.details.filter(Boolean).join(" ")
          : ""
        throw new Error(
          [result.error || `Gagal menyimpan (${response.status})`, details]
            .filter(Boolean)
            .join(" — ")
        )
      }
      setComposerOpen(false)
      await refresh()
    } catch (reason) {
      setComposerError(
        reason instanceof Error ? reason.message : "Gagal menyimpan postingan"
      )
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
          headers: {
            "Content-Type": file.type || "application/octet-stream",
            "X-Filename": encodeURIComponent(file.name),
          },
          body: file,
        })
        const result = await response.json().catch(() => ({}))
        if (!response.ok)
          throw new Error(result.error || `Gagal unggah ${file.name}`)
      }
      setMedia(await loadMediaData())
    } catch (reason) {
      setMediaError(
        reason instanceof Error ? reason.message : "Gagal mengunggah media"
      )
    } finally {
      setMediaBusy(false)
    }
  }

  async function deleteMedia(asset: MediaAsset) {
    if (!window.confirm(`Hapus ${asset.originalName} dari pustaka?`)) return
    setMediaBusy(true)
    setMediaError(null)
    try {
      const response = await fetch(
        `/api/media/${encodeURIComponent(asset.id)}`,
        { method: "DELETE" }
      )
      const result = await response.json().catch(() => ({}))
      if (!response.ok)
        throw new Error(result.error || `Gagal menghapus (${response.status})`)
      setMedia((current) => current.filter((item) => item.id !== asset.id))
    } catch (reason) {
      setMediaError(
        reason instanceof Error ? reason.message : "Gagal menghapus media"
      )
    } finally {
      setMediaBusy(false)
    }
  }

  function toggleComposerMedia(mediaId: string) {
    setComposer((current) => ({
      ...current,
      mediaIds: current.mediaIds.includes(mediaId)
        ? current.mediaIds.filter((id) => id !== mediaId)
        : [...current.mediaIds, mediaId],
    }))
  }

  function moveComposerMedia(mediaId: string, direction: -1 | 1) {
    setComposer((current) => {
      const idx = current.mediaIds.indexOf(mediaId)
      const nextIdx = idx + direction
      if (idx < 0 || nextIdx < 0 || nextIdx >= current.mediaIds.length) {
        return current
      }
      const nextIds = [...current.mediaIds]
      const [item] = nextIds.splice(idx, 1)
      nextIds.splice(nextIdx, 0, item)
      return { ...current, mediaIds: nextIds }
    })
  }

  function useMediaInComposer(asset: MediaAsset) {
    if (composerOpen) {
      setComposer((current) =>
        current.mediaIds.includes(asset.id)
          ? current
          : { ...current, mediaIds: [...current.mediaIds, asset.id] }
      )
      return
    }
    openComposer()
    setComposer((current) => ({ ...current, mediaIds: [asset.id] }))
  }

  async function scanImporter() {
    setImportBusy(true)
    setImportError(null)
    try {
      const result = await getJson<{
        exists: boolean
        baseDir: string
        bundles: ImportBundle[]
      }>("/api/importer/scan")
      setImportBaseDir(result.baseDir)
      setImportBundles(result.bundles)
    } catch (reason) {
      setImportError(
        reason instanceof Error
          ? reason.message
          : "Gagal memindai folder Importer"
      )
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
      const result = (await response.json().catch(() => ({}))) as ImportedBundle
      if (!response.ok)
        throw new Error(
          (result as ImportedBundle & { error?: string }).error ||
            `Gagal memuat bundle (${response.status})`
        )
      setComposer({
        editingPostId: null,
        targetIds: {},
        overrides: {},
        title: result.title || "",
        pillar: "Edukasi Teknologi",
        caption: result.caption || "",
        firstComment: "",
        aiPrompt: "",
        aiTone: "personal",
        postFormat: result.media.length > 1 ? "carousel" : "auto",
        scheduledLocal: defaultSchedule(data?.nowLocal),
        channelIds: activeChannels[0] ? [activeChannels[0].id] : [],
        mediaIds: result.media.map((asset) => asset.id),
      })
      setComposerError(
        result.skipped?.length
          ? `Sebagian media dilewati: ${result.skipped.join(", ")}`
          : null
      )
      setComposerOpen(true)
    } catch (reason) {
      setImportError(
        reason instanceof Error ? reason.message : "Gagal memuat bundle"
      )
    } finally {
      setImportBusy(false)
    }
  }

  async function loadMetaAccounts() {
    try {
      const result = await getJson<{ accounts: MetaAccount[] }>(
        "/api/meta/accounts"
      )
      setMetaAccounts(result.accounts)
    } catch (reason) {
      setAccountError(
        reason instanceof Error ? reason.message : "Gagal memuat akun Meta"
      )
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
      defaultFirstComment: channel?.defaultFirstComment ?? "",
      dayOfWeek: "1",
      timeHhmm: "19:00",
    })
    setChannelDialogOpen(true)
  }

  async function saveChannelForm() {
    if (!channelForm?.name.trim())
      return setAccountError("Nama channel wajib diisi.")
    setAccountBusy(true)
    setAccountError(null)
    try {
      const response = await fetch(
        channelForm.id
          ? `/api/channels/${encodeURIComponent(channelForm.id)}`
          : "/api/channels",
        {
          method: channelForm.id ? "PUT" : "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            ...channelForm,
            dailyCap: Number(channelForm.dailyCap) || 3,
          }),
        }
      )
      const result = await response.json().catch(() => ({}))
      if (!response.ok)
        throw new Error(
          result.error || `Gagal menyimpan channel (${response.status})`
        )
      setChannelDialogOpen(false)
      await refresh()
    } catch (reason) {
      setAccountError(
        reason instanceof Error ? reason.message : "Gagal menyimpan channel"
      )
    } finally {
      setAccountBusy(false)
    }
  }

  async function deleteChannel(channel: Channel) {
    if (!window.confirm(`Hapus channel "${channel.name}" beserta jadwalnya?`))
      return
    setAccountBusy(true)
    setAccountError(null)
    try {
      const response = await fetch(
        `/api/channels/${encodeURIComponent(channel.id)}`,
        { method: "DELETE" }
      )
      const result = await response.json().catch(() => ({}))
      if (!response.ok)
        throw new Error(
          result.error || `Gagal menghapus channel (${response.status})`
        )
      await refresh()
    } catch (reason) {
      setAccountError(
        reason instanceof Error ? reason.message : "Gagal menghapus channel"
      )
    } finally {
      setAccountBusy(false)
    }
  }

  async function addChannelSlot(
    channelId: string,
    dayOfWeek: number,
    timeHhmm: string
  ) {
    setAccountBusy(true)
    setAccountError(null)
    try {
      const response = await fetch(
        `/api/channels/${encodeURIComponent(channelId)}/slots`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ dayOfWeek, timeHhmm }),
        }
      )
      const result = await response.json().catch(() => ({}))
      if (!response.ok)
        throw new Error(
          result.error || `Gagal menambah slot (${response.status})`
        )
      await refresh()
    } catch (reason) {
      setAccountError(
        reason instanceof Error ? reason.message : "Gagal menambah slot"
      )
    } finally {
      setAccountBusy(false)
    }
  }

  async function deleteChannelSlot(slotId: string) {
    setAccountBusy(true)
    setAccountError(null)
    try {
      const response = await fetch(`/api/slots/${encodeURIComponent(slotId)}`, {
        method: "DELETE",
      })
      const result = await response.json().catch(() => ({}))
      if (!response.ok)
        throw new Error(
          result.error || `Gagal menghapus slot (${response.status})`
        )
      await refresh()
    } catch (reason) {
      setAccountError(
        reason instanceof Error ? reason.message : "Gagal menghapus slot"
      )
    } finally {
      setAccountBusy(false)
    }
  }

  function openMetricsEditor(post: Post, target: Target) {
    const metrics = target.metrics ?? {
      views: 0,
      likes: 0,
      comments: 0,
      saves: 0,
      shares: 0,
      notes: "",
      recordedAt: null,
    }
    setMetricsDialogNotice(null)
    setMetricsDialogError(null)
    setMetricsForm({
      targetId: target.id,
      title: post.title || "Postingan",
      channelName:
        target.channelName ?? target.platformLabel ?? target.platform,
      platform: target.platform,
      canSyncMeta: canSyncMetaTarget(target),
      views: String(metrics.views),
      likes: String(metrics.likes),
      comments: String(metrics.comments),
      saves: String(metrics.saves),
      shares: String(metrics.shares),
      notes: metrics.notes ?? "",
      recordedAt: metrics.recordedAt ?? null,
    })
    setMetricsDialogOpen(true)
  }

  async function syncTargetMetrics(
    targetId: string,
    options?: { updateDialog?: boolean }
  ) {
    const inDialog = Boolean(options?.updateDialog)
    setMetricsSyncTargetId(targetId)
    setQueueBusyTargetId(targetId)
    if (inDialog) {
      setMetricsDialogNotice(null)
      setMetricsDialogError(null)
    } else {
      setQueueNotice(null)
      setQueueError(null)
    }
    try {
      const response = await fetch(
        `/api/targets/${encodeURIComponent(targetId)}/sync-metrics`,
        { method: "POST" }
      )
      const result = await response.json().catch(() => ({}))
      if (!response.ok)
        throw new Error(
          result.error ||
            result.reason ||
            `Gagal sinkronisasi metrik (${response.status})`
        )
      const synced = result.metrics ?? {}
      const syncedNotes = `auto-sync meta (reach=${Number(synced.reach) || 0}, imp=${Number(synced.impressions) || 0})`
      if (inDialog) {
        setMetricsForm((current) =>
          current && current.targetId === targetId
            ? {
                ...current,
                views: String(Number(synced.views) || 0),
                likes: String(Number(synced.likes) || 0),
                comments: String(Number(synced.comments) || 0),
                saves: String(Number(synced.saves) || 0),
                shares: String(Number(synced.shares) || 0),
                notes: syncedNotes,
                recordedAt: result.recordedAt ?? new Date().toISOString(),
              }
            : current
        )
        setMetricsDialogNotice("Metrik berhasil disinkronkan dari Meta.")
      } else {
        setQueueNotice(
          `Metrik disinkronkan (${Number(synced.views) || 0} tayangan, ${Number(synced.likes) || 0} likes).`
        )
      }
      await refresh()
    } catch (reason) {
      const msg =
        reason instanceof Error
          ? reason.message
          : "Gagal sinkronisasi metrik dari Meta"
      if (inDialog) {
        setMetricsDialogError(msg)
      } else {
        setQueueError(msg)
      }
    } finally {
      setMetricsSyncTargetId(null)
      setQueueBusyTargetId(null)
    }
  }

  async function syncAllMetrics() {
    setMetricsSyncBusy(true)
    setMetricsSyncNotice(null)
    setMetricsSyncError(null)
    try {
      const response = await fetch("/api/metrics/sync", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ limit: 25, cooldownMinutes: 1 }),
      })
      const result = await response.json().catch(() => ({}))
      if (!response.ok)
        throw new Error(
          result.error || `Gagal sinkronisasi metrik (${response.status})`
        )
      const items: Array<{ ok?: boolean; skipped?: boolean; error?: string }> =
        Array.isArray(result.results) ? result.results : []
      const synced = items.filter((item) => item.ok).length
      const skipped = items.filter((item) => item.skipped).length
      const failedItems = items.filter((item) => !item.ok && !item.skipped)
      if (items.length === 0) {
        setMetricsSyncNotice(
          "Tidak ada target live Meta yang perlu disinkronkan saat ini."
        )
      } else {
        setMetricsSyncNotice(
          `Sinkronisasi selesai: ${synced} diperbarui, ${skipped} dilewati, ${failedItems.length} gagal.`
        )
      }
      if (failedItems.length > 0 && failedItems[0].error) {
        setMetricsSyncError(failedItems[0].error)
      }
      await refresh()
    } catch (reason) {
      setMetricsSyncError(
        reason instanceof Error
          ? reason.message
          : "Gagal menyinkronkan semua metrik"
      )
    } finally {
      setMetricsSyncBusy(false)
    }
  }

  async function saveMetrics() {
    if (!metricsForm) return
    setQueueBusyTargetId(metricsForm.targetId)
    setQueueError(null)
    setMetricsDialogError(null)
    try {
      const response = await fetch(
        `/api/targets/${encodeURIComponent(metricsForm.targetId)}/metrics`,
        {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            views: Number(metricsForm.views) || 0,
            likes: Number(metricsForm.likes) || 0,
            comments: Number(metricsForm.comments) || 0,
            saves: Number(metricsForm.saves) || 0,
            shares: Number(metricsForm.shares) || 0,
          }),
        }
      )
      const result = await response.json().catch(() => ({}))
      if (!response.ok)
        throw new Error(
          result.error || `Gagal menyimpan metrik (${response.status})`
        )
      setMetricsDialogOpen(false)
      await refresh()
    } catch (reason) {
      const msg =
        reason instanceof Error ? reason.message : "Gagal menyimpan metrik"
      setMetricsDialogError(msg)
      setQueueError(msg)
    } finally {
      setQueueBusyTargetId(null)
    }
  }

  async function updateChannel(
    channelId: string,
    payload: Record<string, unknown>
  ) {
    setAccountBusy(true)
    setAccountError(null)
    try {
      const response = await fetch(
        `/api/channels/${encodeURIComponent(channelId)}`,
        {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload),
        }
      )
      const result = await response.json().catch(() => ({}))
      if (!response.ok)
        throw new Error(
          result.error || `Gagal memperbarui channel (${response.status})`
        )
      await refresh()
    } catch (reason) {
      setAccountError(
        reason instanceof Error ? reason.message : "Gagal memperbarui channel"
      )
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
      if (!response.ok)
        throw new Error(
          result.error || `Gagal menghubungkan akun (${response.status})`
        )
      setMetaAccounts((current) => current.filter((item) => item !== account))
      await refresh()
    } catch (reason) {
      setAccountError(
        reason instanceof Error ? reason.message : "Gagal menghubungkan akun"
      )
    } finally {
      setAccountBusy(false)
    }
  }

  async function disconnectMetaAccount(channelId: string) {
    if (!window.confirm("Putuskan koneksi Meta dan nonaktifkan channel ini?"))
      return
    setAccountBusy(true)
    setAccountError(null)
    try {
      const response = await fetch("/api/meta/disconnect", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ channelId }),
      })
      const result = await response.json().catch(() => ({}))
      if (!response.ok)
        throw new Error(
          result.error || `Gagal memutuskan koneksi (${response.status})`
        )
      await refresh()
    } catch (reason) {
      setAccountError(
        reason instanceof Error ? reason.message : "Gagal memutuskan koneksi"
      )
    } finally {
      setAccountBusy(false)
    }
  }

  async function runSchedulerTick() {
    setQueueBusyTargetId("scheduler")
    setQueueError(null)
    setQueueNotice(null)
    try {
      const response = await fetch("/api/scheduler/tick", { method: "POST" })
      const result = await response.json().catch(() => ({}))
      if (!response.ok)
        throw new Error(
          result.error || `Gagal menjalankan antrean (${response.status})`
        )
      const items: Array<{
        ok?: boolean
        retrying?: boolean
        claimed?: boolean
        mode?: string
      }> = Array.isArray(result.results) ? result.results : []
      const processed = Number(result.processed ?? items.length) || 0
      if (processed === 0) {
        setQueueNotice(
          "Tidak ada jadwal jatuh tempo saat ini. Draft dan jadwal mendatang tidak diproses; server tetap mengecek otomatis tiap 15 detik."
        )
      } else {
        const okItems = items.filter((item) => item.ok)
        const retryingCount = items.filter((item) => item.retrying).length
        const failedCount = items.filter(
          (item) => item.claimed !== false && !item.ok && !item.retrying
        ).length
        const skippedCount = items.filter((item) => item.claimed === false).length
        const parts = [`${okItems.length} berhasil`]
        if (retryingCount) parts.push(`${retryingCount} dijadwalkan ulang`)
        if (failedCount) parts.push(`${failedCount} gagal`)
        if (skippedCount) parts.push(`${skippedCount} dilewati`)
        const liveOk = okItems.filter((item) => item.mode === "live").length
        const webhookOk = okItems.filter((item) => item.mode === "webhook").length
        const dryRunOk = okItems.filter((item) => item.mode === "dry_run").length
        const modeParts: string[] = []
        if (liveOk) modeParts.push(`${liveOk} live`)
        if (webhookOk) modeParts.push(`${webhookOk} webhook`)
        if (dryRunOk) modeParts.push(`${dryRunOk} simulasi lokal`)
        const modeSummary = modeParts.length
          ? modeParts.length === 1 && dryRunOk === okItems.length
            ? " Mode: simulasi lokal (tidak ada postingan keluar)."
            : modeParts.length === 1 && webhookOk === okItems.length
              ? " Mode: webhook."
              : modeParts.length === 1 && liveOk === okItems.length
                ? " Mode: live (terkirim ke akun aktif)."
                : ` Mode: ${modeParts.join(", ")}.`
          : ""
        setQueueNotice(
          `${processed} jadwal jatuh tempo diproses: ${parts.join(", ")}.${modeSummary}`
        )
      }
      await refresh()
    } catch (reason) {
      setQueueError(
        reason instanceof Error ? reason.message : "Gagal menjalankan antrean"
      )
    } finally {
      setQueueBusyTargetId(null)
    }
  }

  async function runQueueAction(
    targetId: string,
    path: string,
    method: "POST" | "DELETE"
  ) {
    if (path === "/next-slot" && data?.posts.some(post =>
      post.sourceRef?.startsWith("carousel-ai:") && post.targets.some(target => target.id === targetId)
    ) && !window.confirm("Jadwalkan carousel pada slot berikutnya?")) return
    setQueueBusyTargetId(targetId)
    setQueueError(null)
    try {
      const response = await fetch(
        `/api/targets/${encodeURIComponent(targetId)}${path}`,
        { method }
      )
      const result = await response.json().catch(() => ({}))
      if (!response.ok)
        throw new Error(
          result.error || `Aksi antrean gagal (${response.status})`
        )
      await refresh()
    } catch (reason) {
      setQueueError(
        reason instanceof Error ? reason.message : "Aksi antrean gagal"
      )
    } finally {
      setQueueBusyTargetId(null)
    }
  }

  async function deleteQueueTarget(targetId: string) {
    if (!window.confirm("Hapus target postingan ini?")) return
    await runQueueAction(targetId, "", "DELETE")
  }

  async function publishQueueTarget(targetId: string) {
    const post = data?.posts.find((item) =>
      item.targets.some((candidate) => candidate.id === targetId)
    )
    const target = post?.targets.find((item) => item.id === targetId)
    const channel = data?.channels.find((item) => item.id === target?.channelId)
    const liveEnabled = Boolean(data?.livePublishEnabled)
    const effectiveMode = !liveEnabled
      ? "dry_run"
      : (channel?.effectiveMode ?? "dry_run")
    const isLiveMisconfigured =
      liveEnabled &&
      channel?.connectionMode === "live" &&
      effectiveMode === "dry_run"

    if (channel && !channel.active) {
      if (
        !window.confirm(
          "Channel target ini sedang nonaktif. Backend akan menolak proses ini sampai channel diaktifkan. Lanjutkan?"
        )
      )
        return
      await runQueueAction(targetId, "/publish-now", "POST")
      return
    }
    if (post?.isDemo && liveEnabled && effectiveMode !== "dry_run") {
      if (
        !window.confirm(
          "Konten contoh tidak boleh dikirim ke mode live atau webhook. Backend akan menolak proses ini. Tetap coba?"
        )
      )
        return
      await runQueueAction(targetId, "/publish-now", "POST")
      return
    }
    if (effectiveMode === "blocked" || isLiveMisconfigured) {
      const reason = channel?.effectiveReason || "Konfigurasi koneksi belum siap."
      if (
        !window.confirm(
          `Target ini tidak bisa diproses (${reason}). Tetap kirim permintaan ke server?`
        )
      )
        return
      await runQueueAction(targetId, "/publish-now", "POST")
      return
    }
    const confirmText =
      effectiveMode === "live"
        ? "Terbitkan target ini ke akun live sekarang?"
        : effectiveMode === "webhook"
          ? "Kirim payload target ini ke webhook channel sekarang?"
          : "Jalankan simulasi lokal untuk target ini? Tidak ada postingan keluar."
    if (!window.confirm(confirmText)) return
    await runQueueAction(targetId, "/publish-now", "POST")
  }

  return {
    data,
    error,
    loading,
    mode,
    setMode,
    view,
    setView,
    importBundles,
    importBaseDir,
    importBusy,
    importError,
    accountBusy,
    channelDialogOpen,
    setChannelDialogOpen,
    channelForm,
    setChannelForm,
    accountError,
    metaAccounts,
    analytics,
    logs,
    media,
    templates,
    links,
    refreshTemplatesAndLinks,
    mediaSearch,
    setMediaSearch,
    mediaKindFilter,
    setMediaKindFilter,
    mediaBusy,
    mediaError,
    platformFilter,
    setPlatformFilter,
    queueSearch,
    setQueueSearch,
    queueChannelFilter,
    setQueueChannelFilter,
    queueStatusFilter,
    setQueueStatusFilter,
    queueBusyTargetId,
    queueError,
    queueNotice,
    anchor,
    calendar,
    todayKey,
    scheduledCount,
    usedPlatforms,
    filteredMedia,
    queueEntries,
    composerOpen,
    setComposerOpen,
    composerBusy,
    composerError,
    aiBusy,
    aiError,
    reschedulingTargetId,
    rescheduleError,
    composer,
    metricsDialogOpen,
    setMetricsDialogOpen,
    metricsForm,
    setMetricsForm,
    metricsSyncBusy,
    metricsSyncNotice,
    metricsSyncError,
    metricsSyncTargetId,
    metricsDialogNotice,
    metricsDialogError,
    activeChannels,
    platformMap,
    eventsByDate,
    posts,
    refresh,
    moveCalendar,
    goToday,
    openComposer,
    openComposerForPost,
    applyTemplateToComposer,
    appendLinkToComposer,
    updateComposer,
    generateComposerContent,
    rescheduleTarget,
    saveComposer,
    uploadMediaFiles,
    deleteMedia,
    toggleComposerMedia,
    moveComposerMedia,
    useMediaInComposer,
    scanImporter,
    loadImporterBundle,
    loadMetaAccounts,
    openChannelEditor,
    saveChannelForm,
    deleteChannel,
    addChannelSlot,
    deleteChannelSlot,
    openMetricsEditor,
    saveMetrics,
    syncTargetMetrics,
    syncAllMetrics,
    updateChannel,
    connectMetaAccount,
    disconnectMetaAccount,
    runSchedulerTick,
    runQueueAction,
    deleteQueueTarget,
    publishQueueTarget,
  }
}
