import { useState } from "react"
import {
  Activity,
  Bot,
  CalendarDays,
  FileText,
  Image,
  Images,
  Layers3,
  MessageSquare,
  Play,
  Plus,
  Radio,
  RefreshCw,
} from "lucide-react"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card"
import { Input } from "@/components/ui/input"
import { DAYS, formatIsoLocal } from "@/lib/date"
import { canSyncMetaTarget, isAutoSyncedNote } from "@/lib/metrics"
import type {
  Analytics,
  AuditLog,
  CalendarCell,
  CalendarMode,
  Channel,
  ImportBundle,
  MediaAsset,
  MetaAccount,
  Platform,
  Post,
  QueueStatus,
  ScheduledLocal,
  Target,
} from "@/lib/types"

export const navItems = [
  { view: "calendar", label: "Kalender", icon: CalendarDays },
  { view: "queue", label: "Antrean & Draft", icon: Layers3 },
  { view: "media", label: "Pustaka Media", icon: Image },
  { view: "templates", label: "Template & Link", icon: FileText },
  { view: "accounts", label: "Akun & Integrasi", icon: Radio },
  { view: "analytics", label: "Aktivitas & Metrik", icon: Activity },
  { view: "automations", label: "Auto-Reply & DM", icon: Bot },
  { view: "assistant", label: "Asisten AI", icon: MessageSquare },
  { view: "carousel", label: "Carousel AI", icon: Images },
] as const

const PUBLISH_MODE_LABELS: Record<string, string> = {
  dry_run: "Simulasi",
  webhook: "Webhook",
  live: "Live",
}

export function ImporterBoard({
  baseDir,
  bundles,
  busy,
  onScan,
  onLoad,
}: {
  baseDir: string
  bundles: ImportBundle[]
  busy: boolean
  onScan: () => void
  onLoad: (bundle: ImportBundle) => void
}) {
  return (
    <div className="space-y-4">
      <Card>
        <CardContent className="flex flex-wrap items-center justify-between gap-4">
          <div>
            <p className="font-medium">Folder Siap Upload</p>
            <p className="mt-1 text-xs text-muted-foreground">
              {baseDir ? `Sumber: ${baseDir}` : "Belum dipindai"}
            </p>
          </div>
          <Button onClick={onScan} disabled={busy}>
            <RefreshCw
              className={
                busy ? "size-4 animate-spin motion-reduce:animate-none" : "size-4"
              }
            />
            {busy ? "Memindai…" : "Scan Ulang"}
          </Button>
        </CardContent>
      </Card>
      {bundles.length === 0 ? (
        <Card>
          <CardContent className="py-12 text-center text-sm text-muted-foreground">
            <p className="font-medium text-foreground">
              Belum ada folder “Siap Upload”.
            </p>
            <p className="mt-1">
              Scan folder importer untuk menemukan paket konten lokal.
            </p>
          </CardContent>
        </Card>
      ) : (
        <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
          {bundles.map((bundle) => (
            <Card key={bundle.relFolder}>
              <CardHeader>
                <CardTitle className="text-base">
                  {bundle.episodeName}
                </CardTitle>
              </CardHeader>
              <CardContent className="space-y-3">
                <p className="font-mono text-xs text-muted-foreground">
                  {bundle.relFolder}
                </p>
                <div className="flex gap-2 text-xs text-muted-foreground">
                  <Badge variant="secondary">{bundle.mediaCount} media</Badge>
                  <Badge variant="outline">
                    Caption {bundle.hasCaption ? "ada" : "tidak ada"}
                  </Badge>
                </div>
                {bundle.captionPreview && (
                  <p className="line-clamp-4 text-sm whitespace-pre-line text-muted-foreground">
                    {bundle.captionPreview}…
                  </p>
                )}
                <Button
                  className="w-full"
                  onClick={() => onLoad(bundle)}
                  disabled={busy}
                >
                  Muat ke Draft
                </Button>
              </CardContent>
            </Card>
          ))}
        </div>
      )}
    </div>
  )
}

