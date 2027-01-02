import { useCallback, useEffect, useMemo, useState } from "react"
import {
  Bot,
  Check,
  Copy,
  Pencil,
  Play,
  Plus,
  RefreshCw,
  Trash2,
} from "lucide-react"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card"
import { Input } from "@/components/ui/input"
import {
  deleteAutomationRule,
  loadAutomationsData,
  saveAutomationRule,
  simulateAutomation,
} from "@/lib/api"
import type {
  AutomationLog,
  AutomationMatchMode,
  AutomationPlatform,
  AutomationRule,
  AutomationRuleForm,
  AutomationSimResult,
  AutomationStatus,
  Channel,
} from "@/lib/types"

const FIELD_CLASS =
  "w-full rounded-md border border-input bg-background px-3 py-2 text-sm text-foreground outline-none focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/50"

const EMPTY_FORM: AutomationRuleForm = {
  id: null,
  name: "",
  platform: "all",
  channelId: "",
  targetMediaId: "",
  keywordsText: "",
  matchMode: "word",
  topLevelOnly: true,
  replyCommentEnabled: true,
  replyCommentText: "Sudah kami kirim ke DM ya, {name}! Cek inbox sekarang.",
  dmEnabled: true,
  dmText: 'Halo {name}, ini info untuk kata kunci "{keyword}":\n{link}',
  dmLinkUrl: "",
  cooldownMinutes: "60",
  priority: "0",
  enabled: true,
}

const MATCH_LABELS: Record<AutomationMatchMode, string> = {
  word: "Batas kata (aman)",
  contains: "Mengandung",
  exact: "Persis",
  starts_with: "Diawali",
}

const PLATFORM_LABELS: Record<AutomationPlatform, string> = {
  all: "IG, FB & Threads",
  ig_fb: "IG & FB",
  instagram: "Instagram",
  facebook: "Facebook Page",
  threads: "Threads",
}

const LOG_SOURCE_LABELS: Record<string, string> = {
  webhook: "Webhook",
  simulator: "Simulator",
}

const LOG_STATUS_LABELS: Record<string, string> = {
  skipped: "Dilewati",
  simulated: "Simulasi",
  sent: "Terkirim",
  failed: "Gagal",
}

const LOG_MODE_LABELS: Record<string, string> = {
  dry_run: "Simulasi",
  webhook: "Webhook",
  live: "Live",
}

const SIM_STATUS_LABELS: Record<string, string> = {
  matched: "Cocok",
  no_match: "Tidak cocok",
  ignored: "Diabaikan",
  duplicate: "Duplikat",
  cooldown: "Cooldown",
}

function platformAllowsChannel(
  rulePlatform: AutomationPlatform,
  channelPlatform: string
) {
  if (rulePlatform === "all") return true
  if (rulePlatform === "ig_fb") {
    return channelPlatform === "instagram" || channelPlatform === "facebook"
  }
  return rulePlatform === channelPlatform
}

function ruleToForm(rule: AutomationRule): AutomationRuleForm {
  return {
    id: rule.id,
    name: rule.name,
    platform: rule.platform,
    channelId: rule.channelId,
    targetMediaId: rule.targetMediaId,
    keywordsText: rule.keywords.join(", "),
    matchMode: rule.matchMode,
    topLevelOnly: rule.topLevelOnly,
    replyCommentEnabled: rule.replyCommentEnabled,
    replyCommentText: rule.replyCommentText,
    dmEnabled: rule.dmEnabled,
    dmText: rule.dmText,
    dmLinkUrl: rule.dmLinkUrl,
    cooldownMinutes: String(rule.cooldownMinutes),
    priority: String(rule.priority),
    enabled: rule.enabled,
  }
}

function formatDateTime(iso: string) {
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return iso
  return d.toLocaleString("id-ID", {
    day: "2-digit",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
  })
}

function statusBadgeVariant(
  status: string
): "default" | "secondary" | "destructive" | "outline" {
  if (status === "sent") return "default"
  if (status === "failed") return "destructive"
  if (status === "simulated") return "secondary"
  return "outline"
}

