import { useMemo, useState, type Dispatch, type SetStateAction } from "react"
import { ArrowLeft, ArrowRight, Film, RefreshCw, X } from "lucide-react"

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
import {
  DEFAULT_NICHES,
  TEMPLATE_KIND_LABELS,
} from "@/components/templates-board"
import { Textarea } from "@/components/ui/textarea"
import { formatIsoLocal } from "@/lib/date"
import { isAutoSyncedNote } from "@/lib/metrics"
import { validateForPlatform } from "@/lib/validation"
import type {
  Bootstrap,
  Channel,
  ChannelForm,
  ComposerAction,
  ComposerForm,
  ContentTemplate,
  MediaAsset,
  MetricsForm,
  PostFormat,
  ShortLink,
} from "@/lib/types"

type AppDialogsProps = {
  data: Bootstrap | null
  activeChannels: Channel[]
  media: MediaAsset[]
  templates: ContentTemplate[]
  links: ShortLink[]
  onApplyTemplate: (template: ContentTemplate) => void
  onAppendLink: (link: ShortLink, field: "caption" | "firstComment") => void
  onToggleMedia: (mediaId: string) => void
  onMoveMedia: (mediaId: string, direction: -1 | 1) => void
  composerOpen: boolean
  setComposerOpen: (open: boolean) => void
  composer: ComposerForm
  composerError: string | null
  composerBusy: boolean
  aiBusy: boolean
  aiError: string | null
  generateComposerContent: (mode?: "generate" | "improve") => void
  updateComposer: <K extends keyof ComposerForm>(
    field: K,
    value: ComposerForm[K]
  ) => void
  saveComposer: (action: ComposerAction) => void
  channelDialogOpen: boolean
  setChannelDialogOpen: (open: boolean) => void
  channelForm: ChannelForm | null
  setChannelForm: Dispatch<SetStateAction<ChannelForm | null>>
  accountBusy: boolean
  saveChannelForm: () => void
  addChannelSlot: (
    channelId: string,
    dayOfWeek: number,
    timeHhmm: string
  ) => void
  metricsDialogOpen: boolean
  setMetricsDialogOpen: (open: boolean) => void
  metricsForm: MetricsForm | null
  setMetricsForm: Dispatch<SetStateAction<MetricsForm | null>>
  queueBusyTargetId: string | null
  metricsSyncTargetId: string | null
  metricsDialogNotice: string | null
  metricsDialogError: string | null
  saveMetrics: () => void
  syncTargetMetrics: (
    targetId: string,
    options?: { updateDialog?: boolean }
  ) => void
}

const weekDays = ["Min", "Sen", "Sel", "Rab", "Kam", "Jum", "Sab"]
const metricFields = ["views", "likes", "comments", "saves", "shares"] as const
const METRIC_FIELD_LABELS: Record<(typeof metricFields)[number], string> = {
  views: "Tayangan",
  likes: "Suka",
  comments: "Komentar",
  saves: "Simpan",
  shares: "Bagikan",
}
const POST_FORMAT_OPTIONS: Array<{
  value: PostFormat
  label: string
  hint: string
}> = [
  { value: "auto", label: "Auto / Feed", hint: "Feed, foto tunggal, atau Reels" },
  { value: "carousel", label: "Carousel", hint: "Multi-media IG (2–10) & Threads (2–20)" },
  { value: "stories", label: "Stories", hint: "1 foto/video 24 jam (IG & FB Page)" },
]