export function AnalyticsBoard({
  analytics,
  logs,
  tzLabel,
  syncBusy,
  syncNotice,
  syncError,
  onSyncAll,
}: {
  analytics: Analytics | null
  logs: AuditLog[]
  tzLabel: string
  syncBusy: boolean
  syncNotice: string | null
  syncError: string | null
  onSyncAll: () => void
}) {
  const summary = analytics ?? {
    byStatus: {},
    byPlatform: [],
    next7Days: [],
    totalViews: 0,
    overallEngagementRate: null,
  }
  const maxDay = Math.max(1, ...summary.next7Days.map((day) => day.count))
  const number = (value: number) => value.toLocaleString("id-ID")
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-xs text-muted-foreground">
          Gunakan Refresh di atas untuk memuat ulang data lokal, atau sinkronkan
          tayangan &amp; interaksi terbaru dari Meta Insights.
        </p>
        <Button variant="outline" onClick={onSyncAll} disabled={syncBusy}>
          <RefreshCw
            className={`size-4 ${syncBusy ? "animate-spin motion-reduce:animate-none" : ""}`}
          />
          {syncBusy ? "Menyinkronkan…" : "Sync Semua Metrik"}
        </Button>
      </div>
      {syncNotice && (
        <p
          className="rounded-md border bg-muted/40 px-3 py-2 text-sm text-foreground"
          role="status"
        >
          {syncNotice}
        </p>
      )}
      {syncError && (
        <p
          className="rounded-md border border-destructive/30 bg-destructive/10 px-3 py-2 text-sm text-destructive"
          role="alert"
        >
          {syncError}
        </p>
      )}
      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <MetricCard
          label="Terjadwal"
          value={number(summary.byStatus.scheduled ?? 0)}
          note={`Menunggu waktu ${tzLabel}`}
        />
        <MetricCard
          label="Terbit"
          value={number(summary.byStatus.published ?? 0)}
          note={`${number(summary.byStatus.simulated ?? 0)} simulasi · ${number(summary.byStatus.forwarded ?? 0)} webhook`}
        />
        <MetricCard
          label="Total Tayangan"
          value={number(summary.totalViews)}
          note="Auto-sync Meta & input manual"
        />
        <MetricCard
          label="Engagement Rate"
          value={
            summary.overallEngagementRate === null
              ? "—"
              : `${summary.overallEngagementRate}%`
          }
          note={
            summary.totalViews > 0
              ? "Interaksi / Tayangan"
              : "Isi metrik post terbit"
          }
        />
      </div>
      <div className="grid gap-4 xl:grid-cols-[1.2fr_1fr]">
        <Card>
          <CardHeader>
            <CardTitle>Distribusi per Platform</CardTitle>
          </CardHeader>
          <CardContent>
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead className="border-b text-left text-xs text-muted-foreground">
                  <tr>
                    <th className="px-2 py-2">Platform</th>
                    <th className="px-2 py-2 text-right">Draft</th>
                    <th className="px-2 py-2 text-right">Jadwal</th>
                    <th className="px-2 py-2 text-right">Terbit</th>
                    <th className="px-2 py-2 text-right">Tayangan</th>
                    <th className="px-2 py-2 text-right">ER</th>
                  </tr>
                </thead>
                <tbody>
                  {summary.byPlatform.length ? (
                    summary.byPlatform.map((row) => (
                      <tr key={row.platform} className="border-b last:border-0">
                        <td className="px-2 py-3 font-medium">
                          <span
                            className="mr-2 inline-block size-2 rounded-full"
                            style={{ backgroundColor: row.color }}
                          />
                          {row.label}
                        </td>
                        <td className="px-2 py-3 text-right tabular-nums">
                          {row.draft}
                        </td>
                        <td className="px-2 py-3 text-right tabular-nums">
                          {row.scheduled}
                        </td>
                        <td className="px-2 py-3 text-right tabular-nums">
                          {row.published}
                        </td>
                        <td className="px-2 py-3 text-right tabular-nums">
                          {number(row.views)}
                        </td>
                        <td className="px-2 py-3 text-right tabular-nums">
                          {row.engagementRate === null
                            ? "—"
                            : `${row.engagementRate}%`}
                        </td>
                      </tr>
                    ))
                  ) : (
                    <tr>
                      <td
                        colSpan={6}
                        className="px-2 py-6 text-center text-muted-foreground"
                      >
                        Belum ada data platform.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </CardContent>
        </Card>
        <Card>
          <CardHeader>
            <CardTitle>Cakupan Jadwal 7 Hari ({tzLabel})</CardTitle>
          </CardHeader>
          <CardContent>
            <div className="flex h-56 items-end gap-2">
              {summary.next7Days.map((day) => (
                <div
                  key={day.dateKey}
                  className="flex h-full flex-1 flex-col items-center justify-end gap-2"
                >
                  <span className="font-mono text-xs font-semibold tabular-nums">
                    {day.count}
                  </span>
                  <div
                    className="w-full rounded-t-md bg-primary/80"
                    style={{
                      height: `${Math.max(day.count ? 8 : 2, (day.count / maxDay) * 150)}px`,
                    }}
                  />
                  <span className="font-mono text-[10px] text-muted-foreground">
                    {day.label}
                  </span>
                </div>
              ))}
            </div>
          </CardContent>
        </Card>
      </div>
      <Card>
        <CardHeader>
          <CardTitle>Log Audit Publikasi Terbaru</CardTitle>
        </CardHeader>
        <CardContent>
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="border-b text-left text-xs text-muted-foreground">
                <tr>
                  <th className="px-2 py-2">Waktu ({tzLabel})</th>
                  <th className="px-2 py-2">Platform</th>
                  <th className="px-2 py-2">Mode</th>
                  <th className="px-2 py-2">Hash</th>
                  <th className="px-2 py-2">Catatan</th>
                </tr>
              </thead>
              <tbody>
                {logs.length ? (
                  logs.map((log) => (
                    <tr key={log.id} className="border-b last:border-0">
                      <td className="px-2 py-3 font-mono text-xs whitespace-nowrap">
                        {log.createdLocal
                          ? `${log.createdLocal.dateKey} ${log.createdLocal.timeKey}`
                          : log.createdAt}
                      </td>
                      <td className="px-2 py-3">{log.platform}</td>
                      <td className="px-2 py-3">
                        <Badge
                          variant={
                            log.status === "published"
                              ? "secondary"
                              : "destructive"
                          }
                        >
                          {PUBLISH_MODE_LABELS[log.mode] ?? log.mode}
                        </Badge>
                      </td>
                      <td className="px-2 py-3 font-mono text-xs text-muted-foreground">
                        {log.payloadHash || "—"}
                      </td>
                      <td className="px-2 py-3">{log.message}</td>
                    </tr>
                  ))
                ) : (
                  <tr>
                    <td
                      colSpan={5}
                      className="px-2 py-6 text-center text-muted-foreground"
                    >
                      Belum ada log eksekusi.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </CardContent>
      </Card>
    </div>
  )
}

export function MetricCard({
  label,
  value,
  note,
}: {
  label: string
  value: string
  note: string
}) {
  return (
    <Card>
      <CardContent>
        <p className="text-xs font-medium text-muted-foreground">
          {label}
        </p>
        <p className="mt-2 text-3xl font-semibold tracking-tight tabular-nums">
          {value}
        </p>
        <p className="mt-2 text-xs text-muted-foreground">{note}</p>
      </CardContent>
    </Card>
  )
}

export function AccountsBoard({
  channels,
  livePublishEnabled,
  meta,
  runtime,
  metaAccounts,
  busy,
  onRefreshMeta,
  onToggle,
  onDisconnect,
  onConnect,
  onAdd,
  onEdit,
  onDelete,
  onDeleteSlot,
}: {
  channels: Channel[]
  livePublishEnabled: boolean
  meta: Record<string, { ready: boolean; callback: string }>
  runtime?: {
    metaGraphVersion?: string
    publicBaseUrlConfigured?: boolean
    webhookSecretConfigured?: boolean
  }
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
  const platformLabel = (platform: string) =>
    platform === "facebook" ? "Facebook Page & Instagram" : "Threads"
  return (
    <div className="space-y-4">
      <Card>
        <CardHeader>
          <CardTitle>Integrasi Meta</CardTitle>
        </CardHeader>
        <CardContent className="space-y-4">
          <p className="text-sm text-muted-foreground">
            Token OAuth disimpan terenkripsi di server. Hubungkan akun Meta
            untuk publikasi live.
          </p>
          <div className="grid gap-3 md:grid-cols-2">
            {(["facebook", "threads"] as const).map((provider) => {
              const app = meta[provider]
              return (
                <div key={provider} className="rounded-lg border p-4">
                  <p className="font-medium">{platformLabel(provider)}</p>
                  <p className="mt-1 text-xs text-muted-foreground">
                    {app?.ready
                      ? "Aplikasi siap dihubungkan."
                      : "App ID, App Secret, dan vault key belum lengkap."}
                  </p>
                  {app?.ready ? (
                    <a
                      className="mt-3 inline-flex h-9 items-center rounded-md bg-primary px-3 text-sm font-medium text-primary-foreground"
                      href={`/auth/meta/${provider}/start`}
                    >
                      Hubungkan lewat{" "}
                      {provider === "facebook" ? "Facebook" : "Threads"}
                    </a>
                  ) : (
                    <code className="mt-3 block rounded bg-muted p-2 text-xs break-all">
                      {app?.callback ?? `/auth/meta/${provider}/callback`}
                    </code>
                  )}
                </div>
              )
            })}
          </div>
          {metaAccounts.length > 0 && (
            <div className="rounded-lg border bg-muted/30 p-4">
              <div className="flex items-center justify-between gap-3">
                <p className="font-medium">Akun ditemukan</p>
                <Button
                  size="sm"
                  variant="outline"
                  onClick={onRefreshMeta}
                  disabled={busy}
                >
                  Muat Ulang Akun Meta
                </Button>
              </div>
              <div className="mt-3 grid gap-2">
                {metaAccounts.map((account) => (
                  <div
                    key={`${account.platform}:${account.id}`}
                    className="flex flex-wrap items-center justify-between gap-3 rounded-md border bg-background px-3 py-2"
                  >
                    <span className="text-sm">
                      {account.platform} · {account.name}
                    </span>
                    <Button
                      size="sm"
                      onClick={() => onConnect(account)}
                      disabled={busy}
                    >
                      Aktifkan channel live
                    </Button>
                  </div>
                ))}
              </div>
            </div>
          )}
          <div className="flex flex-wrap gap-2 text-xs text-muted-foreground">
            <span className="rounded-full border px-2 py-1">
              Graph: {runtime?.metaGraphVersion ?? "v27.0"}
            </span>
            <span className="rounded-full border px-2 py-1">
              Media publik:{" "}
              {runtime?.publicBaseUrlConfigured ? "siap" : "belum diatur"}
            </span>
            <span className="rounded-full border px-2 py-1">
              Webhook secret:{" "}
              {runtime?.webhookSecretConfigured ? "aktif" : "kosong"}
            </span>
          </div>
        </CardContent>
      </Card>
      <div className="flex justify-end">
        <Button onClick={onAdd}>
          <Plus className="size-4" />
          Tambah Channel
        </Button>
      </div>
      <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
        {channels.map((channel) => {
          const isLiveMisconfigured =
            livePublishEnabled &&
            channel.connectionMode === "live" &&
            channel.effectiveMode === "dry_run"
          const displayMode = isLiveMisconfigured
            ? "blocked"
            : channel.effectiveMode
          return (
          <Card key={channel.id}>
            <CardHeader className="flex flex-row items-start justify-between gap-2 space-y-0">
              <div>
                <CardTitle className="text-base">{channel.name}</CardTitle>
                <p className="mt-1 text-xs text-muted-foreground">
                  {channel.handle || channel.platformLabel} ·{" "}
                  {channel.brandGroup || "Utama"}
                </p>
              </div>
              <Badge
                variant={
                  displayMode === "blocked"
                    ? "destructive"
                    : displayMode === "dry_run"
                      ? "secondary"
                      : "default"
                }
              >
                {displayMode === "dry_run"
                  ? "Simulasi Aman"
                  : displayMode === "live"
                    ? "Live"
                    : displayMode === "webhook"
                      ? "Webhook"
                      : displayMode === "blocked"
                        ? "Terblokir"
                        : displayMode}
              </Badge>
            </CardHeader>
            <CardContent className="space-y-4">
              <div className="grid grid-cols-3 gap-2 text-center">
                <div className="rounded-md bg-muted/50 p-2">
                  <p className="font-semibold tabular-nums">
                    {channel.counts?.draft ?? 0}
                  </p>
                  <p className="text-[11px] text-muted-foreground">Draft</p>
                </div>
                <div className="rounded-md bg-muted/50 p-2">
                  <p className="font-semibold tabular-nums">
                    {channel.counts?.scheduled ?? 0}
                  </p>
                  <p className="text-[11px] text-muted-foreground">Terjadwal</p>
                </div>
                <div className="rounded-md bg-muted/50 p-2">
                  <p className="font-semibold tabular-nums">
                    {channel.counts?.published ?? 0}
                  </p>
                  <p className="text-[11px] text-muted-foreground">Terbit</p>
                </div>
              </div>
              <p className="text-xs text-muted-foreground">
                <span className="font-medium text-foreground">Status API:</span>{" "}
                {channel.effectiveReason ?? "Tidak ada keterangan"}
              </p>
              {channel.defaultFirstComment?.trim() && (
                <p className="line-clamp-2 rounded-md bg-muted/40 px-2.5 py-2 text-xs text-muted-foreground">
                  <span className="font-medium text-foreground">
                    Komentar default:
                  </span>{" "}
                  {channel.defaultFirstComment}
                </p>
              )}
              <div className="flex flex-wrap gap-1.5">
                {(channel.slots ?? []).map((slot) => (
                  <span
                    key={slot.id}
                    className="inline-flex items-center gap-1 rounded-full border px-2 py-1 text-xs"
                  >
                    {
                      ["Min", "Sen", "Sel", "Rab", "Kam", "Jum", "Sab"][
                        slot.dayOfWeek
                      ]
                    }{" "}
                    {slot.timeHhmm}
                    <button
                      type="button"
                      className="text-destructive"
                      aria-label={`Hapus slot ${slot.timeHhmm}`}
                      onClick={() => onDeleteSlot(slot.id)}
                      disabled={busy}
                    >
                      ×
                    </button>
                  </span>
                ))}
                {!(channel.slots ?? []).length && (
                  <span className="text-xs text-muted-foreground">
                    Belum ada slot mingguan.
                  </span>
                )}
              </div>
              <div className="flex flex-wrap items-center justify-between gap-2 border-t pt-3">
                <div className="flex gap-1">
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => onEdit(channel)}
                    disabled={busy}
                  >
                    Atur
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    className="text-destructive hover:text-destructive"
                    onClick={() => onDelete(channel)}
                    disabled={busy}
                  >
                    Hapus
                  </Button>
                </div>
                <label className="flex items-center gap-2 text-sm">
                  <input
                    type="checkbox"
                    checked={channel.active}
                    disabled={busy}
                    onChange={() => onToggle(channel)}
                  />
                  Channel aktif
                </label>
                {channel.envTokenKey === "META_OAUTH" &&
                  channel.tokenConfigured && (
                    <Button
                      size="sm"
                      variant="ghost"
                      className="text-destructive hover:text-destructive"
                      onClick={() => onDisconnect(channel.id)}
                      disabled={busy}
                    >
                      Putuskan Meta
                    </Button>
                  )}
              </div>
            </CardContent>
          </Card>
          )
        })}
      </div>
    </div>
  )
}

function formatBytes(bytes: number) {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

export function MediaBoard({
  media,
  search,
  kindFilter,
  busy,
  onSearch,
  onKindFilter,
  onUpload,
  onUse,
  onDelete,
}: {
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
  return (
    <div className="space-y-4">
      <Card>
        <CardContent className="flex flex-wrap items-center gap-3">
          <Input
            className="max-w-sm"
            type="search"
            placeholder="Cari nama file atau alt text..."
            value={search}
            onChange={(event) => onSearch(event.target.value)}
          />
          <select
            className="h-9 rounded-md border border-input bg-background px-3 text-sm text-foreground outline-none focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/50"
            value={kindFilter}
            onChange={(event) =>
              onKindFilter(event.target.value as "all" | "image" | "video")
            }
          >
            <option value="all">Semua tipe</option>
            <option value="image">Gambar</option>
            <option value="video">Video</option>
          </select>
          <label
            className={`ml-auto inline-flex h-9 cursor-pointer items-center gap-2 rounded-md bg-primary px-4 text-sm font-medium text-primary-foreground ${busy ? "pointer-events-none opacity-50" : ""}`}
          >
            <Plus className="size-4" />
            Unggah Media
            <input
              className="sr-only"
              type="file"
              multiple
              accept="image/png,image/jpeg,image/webp,image/gif,video/mp4,video/quicktime"
              disabled={busy}
              onChange={(event) => {
                if (event.target.files) onUpload(event.target.files)
                event.target.value = ""
              }}
            />
          </label>
        </CardContent>
      </Card>
      {media.length === 0 ? (
        <Card>
          <CardContent className="py-12 text-center text-sm text-muted-foreground">
            <p className="font-medium text-foreground">
              Pustaka media masih kosong.
            </p>
            <p className="mt-1">
              Unggah gambar atau video untuk dipakai di Composer.
            </p>
          </CardContent>
        </Card>
      ) : (
        <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
          {media.map((asset, index) => (
            <Card key={asset.id} className="overflow-hidden">
              <div className="aspect-video bg-muted">
                {asset.mediaKind === "image" ? (
                  <img
                    className="size-full object-cover"
                    src={asset.url}
                    alt={asset.altText || asset.originalName}
                    loading={index === 0 ? "eager" : "lazy"}
                    fetchPriority={index === 0 ? "high" : undefined}
                  />
                ) : (
                  <video
                    className="size-full object-cover"
                    src={asset.url}
                    poster={asset.thumbnailUrl ?? undefined}
                    muted
                    controls
                    preload="metadata"
                  />
                )}
              </div>
              <CardContent className="space-y-2 p-4">
                <p className="truncate font-medium" title={asset.originalName}>
                  {asset.originalName}
                </p>
                <p className="text-xs text-muted-foreground">
                  {asset.width && asset.height
                    ? `${asset.width}×${asset.height}`
                    : asset.mediaKind.toUpperCase()}{" "}
                  · {formatBytes(asset.sizeBytes)}
                  {asset.durationSec ? ` · ${asset.durationSec}s` : ""}
                </p>
                <p className="text-xs text-muted-foreground">
                  Dipakai: {asset.usageCount} post
                </p>
                <div className="flex gap-1">
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => onUse(asset)}
                    disabled={busy}
                  >
                    Pakai di Post
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    className="text-destructive hover:text-destructive"
                    onClick={() => onDelete(asset)}
                    disabled={busy}
                  >
                    Hapus
                  </Button>
                </div>
              </CardContent>
            </Card>
          ))}
        </div>
      )}
    </div>
  )
}

export function QueueBoard({
  entries,
  channels,
  allChannels,
  livePublishEnabled,
  tzOffsetMinutes,
  tzLabel,
  search,
  channelFilter,
  statusFilter,
  busyTargetId,
  syncTargetId,
  onSearch,
  onChannelFilter,
  onStatusFilter,
  onRunScheduler,
  onEdit,
  onNextSlot,
  onRetry,
  onPublish,
  onDelete,
  onMetrics,
  onSyncTarget,
}: {
  entries: Array<{ post: Post; target: Target; status: QueueStatus }>
  channels: Channel[]
  allChannels: Channel[]
  livePublishEnabled: boolean
  tzOffsetMinutes: number
  tzLabel: string
  search: string
  channelFilter: string
  statusFilter: QueueStatus | "all"
  busyTargetId: string | null
  syncTargetId: string | null
  onSearch: (value: string) => void
  onChannelFilter: (value: string) => void
  onStatusFilter: (value: QueueStatus | "all") => void
  onRunScheduler: () => void
  onEdit: (post: Post, target: Target) => void
  onNextSlot: (targetId: string) => void
  onRetry: (targetId: string) => void
  onPublish: (targetId: string) => void
  onDelete: (targetId: string) => void
  onMetrics: (post: Post, target: Target) => void
  onSyncTarget: (targetId: string) => void
}) {
  const columns: Array<{ key: QueueStatus; label: string }> = [
    { key: "draft", label: "Draft" },
    { key: "scheduled", label: "Terjadwal" },
    { key: "failed", label: "Gagal" },
    { key: "published", label: "Selesai" },
  ]
  const columnEntries = (status: QueueStatus) =>
    entries.filter((entry) => entry.status === status)
  const channelMap = new Map(allChannels.map((channel) => [channel.id, channel]))
  const schedulerBusy = busyTargetId === "scheduler"
  const activeChannelModes = allChannels.reduce(
    (acc, channel) => {
      if (!channel.active) return acc
      if (!livePublishEnabled) {
        acc.dryRun += 1
        return acc
      }
      if (channel.effectiveMode === "live") acc.live += 1
      else if (channel.effectiveMode === "webhook") acc.webhook += 1
      else if (
        channel.effectiveMode === "blocked" ||
        channel.connectionMode === "live"
      )
        acc.blocked += 1
      else acc.dryRun += 1
      return acc
    },
    { live: 0, webhook: 0, dryRun: 0, blocked: 0 }
  )
  const modeSummaryParts: string[] = []
  if (activeChannelModes.live)
    modeSummaryParts.push(`${activeChannelModes.live} live`)
  if (activeChannelModes.webhook)
    modeSummaryParts.push(`${activeChannelModes.webhook} webhook`)
  if (activeChannelModes.dryRun)
    modeSummaryParts.push(`${activeChannelModes.dryRun} simulasi`)
  if (activeChannelModes.blocked)
    modeSummaryParts.push(`${activeChannelModes.blocked} terblokir`)
  const hasExternalMode =
    livePublishEnabled &&
    (activeChannelModes.live > 0 || activeChannelModes.webhook > 0)
  const getTargetAction = (post: Post, target: Target) => {
    const channel = target.channelId ? channelMap.get(target.channelId) : undefined
    if (channel && !channel.active) {
      return {
        label: "Nonaktif",
        title: "Channel sedang nonaktif; backend menolak proses ini",
      }
    }
    const effectiveMode = !livePublishEnabled
      ? "dry_run"
      : (channel?.effectiveMode ?? "dry_run")
    if (post.isDemo && livePublishEnabled && effectiveMode !== "dry_run") {
      return {
        label: "Ditolak (Contoh)",
        title: "Konten contoh tidak boleh dikirim ke mode live atau webhook",
      }
    }
    if (
      effectiveMode === "blocked" ||
      (livePublishEnabled &&
        channel?.connectionMode === "live" &&
        effectiveMode === "dry_run")
    ) {
      return {
        label: "Terblokir",
        title: channel?.effectiveReason || "Konfigurasi koneksi channel belum siap",
      }
    }
    if (effectiveMode === "live") {
      return {
        label: "Terbitkan",
        title: "Terbitkan target ini ke akun live sekarang",
      }
    }
    if (effectiveMode === "webhook") {
      return {
        label: "Kirim Webhook",
        title: "Kirim payload target ini ke webhook channel sekarang",
      }
    }
    return {
      label: "Simulasi",
      title: "Jalankan simulasi lokal tanpa mengirim postingan keluar",
    }
  }

  return (
    <div className="space-y-4">
      <Card>
        <CardContent className="flex flex-wrap items-center justify-between gap-4">
          <div className="max-w-2xl space-y-1.5">
            <div className="flex flex-wrap items-center gap-2">
              <p className="text-sm font-medium text-foreground">
                Pengecekan Antrean Jatuh Tempo
              </p>
              <Badge
                variant={
                  !livePublishEnabled
                    ? "secondary"
                    : activeChannelModes.live > 0
                      ? "destructive"
                      : "outline"
                }
              >
                {!livePublishEnabled
                  ? "Simulasi Aman"
                  : activeChannelModes.live > 0
                    ? "Live aktif"
                    : activeChannelModes.webhook > 0
                      ? "Webhook aktif"
                      : "Mode aman"}
              </Badge>
            </div>
            <p className="text-xs leading-relaxed text-muted-foreground">
              Memproses target{" "}
              <span className="font-medium text-foreground">Terjadwal</span>{" "}
              yang sudah jatuh tempo (maks. 25 per cek; draft, gagal, dan jadwal
              mendatang dilewati). Server mengecek otomatis setiap 15 detik.{" "}
              {livePublishEnabled
                ? `Channel aktif saat ini: ${modeSummaryParts.length ? modeSummaryParts.join(", ") : "belum ada"}. Konten contoh ditolak pada mode live/webhook, dan channel terblokir/nonaktif akan ditandai gagal.`
                : "Saat ini mode Simulasi Aman aktif: tidak ada postingan keluar."}
            </p>
          </div>
          <Button
            variant="outline"
            className={
              activeChannelModes.live > 0 && livePublishEnabled
                ? "border-destructive/40 text-destructive hover:bg-destructive/10 hover:text-destructive"
                : hasExternalMode
                  ? "border-warning/50 text-foreground hover:bg-warning/10"
                  : undefined
            }
            onClick={onRunScheduler}
            disabled={schedulerBusy}
          >
            <Play className="size-4" />
            {schedulerBusy ? "Menjalankan…" : "Jalankan Antrean"}
          </Button>
        </CardContent>
      </Card>
      <Card>
        <CardContent className="flex flex-wrap items-center gap-3">
          <Input
            className="w-full sm:max-w-sm"
            type="search"
            aria-label="Cari postingan di antrean"
            placeholder="Cari judul, caption, pilar..."
            value={search}
            onChange={(event) => onSearch(event.target.value)}
          />
          <select
            className="h-9 rounded-md border border-input bg-background px-3 text-sm text-foreground outline-none focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/50"
            aria-label="Filter channel"
            value={channelFilter}
            onChange={(event) => onChannelFilter(event.target.value)}
          >
            <option value="all">Semua channel</option>
            {channels.map((channel) => (
              <option key={channel.id} value={channel.id}>
                {channel.name}
              </option>
            ))}
          </select>
          <select
            className="h-9 rounded-md border border-input bg-background px-3 text-sm text-foreground outline-none focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/50"
            aria-label="Filter status"
            value={statusFilter}
            onChange={(event) =>
              onStatusFilter(event.target.value as QueueStatus | "all")
            }
          >
            <option value="all">Semua status</option>
            {columns.map((column) => (
              <option key={column.key} value={column.key}>
                {column.label}
              </option>
            ))}
          </select>
        </CardContent>
      </Card>
      <div className="grid gap-4 xl:grid-cols-4">
        {columns.map((column) => {
          const items = columnEntries(column.key)
          return (
            <Card key={column.key} className="min-h-48">
              <CardHeader className="flex flex-row items-center justify-between gap-2 space-y-0 pb-3">
                <CardTitle className="text-sm">{column.label}</CardTitle>
                <Badge variant="secondary" className="tabular-nums">
                  {items.length}
                </Badge>
              </CardHeader>
              <CardContent className="grid gap-3">
                {items.length === 0 && (
                  <p className="text-xs text-muted-foreground">
                    Tidak ada item.
                  </p>
                )}
                {items.map(({ post, target }) => {
                  const busy = busyTargetId === target.id
                  const isSyncing = syncTargetId === target.id
                  const canSync = canSyncMetaTarget(target)
                  const autoSynced = isAutoSyncedNote(target.metrics?.notes)
                  const targetAction = getTargetAction(post, target)
                  const syncedAt = formatIsoLocal(
                    target.metrics?.recordedAt,
                    tzOffsetMinutes,
                    tzLabel
                  )
                  return (
                    <article key={target.id} className="rounded-lg border p-3">
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0 flex-1">
                          <p className="text-xs font-semibold">
                            {target.channelName ??
                              target.platformLabel ??
                              target.platform}
                          </p>
                          <p className="mt-1 font-medium break-words">
                            {post.title || "Tanpa judul"}
                          </p>
                        </div>
                        {(target.postFormat === "carousel" ||
                          target.postFormat === "stories") && (
                          <Badge variant="secondary" className="shrink-0 text-[10px]">
                            {target.postFormat === "carousel"
                              ? `Carousel${(post.media?.length ?? 0) > 0 ? ` (${post.media?.length})` : ""}`
                              : "Stories"}
                          </Badge>
                        )}
                      </div>
                      <p className="mt-2 line-clamp-3 text-xs text-muted-foreground">
                        {target.effectiveCaption ||
                          post.globalCaption ||
                          "(Media saja)"}
                      </p>
                      <p className="mt-2 text-xs text-muted-foreground">
                        {target.scheduledLocal
                          ? `${target.scheduledLocal.dateKey} · ${target.scheduledLocal.timeKey}`
                          : "Belum dijadwalkan"}
                      </p>
                      {column.key === "published" && syncedAt && (
                        <div className="mt-2 flex flex-wrap items-center gap-1.5 text-[11px] text-muted-foreground">
                          <Badge
                            variant={autoSynced ? "secondary" : "outline"}
                            className="text-[10px]"
                          >
                            {autoSynced ? "Auto-sync Meta" : "Input manual"}
                          </Badge>
                          <span>{syncedAt}</span>
                        </div>
                      )}
                      {target.lastError && (
                        <p className="mt-2 rounded bg-destructive/10 p-2 text-xs text-destructive">
                          {target.lastError}
                        </p>
                      )}
                      <div className="mt-3 flex flex-wrap items-center gap-1.5 border-t pt-2.5">
                        <Button
                          size="sm"
                          variant="ghost"
                          onClick={() => onEdit(post, target)}
                          disabled={busy}
                        >
                          Edit
                        </Button>
                        {column.key === "draft" && (
                          <Button
                            size="sm"
                            variant="ghost"
                            title="Jadwalkan ke slot kosong berikutnya"
                            onClick={() => onNextSlot(target.id)}
                            disabled={busy}
                          >
                            Slot berikutnya
                          </Button>
                        )}
                        {column.key === "failed" && (
                          <Button
                            size="sm"
                            onClick={() => onRetry(target.id)}
                            disabled={busy}
                          >
                            Coba ulang
                          </Button>
                        )}
                        {column.key !== "published" && (
                          <Button
                            size="sm"
                            variant="outline"
                            title={targetAction.title}
                            onClick={() => onPublish(target.id)}
                            disabled={busy}
                          >
                            {busy ? "Memproses…" : targetAction.label}
                          </Button>
                        )}
                        {column.key === "published" && canSync && (
                          <Button
                            size="sm"
                            variant="outline"
                            onClick={() => onSyncTarget(target.id)}
                            disabled={busy}
                          >
                            <RefreshCw
                              className={`size-3.5 ${isSyncing ? "animate-spin motion-reduce:animate-none" : ""}`}
                            />
                            {isSyncing ? "Menyinkronkan…" : "Sync Meta"}
                          </Button>
                        )}
                        {column.key === "published" && (
                          <Button
                            size="sm"
                            variant="outline"
                            onClick={() => onMetrics(post, target)}
                            disabled={busy}
                          >
                            Catat Metrik
                          </Button>
                        )}
                        <Button
                          size="sm"
                          variant="ghost"
                          className="ml-auto text-destructive hover:text-destructive"
                          onClick={() => onDelete(target.id)}
                          disabled={busy}
                        >
                          Hapus
                        </Button>
                      </div>
                    </article>
                  )
                })}
              </CardContent>
            </Card>
          )
        })}
      </div>
    </div>
  )
}

export function CalendarGrid({
  cells,
  todayKey,
  eventsByDate,
  platformMap,
  mode,
  onEventClick,
  onReschedule,
  reschedulingTargetId,
}: {
  cells: CalendarCell[]
  todayKey?: string
  eventsByDate: Map<
    string,
    Array<{ post: Post; target: Target; scheduled: ScheduledLocal }>
  >
  platformMap: Map<string, Platform>
  mode: CalendarMode
  onEventClick: (post: Post, target: Target) => void
  onReschedule: (targetId: string, dateKey: string) => Promise<void>
  reschedulingTargetId: string | null
}) {
  const [dragOverDate, setDragOverDate] = useState<string | null>(null)

  return (
    <div className="overflow-x-auto rounded-lg border">
      <div className="min-w-[720px]">
        <div className="grid grid-cols-7 border-b bg-muted/50">
          {DAYS.map((day) => (
            <div
              key={day}
              className="border-r px-3 py-2 text-xs font-semibold text-muted-foreground last:border-r-0"
            >
              {day}
            </div>
          ))}
        </div>
        <div
          className={`grid grid-cols-7 ${mode === "week" ? "[&>div]:min-h-[360px]" : ""}`}
        >
          {cells.map((cell) => {
            const events = eventsByDate.get(cell.dateKey) ?? []
            return (
              <div
                key={cell.dateKey}
                className={`min-h-32 border-r border-b p-2 last:border-r-0 ${cell.inMonth ? "bg-card" : "bg-muted/30 text-muted-foreground"} ${cell.dateKey === todayKey ? "bg-primary/5" : ""} ${dragOverDate === cell.dateKey ? "bg-primary/10 ring-2 ring-primary/40 ring-inset" : ""}`}
                onDragOver={(event) => {
                  event.preventDefault()
                  event.dataTransfer.dropEffect = "move"
                  setDragOverDate(cell.dateKey)
                }}
                onDrop={(event) => {
                  event.preventDefault()
                  setDragOverDate(null)
                  const targetId = event.dataTransfer.getData("text/plain")
                  if (targetId) void onReschedule(targetId, cell.dateKey)
                }}
              >
                <div className="mb-2 flex items-center justify-between">
                  <span
                    className={`font-mono text-xs tabular-nums ${cell.dateKey === todayKey ? "rounded-full bg-primary px-2 py-0.5 text-primary-foreground" : ""}`}
                  >
                    {cell.day}
                  </span>
                </div>
                <div className="grid gap-1.5">
                  {events.map(({ post, target, scheduled }) => {
                    const platform = platformMap.get(target.platform)
                    const moving = reschedulingTargetId === target.id
                    return (
                      <button
                        type="button"
                        key={target.id}
                        draggable={!moving}
                        aria-label={`Pindahkan ${post.title || "postingan"} ke tanggal lain`}
                        className={`rounded-md border-l-2 bg-muted/40 px-2 py-1.5 text-left hover:bg-muted ${moving ? "cursor-wait opacity-60" : "cursor-grab"}`}
                        onClick={() => onEventClick(post, target)}
                        onDragStart={(event) => {
                          event.dataTransfer.effectAllowed = "move"
                          event.dataTransfer.setData("text/plain", target.id)
                        }}
                        style={{
                          borderLeftColor:
                            target.color ?? platform?.color ?? "currentColor",
                        }}
                        title={`${target.channelName ?? platform?.label ?? target.platform} · ${scheduled.timeKey} WIB`}
                      >
                        <div className="flex items-center gap-1.5 font-mono text-[10px] text-muted-foreground">
                          <span className="font-bold">
                            {target.shortLabel ??
                              platform?.shortLabel ??
                              target.platform.slice(0, 2).toUpperCase()}
                          </span>
                          <span>{scheduled.timeKey}</span>
                        </div>
                        <p className="mt-0.5 line-clamp-2 text-xs font-medium break-words">
                          {moving
                            ? "Memindahkan…"
                            : post.title ||
                              target.effectiveCaption ||
                              "Tanpa judul"}
                        </p>
                      </button>
                    )
                  })}
                </div>
              </div>
            )
          })}
        </div>
      </div>
    </div>
  )
}
