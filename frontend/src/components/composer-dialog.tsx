import { useMemo, useState } from "react"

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
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import { Textarea } from "@/components/ui/textarea"
import type {
  Bootstrap,
  Channel,
  ComposerAction,
  ComposerForm,
  MediaAsset,
} from "@/lib/types"
import { validateForPlatform } from "@/lib/validation"

type ComposerField = "caption" | "title" | "firstComment"

const pillars = [
  "Edukasi Teknologi",
  "Tips Praktis",
  "Promosi Unit",
  "Behind the Scenes",
  "Storytelling",
  "Umum",
]

export type ComposerDialogProps = {
  open: boolean
  onOpenChange: (open: boolean) => void
  data: Bootstrap | null
  activeChannels: Channel[]
  media: MediaAsset[]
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
  fillNextSlot: () => void
  selectAllChannels: () => void
  toggleComposerMedia: (mediaId: string) => void
  uploadMediaFiles: (files: FileList | File[]) => void
  deleteComposerPost: () => void
  duplicateComposerPost: () => void
  saveComposer: (action: ComposerAction) => void
}

export function ComposerDialog(props: ComposerDialogProps) {
  const {
    open,
    onOpenChange,
    data,
    activeChannels,
    media,
    composer,
    composerError,
    composerBusy,
    aiBusy,
    aiError,
    generateComposerContent,
    updateComposer,
    fillNextSlot,
    selectAllChannels,
    toggleComposerMedia,
    uploadMediaFiles,
    deleteComposerPost,
    duplicateComposerPost,
    saveComposer,
  } = props

  const [activeTab, setActiveTab] = useState("global")
  const [previewChannelId, setPreviewChannelId] = useState<string | null>(null)
  const [pickerOpen, setPickerOpen] = useState(false)
  const [mediaQuery, setMediaQuery] = useState("")

  const selectedChannels = useMemo(
    () => activeChannels.filter((ch) => composer.channelIds.includes(ch.id)),
    [activeChannels, composer.channelIds]
  )
  const platformMap = useMemo(
    () => new Map((data?.platforms ?? []).map((p) => [p.id, p])),
    [data?.platforms]
  )
  const selectedMedia = useMemo(
    () => media.filter((asset) => composer.mediaIds.includes(asset.id)),
    [media, composer.mediaIds]
  )
  const filteredMedia = useMemo(() => {
    const query = mediaQuery.trim().toLowerCase()
    return media.filter(
      (asset) =>
        !query ||
        `${asset.originalName} ${asset.altText ?? ""}`
          .toLowerCase()
          .includes(query)
    )
  }, [media, mediaQuery])

  const effectiveActiveTab =
    activeTab !== "global" && composer.channelIds.includes(activeTab)
      ? activeTab
      : "global"
  const effectivePreviewChannelId =
    previewChannelId && composer.channelIds.includes(previewChannelId)
      ? previewChannelId
      : null

  function fieldValue(field: ComposerField): string {
    if (effectiveActiveTab === "global") return composer[field]
    return composer.overrides[effectiveActiveTab]?.[field] ?? ""
  }

  function setField(field: ComposerField, value: string) {
    if (effectiveActiveTab === "global") {
      updateComposer(field, value)
      return
    }
    const current = composer.overrides[effectiveActiveTab] ?? {
      caption: "",
      title: "",
      firstComment: "",
    }
    updateComposer("overrides", {
      ...composer.overrides,
      [effectiveActiveTab]: { ...current, [field]: value },
    })
  }

  const activeChannel =
    effectiveActiveTab === "global"
      ? selectedChannels[0]
      : selectedChannels.find((ch) => ch.id === effectiveActiveTab)
  const activeSpec = activeChannel
    ? platformMap.get(activeChannel.platform)
    : undefined
  const activeValidation = validateForPlatform(activeSpec, {
    caption: fieldValue("caption"),
    title: fieldValue("title"),
    firstComment: fieldValue("firstComment"),
    mediaCount: composer.mediaIds.length,
  })

  const allIssues = useMemo(() => {
    const errors = new Set<string>()
    const warnings = new Set<string>()
    for (const channel of selectedChannels) {
      const override = composer.overrides[channel.id]
      const check = validateForPlatform(platformMap.get(channel.platform), {
        caption: override?.caption || composer.caption,
        title: override?.title || composer.title,
        firstComment: override?.firstComment || composer.firstComment,
        mediaCount: composer.mediaIds.length,
      })
      check.errors.forEach((msg) => errors.add(msg))
      check.warnings.forEach((msg) => warnings.add(msg))
    }
    return { errors: [...errors], warnings: [...warnings] }
  }, [selectedChannels, composer, platformMap])

  const previewChannel =
    selectedChannels.find((ch) => ch.id === effectivePreviewChannelId) ??
    selectedChannels[0]
  const previewOverride = previewChannel
    ? composer.overrides[previewChannel.id]
    : undefined
  const previewCaption = previewOverride?.caption || composer.caption
  const previewTitle = previewOverride?.title || composer.title
  const previewComment = previewOverride?.firstComment || composer.firstComment
  const previewSpec = previewChannel
    ? platformMap.get(previewChannel.platform)
    : undefined
  const previewValidation = validateForPlatform(previewSpec, {
    caption: previewCaption,
    title: previewTitle,
    firstComment: previewComment,
    mediaCount: composer.mediaIds.length,
  })

  return (
    <>
      <Dialog open={open} onOpenChange={onOpenChange}>
        <DialogContent
          data-audit="composer-dialog"
          className="max-h-[calc(100svh-2rem)] overflow-y-auto overscroll-contain sm:max-w-4xl"
        >
          <DialogHeader>
            <DialogTitle>
              {composer.editingPostId ? "Edit Postingan" : "Buat Postingan Baru"}
            </DialogTitle>
            <DialogDescription>
              {composer.editingPostId
                ? "Ubah isi, media, atau jadwal postingan ini."
                : "Tulis sekali, sesuaikan per platform, lalu simpan atau jadwalkan."}
            </DialogDescription>
          </DialogHeader>

          <div className="grid gap-4 py-1 lg:grid-cols-[minmax(0,1fr)_280px]">
            <div className="grid min-w-0 gap-4">
              <div className="grid gap-2">
                <div className="flex items-center justify-between gap-2">
                  <Label>Target akun</Label>
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    onClick={selectAllChannels}
                  >
                    Pilih semua
                  </Button>
                </div>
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
                      <span className="truncate">{channel.name}</span>
                      <span className="ml-auto text-xs text-muted-foreground">
                        {channel.shortLabel ?? channel.platform}
                      </span>
                    </label>
                  ))}
                </div>
              </div>

              <div className="grid gap-2">
                <div
                  className="flex flex-wrap gap-1"
                  role="tablist"
                  aria-label="Cakupan caption"
                >
                  <Button
                    type="button"
                    role="tab"
                    size="sm"
                    aria-selected={effectiveActiveTab === "global"}
                    variant={
                      effectiveActiveTab === "global" ? "secondary" : "ghost"
                    }
                    onClick={() => setActiveTab("global")}
                  >
                    Caption Global
                  </Button>
                  {selectedChannels.map((channel) => (
                    <Button
                      key={channel.id}
                      type="button"
                      role="tab"
                      size="sm"
                      aria-selected={effectiveActiveTab === channel.id}
                      variant={
                        effectiveActiveTab === channel.id ? "secondary" : "ghost"
                      }
                      onClick={() => {
                        setActiveTab(channel.id)
                        setPreviewChannelId(channel.id)
                      }}
                    >
                      {channel.shortLabel ?? channel.platform}
                      {composer.overrides[channel.id]?.caption ? " •" : ""}
                    </Button>
                  ))}
                </div>
                <p className="text-xs text-muted-foreground">
                  {effectiveActiveTab === "global"
                    ? "Berlaku untuk semua channel kecuali yang punya penimpa."
                    : `Khusus ${activeChannel?.name ?? effectiveActiveTab}. Kosongkan untuk memakai caption global.`}
                </p>
              </div>

              <div className="grid gap-4 sm:grid-cols-[1fr_220px]">
                <div className="grid gap-2">
                  <Label htmlFor="react-composer-title">
                    Judul internal / YouTube
                  </Label>
                  <Input
                    id="react-composer-title"
                    value={fieldValue("title")}
                    onChange={(event) => setField("title", event.target.value)}
                    placeholder="Misal: Cara Kerja Kartu RFID"
                    maxLength={180}
                  />
                </div>
                <div className="grid gap-2">
                  <Label htmlFor="react-composer-pillar">Pilar konten</Label>
                  <Select
                    value={composer.pillar}
                    onValueChange={(value) =>
                      value && updateComposer("pillar", value)
                    }
                  >
                    <SelectTrigger id="react-composer-pillar" className="w-full">
                      <SelectValue placeholder="Pilih pilar" />
                    </SelectTrigger>
                    <SelectContent>
                      {pillars.map((pillar) => (
                        <SelectItem key={pillar} value={pillar}>
                          {pillar}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
              </div>

              <fieldset
                disabled={Boolean(data?.aiSetupHint)}
                aria-label="Buat dengan AI"
                className="min-w-0 grid gap-2 rounded-lg border bg-muted/20 p-3"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <Label htmlFor="react-composer-ai-prompt">
                      Buat dengan AI
                    </Label>
                    <p className="mt-1 text-xs text-muted-foreground">
                      {data?.aiSetupHint ||
                        "Tulis topik atau brief. Hasil masuk ke Composer dan tetap bisa diedit."}
                    </p>
                  </div>
                  <div className="flex gap-2">
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={() => generateComposerContent("generate")}
                      disabled={aiBusy}
                    >
                      {aiBusy ? "Membuat…" : "Buat konten"}
                    </Button>
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      onClick={() => generateComposerContent("improve")}
                      disabled={aiBusy || !composer.caption.trim()}
                    >
                      Perbaiki caption
                    </Button>
                  </div>
                </div>
                <Textarea
                  id="react-composer-ai-prompt"
                  value={composer.aiPrompt}
                  onChange={(event) =>
                    updateComposer("aiPrompt", event.target.value)
                  }
                  placeholder="Contoh: edukasi cara merawat baterai laptop untuk mahasiswa"
                  rows={2}
                />
                <div className="flex items-center gap-2">
                  <Label htmlFor="react-composer-ai-tone" className="text-xs">
                    Nada
                  </Label>
                  <select
                    id="react-composer-ai-tone"
                    className="h-8 rounded-md border border-input bg-background px-2 text-xs text-foreground outline-none focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/50"
                    value={composer.aiTone}
                    onChange={(event) =>
                      updateComposer(
                        "aiTone",
                        event.target.value as "personal" | "company"
                      )
                    }
                  >
                    <option value="personal">Personal & natural</option>
                    <option value="company">Brand / perusahaan</option>
                  </select>
                </div>
                {aiError && (
                  <p className="text-xs text-destructive" role="alert">
                    {aiError}
                  </p>
                )}
              </fieldset>

              <div className="grid gap-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <Label htmlFor="react-composer-caption">Caption</Label>
                  <div
                    className="flex gap-3 text-xs text-muted-foreground"
                    data-audit="composer-counters"
                  >
                    <span
                      className={
                        activeValidation.charCount > activeValidation.charLimit
                          ? "font-semibold text-destructive"
                          : ""
                      }
                    >
                      {activeValidation.charCount}
                      {activeValidation.charLimit
                        ? `/${activeValidation.charLimit}`
                        : ""}{" "}
                      karakter
                    </span>
                    <span>{activeValidation.hashtagCount} hashtag</span>
                  </div>
                </div>
                <Textarea
                  id="react-composer-caption"
                  value={fieldValue("caption")}
                  onChange={(event) => setField("caption", event.target.value)}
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
                  value={fieldValue("firstComment")}
                  onChange={(event) =>
                    setField("firstComment", event.target.value)
                  }
                  placeholder="Pertanyaan pemantik diskusi atau tautan..."
                />
              </div>

              <div className="grid gap-2">
                <div className="flex flex-wrap items-center gap-2">
                  <Label>Media</Label>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => setPickerOpen(true)}
                  >
                    Dari Pustaka
                  </Button>
                  <label className="inline-flex h-8 cursor-pointer items-center justify-center rounded-md border px-3 text-xs font-medium hover:bg-accent">
                    Unggah
                    <input
                      type="file"
                      className="sr-only"
                      multiple
                      accept="image/png,image/jpeg,image/webp,image/gif,video/mp4,video/quicktime"
                      onChange={(event) => {
                        if (event.target.files?.length)
                          uploadMediaFiles(event.target.files)
                        event.target.value = ""
                      }}
                    />
                  </label>
                </div>
                <div className="flex flex-wrap gap-2">
                  {selectedMedia.length ? (
                    selectedMedia.map((asset) => (
                      <div
                        key={asset.id}
                        className="relative size-20 overflow-hidden rounded-md border bg-muted"
                      >
                        {asset.mediaKind === "image" ? (
                          <img
                            src={asset.url}
                            alt={asset.originalName}
                            className="size-full object-cover"
                          />
                        ) : (
                          <div className="grid size-full place-items-center text-xs font-semibold">
                            VIDEO
                          </div>
                        )}
                        <button
                          type="button"
                          aria-label={`Lepaskan ${asset.originalName}`}
                          className="absolute top-0 right-0 rounded-bl bg-background/90 px-1.5 text-xs"
                          onClick={() => toggleComposerMedia(asset.id)}
                        >
                          ×
                        </button>
                      </div>
                    ))
                  ) : (
                    <p className="text-xs text-muted-foreground">
                      Belum ada media terlampir.
                    </p>
                  )}
                </div>
              </div>

              <div className="grid gap-2 sm:max-w-xs">
                <div className="flex items-center justify-between gap-2">
                  <Label htmlFor="react-composer-schedule">
                    Waktu jadwal ({data?.tzLabel ?? "WIB"})
                  </Label>
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    onClick={fillNextSlot}
                  >
                    Slot kosong berikutnya
                  </Button>
                </div>
                <Input
                  id="react-composer-schedule"
                  type="datetime-local"
                  value={composer.scheduledLocal}
                  onChange={(event) =>
                    updateComposer("scheduledLocal", event.target.value)
                  }
                />
              </div>

              {(allIssues.errors.length > 0 ||
                allIssues.warnings.length > 0) && (
                <div className="grid gap-1 rounded-md border bg-muted/30 px-3 py-2 text-xs">
                  {allIssues.errors.map((msg) => (
                    <p key={msg} className="text-destructive" role="alert">
                      {msg}
                    </p>
                  ))}
                  {allIssues.warnings.map((msg) => (
                    <p key={msg} className="text-muted-foreground">
                      {msg}
                    </p>
                  ))}
                </div>
              )}
              {composerError && (
                <p
                  className="rounded-md border border-destructive/30 bg-destructive/10 px-3 py-2 text-sm text-destructive"
                  role="alert"
                >
                  {composerError}
                </p>
              )}
            </div>

            <div className="grid content-start gap-2">
              <Label>Pratinjau kartu</Label>
              {previewChannel ? (
                <>
                  <div className="flex flex-wrap gap-1">
                    {selectedChannels.map((channel) => (
                      <Button
                        key={channel.id}
                        type="button"
                        size="sm"
                        variant={
                          previewChannel.id === channel.id
                            ? "secondary"
                            : "ghost"
                        }
                        onClick={() => setPreviewChannelId(channel.id)}
                      >
                        {channel.shortLabel ?? channel.platform}
                      </Button>
                    ))}
                  </div>
                  <div
                    data-audit="composer-preview"
                    className="overflow-hidden rounded-lg border bg-card"
                  >
                    <div className="flex items-center gap-2 border-b p-3">
                      <span
                        className="grid size-8 shrink-0 place-items-center rounded-full text-xs font-bold platform-mark"
                        data-platform={previewChannel.platform}
                      >
                        {previewSpec?.shortLabel ??
                          previewChannel.shortLabel ??
                          "?"}
                      </span>
                      <div className="min-w-0">
                        <p className="truncate text-xs font-semibold">
                          {previewChannel.handle || previewChannel.name}
                        </p>
                        <p className="truncate text-[10px] text-muted-foreground">
                          {previewSpec?.label ?? previewChannel.platform} ·{" "}
                          {composer.scheduledLocal.replace("T", " ") || "Draft"}{" "}
                          {data?.tzLabel ?? "WIB"}
                        </p>
                      </div>
                    </div>
                    {selectedMedia[0]?.mediaKind === "image" ? (
                      <img
                        src={selectedMedia[0].url}
                        alt={selectedMedia[0].originalName}
                        className="max-h-44 w-full object-cover"
                      />
                    ) : (
                      <div className="grid h-28 place-items-center border-b bg-muted/40 text-center text-[10px] text-muted-foreground">
                        {selectedMedia.length
                          ? "Lampiran video"
                          : `Belum ada media (${previewSpec?.preferredAspect ?? "otomatis"})`}
                      </div>
                    )}
                    <div className="grid gap-2 p-3 text-xs">
                      {previewChannel.platform === "youtube" &&
                        previewTitle && (
                          <p className="font-semibold break-words">
                            {previewTitle}
                          </p>
                        )}
                      <p className="whitespace-pre-wrap break-words">
                        {previewCaption || "(caption kosong)"}
                      </p>
                      {previewComment && (
                        <p className="border-t pt-2 text-muted-foreground break-words">
                          <strong>Komentar pertama:</strong> {previewComment}
                        </p>
                      )}
                      {previewValidation.errors.map((msg) => (
                        <p key={msg} className="text-destructive">
                          {msg}
                        </p>
                      ))}
                      {previewValidation.warnings.map((msg) => (
                        <p key={msg} className="text-muted-foreground">
                          {msg}
                        </p>
                      ))}
                    </div>
                  </div>
                </>
              ) : (
                <div className="rounded-lg border border-dashed p-6 text-center text-xs text-muted-foreground">
                  Pilih akun tujuan untuk melihat pratinjau.
                </div>
              )}
            </div>
          </div>

          <DialogFooter className="flex-wrap gap-3 border-t pt-4 sm:justify-between">
            <div className="flex gap-2">
              {composer.editingPostId && (
                <>
                  <Button
                    type="button"
                    variant="ghost"
                    className="text-destructive"
                    onClick={deleteComposerPost}
                    disabled={composerBusy}
                    data-audit="composer-delete"
                  >
                    Hapus Post
                  </Button>
                  <Button
                    type="button"
                    variant="ghost"
                    onClick={duplicateComposerPost}
                    disabled={composerBusy}
                  >
                    Duplikat
                  </Button>
                </>
              )}
            </div>
            <div className="grid gap-2 sm:flex sm:flex-wrap sm:justify-end [&>button]:min-h-11">
              <Button
                type="button"
                variant="outline"
                onClick={() => saveComposer("publish_now")}
                disabled={composerBusy}
              >
                Terbitkan (Dry-Run)
              </Button>
              <Button
                type="button"
                variant="outline"
                onClick={() => saveComposer("draft")}
                disabled={composerBusy}
              >
                Simpan Draft
              </Button>
              <Button
                type="button"
                variant="outline"
                onClick={() => saveComposer("next_slot")}
                disabled={composerBusy}
              >
                Masuk Antrean
              </Button>
              <Button
                type="button"
                onClick={() => saveComposer("schedule")}
                disabled={composerBusy}
              >
                {composerBusy ? "Menyimpan…" : "Jadwalkan"}
              </Button>
            </div>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={pickerOpen} onOpenChange={setPickerOpen}>
        <DialogContent className="max-h-[calc(100svh-2rem)] overflow-y-auto sm:max-w-2xl">
          <DialogHeader>
            <DialogTitle>Pilih Media dari Pustaka</DialogTitle>
            <DialogDescription>
              Klik media untuk menambah atau melepaskan lampiran.
            </DialogDescription>
          </DialogHeader>
          <Input
            value={mediaQuery}
            onChange={(event) => setMediaQuery(event.target.value)}
            placeholder="Cari nama file atau alt text…"
          />
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
            {filteredMedia.map((asset) => {
              const selected = composer.mediaIds.includes(asset.id)
              return (
                <button
                  key={asset.id}
                  type="button"
                  onClick={() => toggleComposerMedia(asset.id)}
                  className={`overflow-hidden rounded-md border text-left ${selected ? "ring-2 ring-primary" : ""}`}
                >
                  <div className="grid h-24 place-items-center bg-muted">
                    {asset.mediaKind === "image" ? (
                      <img
                        src={asset.url}
                        alt={asset.originalName}
                        className="size-full object-cover"
                      />
                    ) : (
                      <span className="text-xs font-semibold">VIDEO</span>
                    )}
                  </div>
                  <p className="truncate p-1.5 text-[10px]">
                    {selected ? "✓ " : ""}
                    {asset.originalName}
                  </p>
                </button>
              )
            })}
            {!filteredMedia.length && (
              <p className="col-span-full py-6 text-center text-xs text-muted-foreground">
                Tidak ada media yang cocok.
              </p>
            )}
          </div>
        </DialogContent>
      </Dialog>
    </>
  )
}