export function AppDialogs({
  data,
  activeChannels,
  media,
  templates,
  links,
  onApplyTemplate,
  onAppendLink,
  onToggleMedia,
  onMoveMedia,
  composerOpen,
  setComposerOpen,
  composer,
  composerError,
  composerBusy,
  aiBusy,
  aiError,
  generateComposerContent,
  updateComposer,
  saveComposer,
  channelDialogOpen,
  setChannelDialogOpen,
  channelForm,
  setChannelForm,
  accountBusy,
  saveChannelForm,
  addChannelSlot,
  metricsDialogOpen,
  setMetricsDialogOpen,
  metricsForm,
  setMetricsForm,
  queueBusyTargetId,
  metricsSyncTargetId,
  metricsDialogNotice,
  metricsDialogError,
  saveMetrics,
  syncTargetMetrics,
}: AppDialogsProps) {
  return (
    <>
      <ComposerDialog
        open={composerOpen}
        onOpenChange={setComposerOpen}
        data={data}
        activeChannels={activeChannels}
        media={media}
        templates={templates}
        links={links}
        onApplyTemplate={onApplyTemplate}
        onAppendLink={onAppendLink}
        onToggleMedia={onToggleMedia}
        onMoveMedia={onMoveMedia}
        composer={composer}
        composerError={composerError}
        composerBusy={composerBusy}
        aiBusy={aiBusy}
        aiError={aiError}
        generateComposerContent={generateComposerContent}
        updateComposer={updateComposer}
        saveComposer={saveComposer}
      />
      <ChannelDialog
        open={channelDialogOpen}
        onOpenChange={setChannelDialogOpen}
        data={data}
        channelForm={channelForm}
        setChannelForm={setChannelForm}
        accountBusy={accountBusy}
        saveChannelForm={saveChannelForm}
        addChannelSlot={addChannelSlot}
      />
      <MetricsDialog
        open={metricsDialogOpen}
        onOpenChange={setMetricsDialogOpen}
        form={metricsForm}
        setForm={setMetricsForm}
        busy={queueBusyTargetId === metricsForm?.targetId}
        syncBusy={metricsSyncTargetId === metricsForm?.targetId}
        syncNotice={metricsDialogNotice}
        syncError={metricsDialogError}
        tzOffsetMinutes={data?.tzOffsetMinutes ?? 420}
        tzLabel={data?.tzLabel ?? "WIB"}
        onSync={(targetId) =>
          syncTargetMetrics(targetId, { updateDialog: true })
        }
        onSave={saveMetrics}
      />
    </>
  )
}

type ComposerDialogProps = Pick<
  AppDialogsProps,
  | "data"
  | "activeChannels"
  | "media"
  | "templates"
  | "links"
  | "onApplyTemplate"
  | "onAppendLink"
  | "onToggleMedia"
  | "onMoveMedia"
  | "composer"
  | "composerError"
  | "composerBusy"
  | "aiBusy"
  | "aiError"
  | "generateComposerContent"
  | "updateComposer"
  | "saveComposer"
> & {
  open: boolean
  onOpenChange: (open: boolean) => void
}