export function AutomationsBoard({
  channels,
  tzLabel,
}: {
  channels: Channel[]
  tzLabel: string
}) {
  const [status, setStatus] = useState<AutomationStatus | null>(null)
  const [rules, setRules] = useState<AutomationRule[]>([])
  const [logs, setLogs] = useState<AutomationLog[]>([])
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [copied, setCopied] = useState(false)
  const [copiedThreads, setCopiedThreads] = useState(false)

  const [formOpen, setFormOpen] = useState(false)
  const [form, setForm] = useState<AutomationRuleForm>(EMPTY_FORM)

  const [simPlatform, setSimPlatform] = useState<
    "instagram" | "facebook" | "threads"
  >("instagram")
  const [simChannelId, setSimChannelId] = useState("")
  const [simMediaId, setSimMediaId] = useState("")
  const [simName, setSimName] = useState("budi")
  const [simText, setSimText] = useState("Mau dong infonya!")
  const [simNested, setSimNested] = useState(false)
  const [simResult, setSimResult] = useState<AutomationSimResult | null>(null)

  const [logPlatformFilter, setLogPlatformFilter] = useState<
    "all" | "instagram" | "facebook" | "threads"
  >("all")
  const [logSourceFilter, setLogSourceFilter] = useState<
    "all" | "webhook" | "simulator"
  >("all")

  const eligibleChannels = useMemo(
    () =>
      channels.filter(
        (c) =>
          c.platform === "instagram" ||
          c.platform === "facebook" ||
          c.platform === "threads"
      ),
    [channels]
  )

  const ruleChannelOptions = useMemo(
    () =>
      eligibleChannels.filter((c) =>
        platformAllowsChannel(form.platform, c.platform)
      ),
    [eligibleChannels, form.platform]
  )

  const simChannelOptions = useMemo(
    () => eligibleChannels.filter((c) => c.platform === simPlatform),
    [eligibleChannels, simPlatform]
  )

  const longestReplyLineLen = useMemo(() => {
    const lines = form.replyCommentText
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean)
    return lines.reduce((max, l) => Math.max(max, l.length), 0)
  }, [form.replyCommentText])

  const filteredLogs = useMemo(
    () =>
      logs.filter((log) => {
        if (logPlatformFilter !== "all" && log.platform !== logPlatformFilter)
          return false
        if (logSourceFilter !== "all" && log.source !== logSourceFilter)
          return false
        return true
      }),
    [logs, logPlatformFilter, logSourceFilter]
  )

  const refresh = useCallback(async () => {
    setLoading(true)
    setError(null)
    try {
      const next = await loadAutomationsData()
      setStatus(next.status)
      setRules(next.rules)
      setLogs(next.logs)
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Gagal memuat data auto-reply."
      )
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    let cancelled = false
    loadAutomationsData()
      .then((next) => {
        if (cancelled) return
        setStatus(next.status)
        setRules(next.rules)
        setLogs(next.logs)
        setError(null)
      })
      .catch((err) => {
        if (!cancelled) {
          setError(
            err instanceof Error ? err.message : "Gagal memuat data auto-reply."
          )
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [])

  async function handleCopyWebhook() {
    if (!status?.webhookUrl) return
    try {
      await navigator.clipboard.writeText(status.webhookUrl)
      setCopied(true)
      setTimeout(() => setCopied(false), 1800)
    } catch {
      setError("Gagal menyalin URL webhook Meta ke clipboard.")
    }
  }

  async function handleCopyThreadsWebhook() {
    const url = status?.threadsWebhookUrl ?? "/api/threads/webhook"
    try {
      await navigator.clipboard.writeText(url)
      setCopiedThreads(true)
      setTimeout(() => setCopiedThreads(false), 1800)
    } catch {
      setError("Gagal menyalin URL webhook Threads ke clipboard.")
    }
  }

  function openNewRule() {
    setError(null)
    setForm(EMPTY_FORM)
    setFormOpen(true)
  }

  function openEditRule(rule: AutomationRule) {
    setError(null)
    setForm(ruleToForm(rule))
    setFormOpen(true)
  }

  async function handleSaveRule(e: React.FormEvent) {
    e.preventDefault()
    setBusy(true)
    setError(null)
    const isThreadsOnly = form.platform === "threads"
    try {
      await saveAutomationRule(
        {
          name: form.name,
          platform: form.platform,
          channelId: form.channelId,
          targetMediaId: form.targetMediaId,
          keywords: form.keywordsText,
          matchMode: form.matchMode,
          topLevelOnly: form.topLevelOnly,
          replyCommentEnabled: isThreadsOnly ? true : form.replyCommentEnabled,
          replyCommentText: form.replyCommentText,
          dmEnabled: isThreadsOnly ? false : form.dmEnabled,
          dmText: form.dmText,
          dmLinkUrl: form.dmLinkUrl,
          cooldownMinutes: Number(form.cooldownMinutes || 0),
          priority: Number(form.priority || 0),
          enabled: form.enabled,
        },
        form.id
      )
      setFormOpen(false)
      setForm(EMPTY_FORM)
      await refresh()
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Gagal menyimpan aturan."
      )
    } finally {
      setBusy(false)
    }
  }

  async function handleToggleRule(rule: AutomationRule) {
    setBusy(true)
    setError(null)
    try {
      await saveAutomationRule({ enabled: !rule.enabled }, rule.id)
      await refresh()
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Gagal mengubah status aturan."
      )
    } finally {
      setBusy(false)
    }
  }

  async function handleDeleteRule(rule: AutomationRule) {
    if (!window.confirm(`Hapus aturan "${rule.name}"?`)) return
    setBusy(true)
    setError(null)
    try {
      await deleteAutomationRule(rule.id)
      await refresh()
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Gagal menghapus aturan."
      )
    } finally {
      setBusy(false)
    }
  }

  async function handleSimulate(e: React.FormEvent) {
    e.preventDefault()
    setBusy(true)
    setError(null)
    setSimResult(null)
    try {
      const outcome = await simulateAutomation({
        platform: simPlatform,
        channelId: simChannelId,
        mediaId: simMediaId,
        commenterName: simName,
        commentText: simText,
        isNestedReply: simNested,
      })
      setSimResult(outcome)
      await refresh()
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Simulasi komentar gagal."
      )
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="space-y-6">
      {error && (
        <Card className="border-destructive">
          <CardContent className="text-sm text-destructive">
            {error}
          </CardContent>
        </Card>
      )}

      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <Card>
          <CardContent>
            <p className="text-xs text-muted-foreground">Aturan Aktif</p>
            <p className="mt-1 text-2xl font-semibold tabular-nums">
              {status?.stats.rulesActive ?? 0}
              <span className="ml-1 text-sm font-normal text-muted-foreground">
                / {status?.stats.rulesTotal ?? 0}
              </span>
            </p>
          </CardContent>
        </Card>
        <Card>
          <CardContent>
            <p className="text-xs text-muted-foreground">Balasan Komentar</p>
            <p className="mt-1 text-2xl font-semibold tabular-nums">
              {status?.stats.commentReplies ?? 0}
            </p>
          </CardContent>
        </Card>
        <Card>
          <CardContent>
            <p className="text-xs text-muted-foreground">DM / Private Reply</p>
            <p className="mt-1 text-2xl font-semibold tabular-nums">
              {status?.stats.dmSent ?? 0}
            </p>
          </CardContent>
        </Card>
        <Card>
          <CardContent>
            <p className="text-xs text-muted-foreground">Gagal</p>
            <p className="mt-1 text-2xl font-semibold tabular-nums">
              {status?.stats.failed ?? 0}
            </p>
          </CardContent>
        </Card>
      </div>

      <Card>
        <CardHeader className="flex flex-row flex-wrap items-start justify-between gap-3">
          <div className="min-w-0">
            <CardTitle className="flex items-center gap-2 text-base">
              <Bot className="size-4 shrink-0" />
              Status Webhook Meta ({status?.metaGraphVersion ?? "v27.0"}) &amp;
              Threads
            </CardTitle>
            <p className="mt-1 text-xs text-muted-foreground">
              Mode default mengikuti LIVE_PUBLISH_ENABLED dan status koneksi
              channel. Threads hanya mendukung balasan publik (tanpa DM).
            </p>
          </div>
          <div className="flex flex-wrap gap-2">
            <Badge
              variant={status?.livePublishEnabled ? "destructive" : "secondary"}
            >
              {status?.livePublishEnabled ? "Live Aktif" : "Simulasi Aman"}
            </Badge>
            <Button
              variant="outline"
              size="sm"
              title="Muat ulang status webhook, aturan, dan log auto-reply"
              onClick={refresh}
              disabled={loading}
            >
              <RefreshCw
                className={
                  loading ? "size-4 animate-spin motion-reduce:animate-none" : "size-4"
                }
              />
              Muat Ulang Aturan
            </Button>
          </div>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
              <span className="font-medium">Webhook Meta (IG &amp; FB)</span>
              <div className="flex flex-wrap gap-1.5">
                <Badge
                  variant={
                    status?.verifyTokenConfigured ? "default" : "outline"
                  }
                >
                  Verify: {status?.verifyTokenConfigured ? "Siap" : "Belum"}
                </Badge>
                <Badge
                  variant={status?.appSecretConfigured ? "default" : "outline"}
                >
                  App Secret: {status?.appSecretConfigured ? "Siap" : "Belum"}
                </Badge>
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <code className="min-w-0 flex-1 break-all rounded-md border bg-muted/50 px-3 py-2 text-xs">
                {status?.webhookUrl ?? "/api/meta/webhook"}
              </code>
              <Button
                variant="outline"
                size="sm"
                onClick={handleCopyWebhook}
                disabled={!status}
              >
                {copied ? (
                  <Check className="size-4" />
                ) : (
                  <Copy className="size-4" />
                )}
                {copied ? "Tersalin" : "Salin URL"}
              </Button>
            </div>
          </div>

          <div className="space-y-2 border-t pt-3">
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
              <span className="font-medium">
                Webhook Threads (publik saja, tanpa DM)
              </span>
              <div className="flex flex-wrap gap-1.5">
                <Badge
                  variant={
                    status?.threadsVerifyTokenConfigured ? "default" : "outline"
                  }
                >
                  Verify:{" "}
                  {status?.threadsVerifyTokenConfigured ? "Siap" : "Belum"}
                </Badge>
                <Badge
                  variant={
                    status?.threadsAppSecretConfigured ? "default" : "outline"
                  }
                >
                  App Secret:{" "}
                  {status?.threadsAppSecretConfigured ? "Siap" : "Belum"}
                </Badge>
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <code className="min-w-0 flex-1 break-all rounded-md border bg-muted/50 px-3 py-2 text-xs">
                {status?.threadsWebhookUrl ?? "/api/threads/webhook"}
              </code>
              <Button
                variant="outline"
                size="sm"
                onClick={handleCopyThreadsWebhook}
                disabled={!status}
              >
                {copiedThreads ? (
                  <Check className="size-4" />
                ) : (
                  <Copy className="size-4" />
                )}
                {copiedThreads ? "Tersalin" : "Salin URL"}
              </Button>
            </div>
          </div>

          <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground">
            <span>Channel IG/FB live: {status?.liveChannelsCount ?? 0}</span>
            <span>
              Channel Threads live: {status?.threadsLiveChannelsCount ?? 0}
            </span>
            <span>Zona waktu log: {tzLabel}</span>
          </div>
        </CardContent>
      </Card>

      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-base font-semibold">
            Aturan Auto-Reply &amp; DM
          </h2>
          <p className="text-xs text-muted-foreground">
            Template mendukung variabel {"{name}"}, {"{username}"},{" "}
            {"{keyword}"}, dan {"{link}"}.
          </p>
        </div>
        <Button onClick={openNewRule} disabled={busy}>
          <Plus className="size-4" />
          Tambah Aturan
        </Button>
      </div>

      {formOpen && (
        <Card>
          <CardHeader>
            <CardTitle className="text-base">
              {form.id ? "Edit Aturan Auto-Reply" : "Aturan Auto-Reply Baru"}
            </CardTitle>
          </CardHeader>
          <CardContent>
            <form onSubmit={handleSaveRule} className="space-y-4">
              <div className="grid gap-4 md:grid-cols-2">
                <label className="space-y-1.5 text-sm">
                  <span className="font-medium">Nama Aturan</span>
                  <Input
                    required
                    value={form.name}
                    placeholder="Contoh: Info Harga Laptop"
                    onChange={(e) =>
                      setForm((f) => ({ ...f, name: e.target.value }))
                    }
                  />
                </label>
                <label className="space-y-1.5 text-sm">
                  <span className="font-medium">Platform</span>
                  <select
                    className={FIELD_CLASS}
                    value={form.platform}
                    onChange={(e) => {
                      const nextPlatform = e.target.value as AutomationPlatform
                      setForm((f) => {
                        const chOk =
                          !f.channelId ||
                          eligibleChannels.some(
                            (c) =>
                              c.id === f.channelId &&
                              platformAllowsChannel(nextPlatform, c.platform)
                          )
                        return {
                          ...f,
                          platform: nextPlatform,
                          channelId: chOk ? f.channelId : "",
                          replyCommentEnabled:
                            nextPlatform === "threads"
                              ? true
                              : f.replyCommentEnabled,
                          dmEnabled:
                            nextPlatform === "threads" ? false : f.dmEnabled,
                        }
                      })
                    }}
                  >
                    <option value="all">Semua (IG, FB &amp; Threads)</option>
                    <option value="ig_fb">
                      Instagram &amp; Facebook (komentar + DM)
                    </option>
                    <option value="instagram">Instagram</option>
                    <option value="facebook">Facebook Page</option>
                    <option value="threads">
                      Threads (balasan publik saja)
                    </option>
                  </select>
                </label>
                <label className="space-y-1.5 text-sm">
                  <span className="font-medium">
                    Kata Kunci (pisah koma / baris)
                  </span>
                  <Input
                    required
                    value={form.keywordsText}
                    placeholder="mau, info, harga, link"
                    onChange={(e) =>
                      setForm((f) => ({ ...f, keywordsText: e.target.value }))
                    }
                  />
                </label>
                <label className="space-y-1.5 text-sm">
                  <span className="font-medium">Mode Pencocokan</span>
                  <select
                    className={FIELD_CLASS}
                    value={form.matchMode}
                    onChange={(e) =>
                      setForm((f) => ({
                        ...f,
                        matchMode: e.target.value as AutomationMatchMode,
                      }))
                    }
                  >
                    <option value="word">Batas kata (direkomendasikan)</option>
                    <option value="contains">Mengandung teks</option>
                    <option value="exact">Persis</option>
                    <option value="starts_with">Diawali</option>
                  </select>
                </label>
                <label className="space-y-1.5 text-sm">
                  <span className="font-medium">
                    Channel Spesifik (opsional)
                  </span>
                  <select
                    className={FIELD_CLASS}
                    value={form.channelId}
                    onChange={(e) =>
                      setForm((f) => ({ ...f, channelId: e.target.value }))
                    }
                  >
                    <option value="">Semua channel cocok</option>
                    {ruleChannelOptions.map((ch) => (
                      <option key={ch.id} value={ch.id}>
                        {ch.name} ({ch.platform.toUpperCase()})
                      </option>
                    ))}
                  </select>
                </label>
                <label className="space-y-1.5 text-sm">
                  <span className="font-medium">
                    Target Post/Media ID (opsional)
                  </span>
                  <Input
                    value={form.targetMediaId}
                    placeholder="Kosongkan untuk semua postingan"
                    onChange={(e) =>
                      setForm((f) => ({ ...f, targetMediaId: e.target.value }))
                    }
                  />
                </label>
              </div>

              <div className="grid gap-4 md:grid-cols-2">
                <div className="space-y-2 rounded-lg border p-3">
                  <label className="flex items-center gap-2 text-sm font-medium">
                    <input
                      type="checkbox"
                      checked={
                        form.platform === "threads"
                          ? true
                          : form.replyCommentEnabled
                      }
                      disabled={form.platform === "threads"}
                      onChange={(e) =>
                        setForm((f) => ({
                          ...f,
                          replyCommentEnabled: e.target.checked,
                        }))
                      }
                    />
                    Balas Komentar Publik
                  </label>
                  <textarea
                    rows={3}
                    className={FIELD_CLASS}
                    disabled={
                      form.platform !== "threads" && !form.replyCommentEnabled
                    }
                    value={form.replyCommentText}
                    placeholder="Satu baris per variasi balasan acak..."
                    onChange={(e) =>
                      setForm((f) => ({
                        ...f,
                        replyCommentText: e.target.value,
                      }))
                    }
                  />
                  {(form.platform === "threads" || form.platform === "all") && (
                    <p
                      className={
                        longestReplyLineLen > 500
                          ? "text-xs text-destructive"
                          : "text-xs text-muted-foreground"
                      }
                    >
                      Batas balasan Threads: {longestReplyLineLen} / 500
                      karakter pada baris terpanjang.
                    </p>
                  )}
                </div>

                <div className="space-y-2 rounded-lg border p-3">
                  <label className="flex items-center gap-2 text-sm font-medium">
                    <input
                      type="checkbox"
                      checked={
                        form.platform === "threads" ? false : form.dmEnabled
                      }
                      disabled={form.platform === "threads"}
                      onChange={(e) =>
                        setForm((f) => ({ ...f, dmEnabled: e.target.checked }))
                      }
                    />
                    Kirim DM / Private Reply
                  </label>
                  {form.platform === "threads" && (
                    <p className="text-xs text-muted-foreground">
                      Threads belum mendukung Auto-DM / Private Reply API.
                      Aturan ini hanya membalas komentar publik.
                    </p>
                  )}
                  <textarea
                    rows={3}
                    className={FIELD_CLASS}
                    disabled={form.platform === "threads" || !form.dmEnabled}
                    value={form.dmText}
                    placeholder="Pesan DM dengan {name}, {keyword}, {link}"
                    onChange={(e) =>
                      setForm((f) => ({ ...f, dmText: e.target.value }))
                    }
                  />
                  <Input
                    disabled={form.platform === "threads" || !form.dmEnabled}
                    value={form.dmLinkUrl}
                    placeholder="https://... (opsional)"
                    onChange={(e) =>
                      setForm((f) => ({ ...f, dmLinkUrl: e.target.value }))
                    }
                  />
                </div>
              </div>

              <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
                <label className="space-y-1.5 text-sm">
                  <span className="font-medium">Cooldown (menit)</span>
                  <Input
                    type="number"
                    min={0}
                    max={10080}
                    value={form.cooldownMinutes}
                    onChange={(e) =>
                      setForm((f) => ({
                        ...f,
                        cooldownMinutes: e.target.value,
                      }))
                    }
                  />
                </label>
                <label className="space-y-1.5 text-sm">
                  <span className="font-medium">Prioritas</span>
                  <Input
                    type="number"
                    min={-100}
                    max={100}
                    value={form.priority}
                    onChange={(e) =>
                      setForm((f) => ({ ...f, priority: e.target.value }))
                    }
                  />
                </label>
                <label className="flex items-center gap-2 self-end pb-2 text-sm">
                  <input
                    type="checkbox"
                    checked={form.topLevelOnly}
                    onChange={(e) =>
                      setForm((f) => ({ ...f, topLevelOnly: e.target.checked }))
                    }
                  />
                  Hanya komentar utama
                </label>
                <label className="flex items-center gap-2 self-end pb-2 text-sm">
                  <input
                    type="checkbox"
                    checked={form.enabled}
                    onChange={(e) =>
                      setForm((f) => ({ ...f, enabled: e.target.checked }))
                    }
                  />
                  Aturan aktif
                </label>
              </div>

              <div className="flex flex-wrap gap-2">
                <Button type="submit" disabled={busy}>
                  Simpan Aturan
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => {
                    setFormOpen(false)
                    setForm(EMPTY_FORM)
                  }}
                >
                  Batal
                </Button>
              </div>
            </form>
          </CardContent>
        </Card>
      )}

      {rules.length === 0 && !loading ? (
        <Card>
          <CardContent className="py-10 text-center text-sm text-muted-foreground">
            Belum ada aturan auto-reply. Buat aturan pertama untuk membalas
            komentar dan mengirim DM otomatis.
          </CardContent>
        </Card>
      ) : (
        <div className="grid gap-4 md:grid-cols-2">
          {rules.map((rule) => (
            <Card key={rule.id}>
              <CardHeader className="flex flex-row flex-wrap items-start justify-between gap-2">
                <div className="min-w-0">
                  <CardTitle className="break-words text-base">
                    {rule.name}
                  </CardTitle>
                  <p className="mt-1 text-xs text-muted-foreground">
                    {PLATFORM_LABELS[rule.platform] ??
                      rule.platform.toUpperCase()}{" "}
                    ·{" "}
                    {MATCH_LABELS[rule.matchMode]} · Cooldown{" "}
                    {rule.cooldownMinutes}m · Hit {rule.hitCount}
                  </p>
                </div>
                <Badge variant={rule.enabled ? "default" : "secondary"}>
                  {rule.enabled ? "Aktif" : "Nonaktif"}
                </Badge>
              </CardHeader>
              <CardContent className="space-y-3">
                <div className="flex flex-wrap gap-1.5">
                  {rule.keywords.map((kw) => (
                    <Badge key={kw} variant="outline">
                      {kw}
                    </Badge>
                  ))}
                </div>
                <div className="space-y-1 text-xs text-muted-foreground">
                  <p>
                    <span className="font-medium text-foreground">
                      Balas Komentar:
                    </span>{" "}
                    {rule.replyCommentEnabled ? "Aktif" : "Nonaktif"}
                  </p>
                  <p>
                    <span className="font-medium text-foreground">
                      Kirim DM:
                    </span>{" "}
                    {rule.platform === "threads"
                      ? "Tidak didukung (Threads)"
                      : rule.dmEnabled
                        ? rule.platform === "all"
                          ? "Aktif (IG/FB; skip di Threads)"
                          : "Aktif"
                        : "Nonaktif"}
                  </p>
                </div>
                <div className="flex flex-wrap items-center justify-between gap-2 border-t pt-3">
                  <div className="flex gap-1">
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={() => openEditRule(rule)}
                      disabled={busy}
                    >
                      <Pencil className="size-3.5" />
                      Edit
                    </Button>
                    <Button
                      size="sm"
                      variant="ghost"
                      className="text-destructive hover:text-destructive"
                      onClick={() => void handleDeleteRule(rule)}
                      disabled={busy}
                    >
                      <Trash2 className="size-3.5" />
                      Hapus
                    </Button>
                  </div>
                  <label className="flex items-center gap-2 text-xs">
                    <input
                      type="checkbox"
                      checked={rule.enabled}
                      disabled={busy}
                      onChange={() => void handleToggleRule(rule)}
                    />
                    Aktif
                  </label>
                </div>
              </CardContent>
            </Card>
          ))}
        </div>
      )}

      <Card>
        <CardHeader>
          <CardTitle className="text-base">
            Simulator Komentar (Dry-Run Aman)
          </CardTitle>
        </CardHeader>
        <CardContent className="space-y-4">
          <form
            onSubmit={handleSimulate}
            className="grid gap-3 md:grid-cols-2 lg:grid-cols-4"
          >
            <select
              className={FIELD_CLASS}
              value={simPlatform}
              onChange={(e) => {
                const next = e.target.value as
                  | "instagram"
                  | "facebook"
                  | "threads"
                setSimPlatform(next)
                if (
                  simChannelId &&
                  !eligibleChannels.some(
                    (c) => c.id === simChannelId && c.platform === next
                  )
                ) {
                  setSimChannelId("")
                }
              }}
            >
              <option value="instagram">Instagram</option>
              <option value="facebook">Facebook Page</option>
              <option value="threads">Threads (publik saja)</option>
            </select>
            <select
              className={FIELD_CLASS}
              value={simChannelId}
              onChange={(e) => setSimChannelId(e.target.value)}
            >
              <option value="">Channel otomatis</option>
              {simChannelOptions.map((ch) => (
                <option key={ch.id} value={ch.id}>
                  {ch.name}
                </option>
              ))}
            </select>
            <Input
              value={simName}
              placeholder="Nama / username"
              onChange={(e) => setSimName(e.target.value)}
            />
            <Input
              value={simMediaId}
              placeholder="Media/Post ID (opsional)"
              onChange={(e) => setSimMediaId(e.target.value)}
            />
            <Input
              className="md:col-span-2 lg:col-span-3"
              required
              value={simText}
              placeholder="Tulis contoh komentar masuk..."
              onChange={(e) => setSimText(e.target.value)}
            />
            <div className="flex flex-wrap items-center justify-between gap-2">
              <label className="flex items-center gap-2 text-xs text-muted-foreground">
                <input
                  type="checkbox"
                  checked={simNested}
                  onChange={(e) => setSimNested(e.target.checked)}
                />
                Balasan bertingkat
              </label>
              <Button type="submit" size="sm" disabled={busy}>
                <Play className="size-3.5" />
                Uji
              </Button>
            </div>
          </form>

          {simPlatform === "threads" && (
            <p className="text-xs text-muted-foreground">
              Mode simulasi Threads hanya menguji balasan publik; Auto-DM akan
              otomatis di-skip.
            </p>
          )}

          {simResult && (
            <div className="space-y-2 rounded-lg border bg-muted/50 p-3 text-sm">
              <div className="flex flex-wrap items-center gap-2">
                <Badge
                  variant={
                    simResult.status === "matched" ? "default" : "secondary"
                  }
                >
                  {SIM_STATUS_LABELS[simResult.status] ?? simResult.status}
                </Badge>
                {simResult.matchedKeyword && (
                  <span className="text-xs text-muted-foreground">
                    Kata kunci cocok:{" "}
                    <strong className="text-foreground">
                      {simResult.matchedKeyword}
                    </strong>
                  </span>
                )}
              </div>
              {simResult.reason && (
                <p className="text-xs text-muted-foreground">
                  {simResult.reason}
                </p>
              )}
              {simResult.log?.commentReplyText && (
                <p className="break-words text-xs">
                  <strong>Balasan komentar:</strong>{" "}
                  {simResult.log.commentReplyText}
                </p>
              )}
              {simResult.log?.dmText && (
                <p className="whitespace-pre-line break-words text-xs">
                  <strong>Pesan DM:</strong> {simResult.log.dmText}
                </p>
              )}
            </div>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-3">
          <CardTitle className="text-base">Log Aktivitas Auto-Reply</CardTitle>
          <div className="flex flex-wrap gap-2">
            <select
              className="rounded-md border border-input bg-background px-2.5 py-1.5 text-xs text-foreground outline-none focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/50"
              value={logPlatformFilter}
              onChange={(e) =>
                setLogPlatformFilter(
                  e.target.value as
                    | "all"
                    | "instagram"
                    | "facebook"
                    | "threads"
                )
              }
            >
              <option value="all">Semua platform</option>
              <option value="instagram">Instagram</option>
              <option value="facebook">Facebook</option>
              <option value="threads">Threads</option>
            </select>
            <select
              className="rounded-md border border-input bg-background px-2.5 py-1.5 text-xs text-foreground outline-none focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/50"
              value={logSourceFilter}
              onChange={(e) =>
                setLogSourceFilter(
                  e.target.value as "all" | "webhook" | "simulator"
                )
              }
            >
              <option value="all">Semua sumber</option>
              <option value="webhook">Webhook</option>
              <option value="simulator">Simulator</option>
            </select>
          </div>
        </CardHeader>
        <CardContent className="space-y-3">
          {filteredLogs.length === 0 ? (
            <p className="py-6 text-center text-sm text-muted-foreground">
              Belum ada log aktivitas yang cocok dengan filter.
            </p>
          ) : (
            filteredLogs.map((log) => (
              <div
                key={log.id}
                className="space-y-1.5 rounded-lg border p-3 text-xs"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <Badge variant="outline">{log.platform.toUpperCase()}</Badge>
                    <Badge variant="secondary">
                      {LOG_SOURCE_LABELS[log.source] ?? log.source}
                    </Badge>
                    <Badge variant={statusBadgeVariant(log.commentReplyStatus)}>
                      Komentar:{" "}
                      {LOG_STATUS_LABELS[log.commentReplyStatus] ??
                        log.commentReplyStatus}
                    </Badge>
                    <Badge variant={statusBadgeVariant(log.dmStatus)}>
                      DM: {LOG_STATUS_LABELS[log.dmStatus] ?? log.dmStatus}
                    </Badge>
                  </div>
                  <span className="text-muted-foreground">
                    {formatDateTime(log.createdAt)}
                  </span>
                </div>
                <p className="break-words">
                  <span className="font-medium">
                    {log.commenterName || log.commenterId || "Pengguna"}:
                  </span>{" "}
                  {log.commentText}
                </p>
                <p className="text-muted-foreground">
                  Aturan: {log.ruleName || "-"} · Kata kunci:{" "}
                  {log.matchedKeyword || "-"} · Mode:{" "}
                  {LOG_MODE_LABELS[log.mode] ?? log.mode}
                </p>
                {(log.commentReplyError || log.dmError) && (
                  <p className="break-words text-destructive">
                    {log.commentReplyError &&
                      `Gagal komentar: ${log.commentReplyError} `}
                    {log.dmError && `Gagal DM: ${log.dmError}`}
                  </p>
                )}
              </div>
            ))
          )}
        </CardContent>
      </Card>
    </div>
  )
}