function ComposerDialog({
  open,
  onOpenChange,
  data,
  activeChannels,
  media,
  templates,
  links,
  onApplyTemplate,
  onAppendLink,
  onToggleMedia,
  onMoveMedia,
  composer,
  composerError,
  composerBusy,
  aiBusy,
  aiError,
  generateComposerContent,
  updateComposer,
  saveComposer,
}: ComposerDialogProps) {
  const [selectedTemplateId, setSelectedTemplateId] = useState("")
  const [selectedLinkId, setSelectedLinkId] = useState("")
  const [mediaPickerOpen, setMediaPickerOpen] = useState(false)

  const mediaMap = useMemo(
    () => new Map(media.map((asset) => [asset.id, asset])),
    [media]
  )
  const selectedMedia = useMemo(
    () =>
      composer.mediaIds
        .map((id) => mediaMap.get(id))
        .filter((asset): asset is MediaAsset => Boolean(asset)),
    [composer.mediaIds, mediaMap]
  )
  const formatChecks = useMemo(() => {
    const platformMap = new Map(
      (data?.platforms ?? []).map((platform) => [platform.id, platform])
    )
    const errors: string[] = []
    const warnings: string[] = []
    for (const channelId of composer.channelIds) {
      const channel = activeChannels.find((item) => item.id === channelId)
      if (!channel) continue
      const spec = platformMap.get(channel.platform)
      const override = composer.overrides[channelId]
      const result = validateForPlatform(spec, {
        caption: override?.caption || composer.caption,
        title: override?.title || composer.title,
        firstComment:
          override?.firstComment ||
          composer.firstComment ||
          channel.defaultFirstComment ||
          "",
        mediaCount: composer.mediaIds.length,
        postFormat: composer.postFormat,
      })
      errors.push(...result.errors)
      warnings.push(...result.warnings)
    }
    return {
      errors: [...new Set(errors)],
      warnings: [...new Set(warnings)],
    }
  }, [
    data?.platforms,
    activeChannels,
    composer.channelIds,
    composer.overrides,
    composer.caption,
    composer.title,
    composer.firstComment,
    composer.mediaIds.length,
    composer.postFormat,
  ])
  const hasAutoReelCover =
    composer.postFormat !== "stories" &&
    composer.postFormat !== "carousel" &&
    selectedMedia.length === 1 &&
    selectedMedia[0].mediaKind === "video" &&
    Boolean(selectedMedia[0].thumbnailUrl)

  const nicheOptions = useMemo(() => {
    const unique = new Set<string>(DEFAULT_NICHES)
    for (const tpl of templates) {
      if (tpl.niche) unique.add(tpl.niche)
    }
    for (const lnk of links) {
      if (lnk.niche) unique.add(lnk.niche)
    }
    if (composer.pillar.trim()) unique.add(composer.pillar.trim())
    return [...unique]
  }, [templates, links, composer.pillar])

  const activeLinks = useMemo(
    () => links.filter((item) => item.active),
    [links]
  )
  const selectedTemplate = templates.find(
    (item) => item.id === selectedTemplateId
  )
  const selectedLink = activeLinks.find((item) => item.id === selectedLinkId)
  const inheritedFirstComments = activeChannels.filter(
    (channel) =>
      composer.channelIds.includes(channel.id) &&
      channel.defaultFirstComment?.trim()
  )

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[90svh] overflow-y-auto sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>
            {composer.editingPostId ? "Edit Postingan" : "Buat Postingan Baru"}
          </DialogTitle>
          <DialogDescription>
            {composer.editingPostId
              ? "Ubah isi atau waktu jadwal postingan ini."
              : "Tulis sekali, pilih channel, lalu simpan sebagai draft atau jadwalkan."}
          </DialogDescription>
        </DialogHeader>

        <div className="grid gap-4 py-2">
          <div className="grid gap-2">
            <Label htmlFor="react-composer-channels">Target akun</Label>
            <div
              id="react-composer-channels"
              className="grid gap-2 sm:grid-cols-2"
            >
              {activeChannels.map((channel) => (
                <label
                  key={channel.id}
                  className="flex cursor-pointer items-center gap-2 rounded-md border px-3 py-2 text-sm"
                >
                  <input
                    type="checkbox"
                    checked={composer.channelIds.includes(channel.id)}
                    onChange={(event) =>
                      updateComposer(
                        "channelIds",
                        event.target.checked
                          ? [...composer.channelIds, channel.id]
                          : composer.channelIds.filter(
                              (id) => id !== channel.id
                            )
                      )
                    }
                  />
                  <span>{channel.name}</span>
                  <span className="ml-auto text-xs text-muted-foreground">
                    {channel.platformLabel ?? channel.platform}
                  </span>
                </label>
              ))}
            </div>
          </div>

          <div className="grid gap-2">
            <Label id="react-composer-format-label">Format postingan</Label>
            <div
              className="grid gap-2 sm:grid-cols-3"
              role="group"
              aria-labelledby="react-composer-format-label"
            >
              {POST_FORMAT_OPTIONS.map((opt) => {
                const active =
                  composer.postFormat === opt.value ||
                  (opt.value === "auto" && composer.postFormat === "feed")
                return (
                  <button
                    key={opt.value}
                    type="button"
                    aria-pressed={active}
                    onClick={() => updateComposer("postFormat", opt.value)}
                    className={`rounded-md border px-3 py-2 text-left transition-colors ${active ? "border-primary bg-primary/10 text-foreground" : "border-input bg-background text-muted-foreground hover:bg-muted/50"}`}
                  >
                    <p className="text-sm font-medium text-foreground">
                      {opt.label}
                    </p>
                    <p className="mt-0.5 text-[11px] text-muted-foreground">
                      {opt.hint}
                    </p>
                  </button>
                )
              })}
            </div>
            {formatChecks.errors.length > 0 && (
              <div
                className="rounded-md border border-destructive/30 bg-destructive/10 px-3 py-2 text-xs text-destructive"
                role="alert"
              >
                {formatChecks.errors.map((err) => (
                  <p key={err}>{err}</p>
                ))}
              </div>
            )}
            {formatChecks.errors.length === 0 &&
              formatChecks.warnings.length > 0 && (
                <div className="rounded-md border bg-muted/40 px-3 py-2 text-xs text-muted-foreground">
                  {formatChecks.warnings.map((warn) => (
                    <p key={warn}>{warn}</p>
                  ))}
                </div>
              )}
          </div>

          <div className="grid gap-2 rounded-lg border bg-muted/20 p-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <p className="text-sm font-medium">
                  Media terlampir ({selectedMedia.length})
                </p>
                <p className="text-xs text-muted-foreground">
                  Urutan media dipakai sebagai urutan slide Carousel. Video
                  Reels otomatis memakai thumbnail ffmpeg bila tanpa sampul
                  khusus.
                </p>
              </div>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => setMediaPickerOpen((openNow) => !openNow)}
              >
                {mediaPickerOpen ? "Tutup Pustaka" : "Pilih dari Pustaka"}
              </Button>
            </div>
            {selectedMedia.length > 0 && (
              <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
                {selectedMedia.map((asset, index) => (
                  <div
                    key={asset.id}
                    className="overflow-hidden rounded-md border bg-background"
                  >
                    <div className="relative aspect-video bg-muted">
                      {asset.mediaKind === "image" ? (
                        <img
                          className="size-full object-cover"
                          src={asset.url}
                          alt={asset.altText || asset.originalName}
                        />
                      ) : asset.thumbnailUrl ? (
                        <img
                          className="size-full object-cover"
                          src={asset.thumbnailUrl}
                          alt={asset.altText || asset.originalName}
                        />
                      ) : (
                        <div className="grid size-full place-items-center text-muted-foreground">
                          <Film className="size-5" />
                        </div>
                      )}
                      <span className="absolute top-1.5 left-1.5 rounded bg-background/90 px-1.5 py-0.5 font-mono text-[10px] font-semibold">
                        #{index + 1}
                      </span>
                      <button
                        type="button"
                        aria-label={`Hapus ${asset.originalName} dari postingan`}
                        className="absolute top-1.5 right-1.5 grid size-6 place-items-center rounded bg-background/90 text-foreground hover:bg-destructive hover:text-destructive-foreground"
                        onClick={() => onToggleMedia(asset.id)}
                      >
                        <X className="size-3.5" />
                      </button>
                    </div>
                    <div className="flex items-center justify-between gap-1 px-2 py-1.5">
                      <p
                        className="truncate text-[11px] font-medium"
                        title={asset.originalName}
                      >
                        {asset.originalName}
                      </p>
                      <div className="flex shrink-0 gap-0.5">
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon"
                          className="size-6"
                          aria-label={`Geser ${asset.originalName} ke kiri`}
                          disabled={index === 0}
                          onClick={() => onMoveMedia(asset.id, -1)}
                        >
                          <ArrowLeft className="size-3" />
                        </Button>
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon"
                          className="size-6"
                          aria-label={`Geser ${asset.originalName} ke kanan`}
                          disabled={index === selectedMedia.length - 1}
                          onClick={() => onMoveMedia(asset.id, 1)}
                        >
                          <ArrowRight className="size-3" />
                        </Button>
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            )}
            {hasAutoReelCover && (
              <p className="text-xs text-muted-foreground">
                Sampul otomatis dari frame video (ffmpeg) siap dikirim sebagai
                cover Reels.
              </p>
            )}
            {mediaPickerOpen && (
              <div className="max-h-56 overflow-y-auto rounded-md border bg-background p-2">
                {media.length === 0 ? (
                  <p className="py-4 text-center text-xs text-muted-foreground">
                    Belum ada media di pustaka. Unggah lewat menu Pustaka Media.
                  </p>
                ) : (
                  <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
                    {media.map((asset) => {
                      const checked = composer.mediaIds.includes(asset.id)
                      const order = composer.mediaIds.indexOf(asset.id)
                      return (
                        <button
                          key={asset.id}
                          type="button"
                          aria-pressed={checked}
                          onClick={() => onToggleMedia(asset.id)}
                          className={`overflow-hidden rounded-md border text-left ${checked ? "border-primary ring-2 ring-primary/30" : "border-input hover:bg-muted/40"}`}
                        >
                          <div className="relative aspect-video bg-muted">
                            {asset.mediaKind === "image" ? (
                              <img
                                className="size-full object-cover"
                                src={asset.url}
                                alt={asset.altText || asset.originalName}
                              />
                            ) : asset.thumbnailUrl ? (
                              <img
                                className="size-full object-cover"
                                src={asset.thumbnailUrl}
                                alt={asset.altText || asset.originalName}
                              />
                            ) : (
                              <div className="grid size-full place-items-center text-muted-foreground">
                                <Film className="size-5" />
                              </div>
                            )}
                            {checked && (
                              <span className="absolute top-1.5 right-1.5 rounded bg-primary px-1.5 py-0.5 font-mono text-[10px] font-semibold text-primary-foreground">
                                #{order + 1}
                              </span>
                            )}
                          </div>
                          <p className="truncate px-2 py-1 text-[11px]">
                            {asset.originalName}
                          </p>
                        </button>
                      )
                    })}
                  </div>
                )}
              </div>
            )}
          </div>

          <div className="grid gap-4 sm:grid-cols-[1fr_220px]">
            <div className="grid gap-2">
              <Label htmlFor="react-composer-title">
                Judul internal / YouTube
              </Label>
              <Input
                id="react-composer-title"
                value={composer.title}
                onChange={(event) =>
                  updateComposer("title", event.target.value)
                }
                placeholder="Misal: Cara Kerja Kartu RFID"
                maxLength={180}
              />
            </div>
            <div className="grid gap-2">
              <Label htmlFor="react-composer-pillar">Niche / pilar konten</Label>
              <Input
                id="react-composer-pillar"
                list="react-composer-niche-options"
                value={composer.pillar}
                onChange={(event) =>
                  updateComposer("pillar", event.target.value)
                }
                placeholder="Misal: Edukasi Teknologi"
                maxLength={60}
              />
              <datalist id="react-composer-niche-options">
                {nicheOptions.map((niche) => (
                  <option key={niche} value={niche} />
                ))}
              </datalist>
            </div>
          </div>

          <fieldset disabled={Boolean(data?.aiSetupHint)} aria-label="Buat dengan AI" className="min-w-0 grid gap-2 rounded-lg border bg-muted/20 p-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <Label htmlFor="react-composer-ai-prompt">Buat dengan AI</Label>
                <p className="mt-1 text-xs text-muted-foreground">{data?.aiSetupHint || "Tulis topik atau brief. Hasil masuk ke Composer dan tetap bisa diedit."}</p>
              </div>
              <div className="flex gap-2">
                <Button type="button" variant="outline" size="sm" onClick={() => generateComposerContent("generate")} disabled={aiBusy}>
                  {aiBusy ? "Membuat…" : "Buat konten"}
                </Button>
                <Button type="button" variant="ghost" size="sm" onClick={() => generateComposerContent("improve")} disabled={aiBusy || !composer.caption.trim()}>
                  Perbaiki caption
                </Button>
              </div>
            </div>
            <Textarea
              id="react-composer-ai-prompt"
              value={composer.aiPrompt}
              onChange={(event) => updateComposer("aiPrompt", event.target.value)}
              placeholder="Contoh: edukasi cara merawat baterai laptop untuk mahasiswa"
              rows={2}
            />
            <div className="flex items-center gap-2">
              <Label htmlFor="react-composer-ai-tone" className="text-xs">Nada</Label>
              <select id="react-composer-ai-tone" className="h-8 rounded-md border border-input bg-background px-2 text-xs text-foreground outline-none focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/50" value={composer.aiTone} onChange={(event) => updateComposer("aiTone", event.target.value as "personal" | "company")}>
                <option value="personal">Personal & natural</option>
                <option value="company">Brand / perusahaan</option>
              </select>
            </div>
            {aiError && <p className="text-xs text-destructive" role="alert">{aiError}</p>}
          </fieldset>

          <div className="min-w-0 grid gap-2.5 rounded-lg border bg-muted/20 p-3">
            <div>
              <p className="text-sm font-medium">Template & Short Link</p>
              <p className="text-xs text-muted-foreground">
                Sisipkan template per niche atau short link ber-UTM langsung ke
                draft ini.
              </p>
            </div>
            {templates.length > 0 && (
              <div className="flex flex-wrap items-center gap-2">
                <select
                  aria-label="Pilih template konten"
                  className="h-9 min-w-0 flex-1 rounded-md border border-input bg-background px-2.5 text-xs text-foreground outline-none focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/50"
                  value={selectedTemplate?.id ?? ""}
                  onChange={(event) =>
                    setSelectedTemplateId(event.target.value)
                  }
                >
                  <option value="">Pilih template…</option>
                  {templates.map((tpl) => (
                    <option key={tpl.id} value={tpl.id}>
                      [{TEMPLATE_KIND_LABELS[tpl.kind]}] {tpl.name} ·{" "}
                      {tpl.niche}
                    </option>
                  ))}
                </select>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={!selectedTemplate}
                  onClick={() => {
                    if (selectedTemplate) onApplyTemplate(selectedTemplate)
                  }}
                >
                  Pakai Template
                </Button>
              </div>
            )}
            {activeLinks.length > 0 && (
              <div className="flex flex-wrap items-center gap-2">
                <select
                  aria-label="Pilih short link UTM"
                  className="h-9 min-w-0 flex-1 rounded-md border border-input bg-background px-2.5 text-xs text-foreground outline-none focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/50"
                  value={selectedLink?.id ?? ""}
                  onChange={(event) => setSelectedLinkId(event.target.value)}
                >
                  <option value="">Pilih short link…</option>
                  {activeLinks.map((lnk) => (
                    <option key={lnk.id} value={lnk.id}>
                      {lnk.label} ({lnk.shortPath}) · {lnk.niche}
                    </option>
                  ))}
                </select>
                <div className="flex shrink-0 gap-1.5">
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    disabled={!selectedLink}
                    onClick={() => {
                      if (selectedLink) onAppendLink(selectedLink, "caption")
                    }}
                  >
                    + Caption
                  </Button>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    disabled={!selectedLink}
                    onClick={() => {
                      if (selectedLink)
                        onAppendLink(selectedLink, "firstComment")
                    }}
                  >
                    + Komentar
                  </Button>
                </div>
              </div>
            )}
            {templates.length === 0 && activeLinks.length === 0 && (
              <p className="text-xs text-muted-foreground">
                Belum ada template atau short link aktif. Tambahkan di menu
                Template & Link.
              </p>
            )}
          </div>

          <div className="grid gap-2">
            <Label htmlFor="react-composer-caption">Caption global</Label>
            <Textarea
              id="react-composer-caption"
              value={composer.caption}
              onChange={(event) =>
                updateComposer("caption", event.target.value)
              }
              placeholder="Tulis hook kuat di baris pertama, poin ringkas, CTA, dan hashtag relevan..."
              rows={6}
            />
          </div>
          <div className="grid gap-2">
            <Label htmlFor="react-composer-comment">
              Komentar pertama (opsional)
            </Label>
            <Input
              id="react-composer-comment"
              value={composer.firstComment}
              onChange={(event) =>
                updateComposer("firstComment", event.target.value)
              }
              placeholder="Pertanyaan pemantik diskusi atau tautan..."
            />
            {!composer.firstComment.trim() &&
              inheritedFirstComments.length > 0 && (
                <p className="line-clamp-2 text-xs text-muted-foreground">
                  Kosong = otomatis pakai komentar default:{" "}
                  {inheritedFirstComments
                    .map(
                      (channel) =>
                        `${channel.name} ("${channel.defaultFirstComment?.trim()}")`
                    )
                    .join(" · ")}
                </p>
              )}
          </div>
          <div className="grid gap-2 sm:max-w-xs">
            <Label htmlFor="react-composer-schedule">
              Waktu jadwal ({data?.tzLabel ?? "WIB"})
            </Label>
            <Input
              id="react-composer-schedule"
              type="datetime-local"
              value={composer.scheduledLocal}
              onChange={(event) =>
                updateComposer("scheduledLocal", event.target.value)
              }
            />
          </div>
          {composerError && (
            <p
              className="rounded-md border border-destructive/30 bg-destructive/10 px-3 py-2 text-sm text-destructive"
              role="alert"
            >
              {composerError}
            </p>
          )}
        </div>

        <DialogFooter className="flex-wrap sm:justify-end">
          <Button
            variant="outline"
            onClick={() => saveComposer("draft")}
            disabled={composerBusy}
          >
            Simpan Draft
          </Button>
          {!composer.isAiCarousel && (
            <Button
              variant="outline"
              onClick={() => saveComposer("next_slot")}
              disabled={composerBusy}
            >
              Masuk Antrean
            </Button>
          )}
          <Button
            onClick={() => saveComposer("schedule")}
            disabled={composerBusy}
          >
            {composerBusy ? "Menyimpan…" : "Jadwalkan"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

type ChannelDialogProps = Pick<
  AppDialogsProps,
  | "data"
  | "channelForm"
  | "setChannelForm"
  | "accountBusy"
  | "saveChannelForm"
  | "addChannelSlot"
> & {
  open: boolean
  onOpenChange: (open: boolean) => void
}

function ChannelDialog({
  open,
  onOpenChange,
  data,
  channelForm,
  setChannelForm,
  accountBusy,
  saveChannelForm,
  addChannelSlot,
}: ChannelDialogProps) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[90svh] overflow-y-auto sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>
            {channelForm?.id ? "Atur Channel" : "Tambah Channel Baru"}
          </DialogTitle>
          <DialogDescription>
            Konfigurasi channel dan mode pengiriman.
          </DialogDescription>
        </DialogHeader>
        {channelForm && (
          <div className="grid gap-3">
            <div className="grid gap-2">
              <Label>Nama Channel</Label>
              <Input
                value={channelForm.name}
                onChange={(event) =>
                  setChannelForm({ ...channelForm, name: event.target.value })
                }
              />
            </div>
            <div className="grid gap-3 sm:grid-cols-2">
              <div className="grid gap-2">
                <Label>Platform</Label>
                <select
                  className="h-9 rounded-md border border-input bg-background px-3 text-sm text-foreground outline-none focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/50"
                  value={channelForm.platform}
                  disabled={Boolean(channelForm.id)}
                  onChange={(event) =>
                    setChannelForm({
                      ...channelForm,
                      platform: event.target.value,
                    })
                  }
                >
                  {(data?.platforms ?? []).map((platform) => (
                    <option key={platform.id} value={platform.id}>
                      {platform.label}
                    </option>
                  ))}
                </select>
              </div>
              <div className="grid gap-2">
                <Label>Handle / Nama Halaman</Label>
                <Input
                  value={channelForm.handle}
                  onChange={(event) =>
                    setChannelForm({
                      ...channelForm,
                      handle: event.target.value,
                    })
                  }
                />
              </div>
            </div>
            <div className="grid gap-3 sm:grid-cols-2">
              <div className="grid gap-2">
                <Label>Grup Brand</Label>
                <Input
                  value={channelForm.brandGroup}
                  onChange={(event) =>
                    setChannelForm({
                      ...channelForm,
                      brandGroup: event.target.value,
                    })
                  }
                />
              </div>
              <div className="grid gap-2">
                <Label>Batas / Hari</Label>
                <Input
                  type="number"
                  min="1"
                  max="25"
                  value={channelForm.dailyCap}
                  onChange={(event) =>
                    setChannelForm({
                      ...channelForm,
                      dailyCap: event.target.value,
                    })
                  }
                />
              </div>
            </div>
            <div className="grid gap-2">
              <Label>Mode Pengiriman</Label>
              <select
                className="h-9 rounded-md border border-input bg-background px-3 text-sm text-foreground outline-none focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/50"
                value={channelForm.connectionMode}
                disabled={channelForm.envTokenKey === "META_OAUTH"}
                onChange={(event) =>
                  setChannelForm({
                    ...channelForm,
                    connectionMode: event.target.value,
                  })
                }
              >
                <option value="dry_run">Simulasi Lokal Aman (Dry-Run)</option>
                <option value="live">Meta Graph API</option>
                <option value="webhook">Webhook HTTPS</option>
              </select>
            </div>
            <div className="grid gap-2">
              <Label>Nama Env Variable Token</Label>
              <Input
                className="font-mono"
                value={channelForm.envTokenKey}
                disabled={channelForm.envTokenKey === "META_OAUTH"}
                onChange={(event) =>
                  setChannelForm({
                    ...channelForm,
                    envTokenKey: event.target.value,
                  })
                }
              />
            </div>
            <div className="grid gap-2">
              <Label>Account / Page ID</Label>
              <Input
                className="font-mono"
                value={channelForm.accountExternalId}
                disabled={channelForm.envTokenKey === "META_OAUTH"}
                onChange={(event) =>
                  setChannelForm({
                    ...channelForm,
                    accountExternalId: event.target.value,
                  })
                }
              />
            </div>
            <div className="grid gap-2">
              <Label>URL Webhook</Label>
              <Input
                className="font-mono"
                value={channelForm.webhookUrl}
                disabled={channelForm.envTokenKey === "META_OAUTH"}
                onChange={(event) =>
                  setChannelForm({
                    ...channelForm,
                    webhookUrl: event.target.value,
                  })
                }
              />
            </div>
            <div className="grid gap-2">
              <Label htmlFor="channel-default-first-comment">
                Komentar Pertama Default (opsional)
              </Label>
              <Textarea
                id="channel-default-first-comment"
                value={channelForm.defaultFirstComment}
                onChange={(event) =>
                  setChannelForm({
                    ...channelForm,
                    defaultFirstComment: event.target.value,
                  })
                }
                placeholder="Misal: Cek panduan lengkap & link di /r/panduan"
                rows={2}
                maxLength={2200}
              />
              <p className="text-xs text-muted-foreground">
                Dipakai otomatis saat postingan dan override channel
                mengosongkan komentar pertama.
              </p>
            </div>
            {channelForm.id && (
              <div className="grid gap-2 border-t pt-3">
                <Label>Tambah Slot Mingguan</Label>
                <div className="flex gap-2">
                  <select
                    className="h-9 rounded-md border border-input bg-background px-2 text-sm text-foreground outline-none focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/50"
                    value={channelForm.dayOfWeek}
                    onChange={(event) =>
                      setChannelForm({
                        ...channelForm,
                        dayOfWeek: event.target.value,
                      })
                    }
                  >
                    {weekDays.map((day, index) => (
                      <option key={day} value={index}>
                        {day}
                      </option>
                    ))}
                  </select>
                  <Input
                    type="time"
                    value={channelForm.timeHhmm}
                    onChange={(event) =>
                      setChannelForm({
                        ...channelForm,
                        timeHhmm: event.target.value,
                      })
                    }
                  />
                  <Button
                    type="button"
                    onClick={() =>
                      addChannelSlot(
                        channelForm.id!,
                        Number(channelForm.dayOfWeek),
                        channelForm.timeHhmm
                      )
                    }
                    disabled={accountBusy}
                  >
                    Tambah Slot
                  </Button>
                </div>
              </div>
            )}
          </div>
        )}
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            Batal
          </Button>
          <Button onClick={saveChannelForm} disabled={accountBusy}>
            {accountBusy ? "Menyimpan…" : "Simpan"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

function MetricsDialog({
  open,
  onOpenChange,
  form,
  setForm,
  busy,
  syncBusy,
  syncNotice,
  syncError,
  tzOffsetMinutes,
  tzLabel,
  onSync,
  onSave,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  form: MetricsForm | null
  setForm: Dispatch<SetStateAction<MetricsForm | null>>
  busy: boolean
  syncBusy: boolean
  syncNotice: string | null
  syncError: string | null
  tzOffsetMinutes: number
  tzLabel: string
  onSync: (targetId: string) => void
  onSave: () => void
}) {
  const autoSynced = isAutoSyncedNote(form?.notes)
  const syncedAt = formatIsoLocal(form?.recordedAt, tzOffsetMinutes, tzLabel)
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Catat Metrik Aktual</DialogTitle>
          <DialogDescription>
            {form?.channelName} · {form?.title}
          </DialogDescription>
        </DialogHeader>
        {form && (
          <div className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border bg-muted/30 px-3 py-2">
              <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                <Badge variant={autoSynced ? "secondary" : "outline"}>
                  {autoSynced
                    ? "Auto-sync Meta"
                    : syncedAt
                      ? "Input manual"
                      : "Belum ada catatan"}
                </Badge>
                {syncedAt && <span>Diperbarui {syncedAt}</span>}
              </div>
              {form.canSyncMeta ? (
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() => onSync(form.targetId)}
                  disabled={busy || syncBusy}
                >
                  <RefreshCw
                    className={`size-3.5 ${syncBusy ? "animate-spin motion-reduce:animate-none" : ""}`}
                  />
                  {syncBusy ? "Menyinkronkan…" : "Sync dari Meta"}
                </Button>
              ) : (
                <span className="text-[11px] text-muted-foreground">
                  Sync otomatis hanya untuk post live Facebook/IG/Threads
                </span>
              )}
            </div>
            {syncNotice && (
              <p
                className="rounded-md border bg-muted/40 px-3 py-2 text-xs text-foreground"
                role="status"
              >
                {syncNotice}
              </p>
            )}
            {syncError && (
              <p
                className="rounded-md border border-destructive/30 bg-destructive/10 px-3 py-2 text-xs text-destructive"
                role="alert"
              >
                {syncError}
              </p>
            )}
            <div className="grid grid-cols-2 gap-3">
              {metricFields.map((field) => (
                <div key={field} className="grid gap-2">
                  <Label>{METRIC_FIELD_LABELS[field]}</Label>
                  <Input
                    type="number"
                    min="0"
                    value={form[field]}
                    onChange={(event) =>
                      setForm({ ...form, [field]: event.target.value })
                    }
                  />
                </div>
              ))}
            </div>
          </div>
        )}
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            Batal
          </Button>
          <Button onClick={onSave} disabled={busy || syncBusy}>
            Simpan Metrik
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
