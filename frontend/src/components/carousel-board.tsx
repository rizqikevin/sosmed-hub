import { useEffect, useRef, useState } from "react"
import { ArrowDown, ArrowUp, Images, Loader2 } from "lucide-react"
import { CarouselProductReference } from "@/components/carousel-product-reference"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card"
import { Input } from "@/components/ui/input"
import { Textarea } from "@/components/ui/textarea"
import { getJson } from "@/lib/api"
import { safeSourceUrl } from "@/lib/assistant"
import {
  carouselPhotoAspect,
  carouselPost,
  initialStyle,
  modernTechDirection,
  modernTechId,
  modernTechStyle,
  productImageMaxBytes,
  productImageTypes,
  renderCarouselSlide,
  uploadCarouselPreview,
  uploadCarouselReference,
  type Artwork,
  type CarouselResearch,
  type CarouselStyle,
  type ProductReference,
  type SlideScript,
  type StyleProfile,
} from "@/lib/carousel"
import type { Channel, MediaAsset } from "@/lib/types"

type Slide = SlideScript & {
  id: string
  reference?: ProductReference
  artwork?: Artwork
  previousArtwork?: Artwork
  error?: string
  edit?: string
}
type Preview = { blob: Blob; url: string }
type Options = {
  styles: StyleProfile[]
  limits: Record<string, number>
  edits: boolean
  imageConfigured: boolean
}

const selectClass =
  "h-9 w-full min-w-0 rounded-md border border-input bg-background px-2 text-sm text-foreground"
const initialDirection =
  "Ilustrasi editorial modern dengan cahaya lembut dan komposisi bersih."
const message = (reason: unknown) =>
  reason instanceof Error ? reason.message : "Operasi gagal."

export function CarouselBoard({
  active,
  channels,
  media,
  onSaved,
  onQueue,
}: {
  active: boolean
  channels: Channel[]
  media: MediaAsset[]
  onSaved: () => Promise<void>
  onQueue: () => void
}) {
  const [options, setOptions] = useState<Options>()
  const [loadError, setLoadError] = useState("")
  const [channelId, setChannelId] = useState("")
  const [brief, setBrief] = useState("")
  const [count, setCount] = useState(5)
  const [research, setResearch] = useState<CarouselResearch>()
  const [manual, setManual] = useState(false)
  const [uploadedReferences, setUploadedReferences] = useState<
    ProductReference[]
  >([])
  const [title, setTitle] = useState("")
  const [caption, setCaption] = useState("")
  const [slides, setSlides] = useState<Slide[]>([])
  const [style, setStyle] = useState<CarouselStyle>(initialStyle)
  const [profileId, setProfileId] = useState("")
  const [profileParent, setProfileParent] = useState("")
  const [profileName, setProfileName] = useState("")
  const [direction, setDirection] = useState(initialDirection)
  const [busy, setBusy] = useState("")
  const [error, setError] = useState("")
  const [previews, setPreviews] = useState<Preview[]>([])
  const [reviewed, setReviewed] = useState(false)
  const [postId, setPostId] = useState("")
  const saveKey = useRef("")
  const previewHeading = useRef<HTMLHeadingElement>(null)

  useEffect(() => {
    if (!active) return
    let current = true
    void getJson<Options>("/api/carousel")
      .then((result) => {
        if (current) {
          setOptions(result)
          setLoadError("")
        }
      })
      .catch((reason) => {
        if (current) setLoadError(message(reason))
      })
    return () => {
      current = false
    }
  }, [active])

  useEffect(
    () => () => {
      for (const preview of previews) URL.revokeObjectURL(preview.url)
    },
    [previews]
  )

  const eligible = channels.filter(
    (channel) =>
      channel.active && ["instagram", "threads"].includes(channel.platform)
  )
  const channel = eligible.find((item) => item.id === channelId)
  const limit = channel && options?.limits[channel.platform]
  const locked = Boolean(busy || postId)
  const styleLocked =
    locked ||
    slides.some((slide) => slide.artwork && slide.artwork.mode !== "original")
  const hasScript = Boolean(research) || manual
  const missingGenerations = slides.filter(
    (slide) => !slide.artwork && !slide.reference && slide.visual.trim()
  )
  const canStart = Boolean(
    channel && limit && Number.isInteger(count) && count >= 2 && count <= limit
  )
  const complete = slides.length > 0 && slides.every((slide) => slide.artwork)
  const targetValid = Boolean(channel && limit && slides.length <= limit)
  const references = media.filter(
    (asset) =>
      productImageTypes.includes(asset.mimeType) &&
      asset.sizeBytes <= productImageMaxBytes
  )
  const productReferences = Array.from(
    new Map(
      [
        ...references.map((asset) => ({
          id: asset.id,
          name: asset.originalName,
          url: asset.url,
        })),
        ...uploadedReferences,
      ].map((item) => [item.id, item])
    ).values()
  )
  const stylePayload =
    profileId && profileId !== modernTechId ? { styleId: profileId } : { style }

  function invalidatePreviews() {
    setPreviews([])
    setReviewed(false)
    saveKey.current = ""
  }

  function updateSlide(id: string, patch: Partial<Slide>, invalidates = true) {
    setSlides((current) =>
      current.map((slide) => (slide.id === id ? { ...slide, ...patch } : slide))
    )
    if (invalidates) invalidatePreviews()
  }

  function changeStyle(patch: Partial<CarouselStyle>) {
    setStyle((current) => ({ ...current, ...patch }))
    setProfileId("")
    invalidatePreviews()
  }

  function pickProfile(id: string) {
    const profile = options?.styles.find((item) => item.id === id)
    const preset = id === modernTechId
    setStyle(preset ? modernTechStyle : (profile?.settings ?? initialStyle))
    setDirection(
      preset || profile?.settings.layout === "product"
        ? modernTechDirection
        : initialDirection
    )
    setProfileId(id)
    setProfileParent(profile?.id ?? "")
    setProfileName(preset ? "Modern Tech kustom" : (profile?.name ?? ""))
    invalidatePreviews()
  }

  async function perform(label: string, action: () => Promise<void>) {
    setBusy(label)
    setError("")
    try {
      await action()
    } catch (reason) {
      setError(message(reason))
    } finally {
      setBusy("")
    }
  }

  function runResearch() {
    if (!canStart) return
    void perform(
      "Asisten sedang mencari sumber dan menulis naskah…",
      async () => {
        const result = await carouselPost<CarouselResearch>("research", {
          brief,
          count,
          channelId,
        })
        setResearch(result)
        setTitle(result.title)
        setCaption(result.caption)
        setSlides(
          result.slides.map((item) => ({ ...item, id: crypto.randomUUID() }))
        )
        invalidatePreviews()
      }
    )
  }

  function startManual() {
    if (!canStart) return
    setManual(true)
    setSlides(
      Array.from({ length: count }, () => ({
        id: crypto.randomUUID(),
        headline: "",
        body: "",
        visual: "",
      }))
    )
    setError("")
  }

  function uploadReference(slide: Slide, file: File) {
    void perform("Mengunggah foto produk…", async () => {
      try {
        const reference = await uploadCarouselReference(file)
        setUploadedReferences((current) => [
          ...current.filter((item) => item.id !== reference.id),
          reference,
        ])
        updateSlide(slide.id, { reference, error: "" }, false)
      } catch (reason) {
        updateSlide(slide.id, { error: message(reason) }, false)
      }
    })
  }

  function applyOriginalPhoto(slide: Slide, reference: ProductReference) {
    if (slide.artwork?.mode === "original" && slide.artwork.id === reference.id)
      return
    updateSlide(slide.id, {
      artwork: {
        id: reference.id,
        url: reference.url,
        mode: "original",
        fit: "contain",
        productMediaId: reference.id,
      },
      previousArtwork: slide.artwork,
      error: "",
    })
  }

  function moveSlide(index: number, step: number) {
    const next = [...slides]
    const target = index + step
    if (target < 0 || target >= next.length) return
    next[index] = slides[target]
    next[target] = slides[index]
    setSlides(next)
    invalidatePreviews()
  }

  function createArtwork(
    selected: Slide[],
    mode: "generate" | "edit" | "product" = "generate"
  ) {
    if (mode !== "generate" && !options?.edits) return
    void perform(
      mode === "generate" ? "Membuat ilustrasi…" : "Memproses foto dengan AI…",
      async () => {
        let anchor = slides.find(
          (slide) =>
            slide.artwork?.mode === "ai" &&
            !slide.artwork.productMediaId &&
            !selected.some((item) => item.id === slide.id)
        )?.artwork
        for (const slide of selected) {
          updateSlide(slide.id, { error: "" }, false)
          try {
            const productMediaId =
              mode === "product"
                ? slide.reference?.id
                : mode === "edit" &&
                    slide.artwork?.productMediaId === slide.reference?.id
                  ? slide.reference?.id
                  : undefined
            if (mode === "product" && !productMediaId)
              throw new Error("Pilih foto produk untuk slide ini.")
            const image = await carouselPost<Artwork>("image", {
              ...stylePayload,
              visual: slide.visual.trim() || "Foto produk untuk carousel",
              direction,
              ...(mode !== "generate" && { edit: slide.edit }),
              ...(mode === "edit" && { editMediaId: slide.artwork?.id }),
              ...(productMediaId && { productMediaId }),
              ...(mode === "generate" &&
                options?.edits &&
                anchor && { anchorMediaId: anchor.id }),
            })
            const artwork: Artwork = { ...image, mode: "ai", productMediaId }
            if (!productMediaId) anchor ??= artwork
            updateSlide(slide.id, { artwork, previousArtwork: slide.artwork })
          } catch (reason) {
            updateSlide(slide.id, { error: message(reason) }, false)
          }
        }
      }
    )
  }

  function preview() {
    void perform("Merender pratinjau…", async () => {
      const blobs: Blob[] = []
      for (const [index, slide] of slides.entries()) {
        if (!slide.artwork) throw new Error("Lengkapi ilustrasi semua slide.")
        try {
          blobs.push(
            await renderCarouselSlide(
              style,
              slide,
              slide.artwork,
              index,
              slides.length
            )
          )
        } catch (reason) {
          throw new Error(`Slide ${index + 1}. ${message(reason)}`, {
            cause: reason,
          })
        }
      }
      setPreviews(
        blobs.map((blob) => ({ blob, url: URL.createObjectURL(blob) }))
      )
      setReviewed(false)
      previewHeading.current?.focus()
    })
  }

  function saveStyle(copyPreset = false) {
    void perform("Menyimpan profil gaya…", async () => {
      const { profile } = await carouselPost<{ profile: StyleProfile }>(
        "styles",
        {
          name: profileName,
          style,
          previousId: copyPreset ? undefined : profileParent || undefined,
          confirmed: reviewed || copyPreset,
        }
      )
      setOptions(
        (current) =>
          current && { ...current, styles: [profile, ...current.styles] }
      )
      setProfileId(profile.id)
      setProfileParent(profile.id)
      saveKey.current = ""
    })
  }

  function saveDraft() {
    if (
      !targetValid ||
      !hasScript ||
      !reviewed ||
      previews.length !== slides.length
    )
      return
    void perform("Menyimpan draft carousel…", async () => {
      saveKey.current ||= crypto.randomUUID()
      const items = []
      for (const [index, slide] of slides.entries()) {
        const mediaId = await uploadCarouselPreview(previews[index].blob, index)
        items.push({
          headline: slide.headline,
          body: slide.body,
          visual: slide.visual,
          mediaId,
          artworkId: slide.artwork?.id,
          productMediaId: slide.artwork?.productMediaId,
          imageMode: slide.artwork?.mode,
          fit: slide.artwork?.fit,
        })
      }
      const saved = await carouselPost<{ postId: string }>("draft", {
        ...stylePayload,
        id: saveKey.current,
        ...(research ? { researchId: research.id } : { manual: true }),
        channelId,
        title,
        caption,
        slides: items,
        direction,
        confirmed: true,
      })
      setPostId(saved.postId)
      await onSaved()
    })
  }

  function startNew() {
    setPostId("")
    setResearch(undefined)
    setManual(false)
    setSlides([])
    setTitle("")
    setCaption("")
    setBrief("")
    setError("")
    invalidatePreviews()
  }

  if (!active) return null

  return (
    <section
      className="mx-auto grid max-w-6xl min-w-0 gap-4"
      aria-label="Studio Carousel AI"
    >
      <Card>
        <CardHeader>
          <CardTitle>Riset dan naskah</CardTitle>
        </CardHeader>
        <CardContent className="grid gap-4">
          {loadError && (
            <p role="alert" className="text-destructive">
              {loadError}
            </p>
          )}
          <div className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_9rem]">
            <label className="grid gap-1 text-sm">
              Channel tujuan
              <select
                className={selectClass}
                value={channelId}
                disabled={locked}
                onChange={(event) => {
                  setChannelId(event.target.value)
                  setReviewed(false)
                  saveKey.current = ""
                }}
              >
                <option value="">Pilih channel</option>
                {eligible.map((item) => (
                  <option key={item.id} value={item.id}>
                    {item.name} · {item.platformLabel || item.platform}
                  </option>
                ))}
              </select>
            </label>
            <label className="grid gap-1 text-sm">
              Jumlah slide
              <Input
                type="number"
                min={2}
                max={limit ?? 20}
                value={hasScript ? slides.length : count}
                disabled={locked || hasScript}
                onChange={(event) => setCount(Number(event.target.value))}
              />
            </label>
          </div>
          {limit && (
            <p className="text-sm text-muted-foreground">
              Channel ini mendukung 2–{limit} slide.
            </p>
          )}
          <label className="grid gap-1 text-sm">
            Brief konten
            <Textarea
              maxLength={3000}
              value={brief}
              disabled={locked || hasScript}
              placeholder="Contoh: panduan menyimpan kopi untuk pemula, dengan fakta yang bisa diperiksa."
              onChange={(event) => setBrief(event.target.value)}
            />
          </label>
          {!hasScript && (
            <div className="flex flex-wrap gap-2">
              <Button
                onClick={runResearch}
                disabled={locked || !brief.trim() || !canStart}
              >
                Riset dan susun naskah
              </Button>
              <Button
                variant="outline"
                onClick={startManual}
                disabled={locked || !canStart}
              >
                Tulis naskah manual
              </Button>
            </div>
          )}
          {hasScript && !postId && (
            <Button
              className="justify-self-start"
              variant="outline"
              disabled={locked}
              onClick={() => {
                if (
                  window.confirm(
                    "Mulai carousel baru? Naskah aktif akan dilepas dan ilustrasi tetap di Pustaka Media."
                  )
                )
                  startNew()
              }}
            >
              Mulai ulang carousel
            </Button>
          )}
          {research && (
            <div className="grid min-w-0 gap-2 text-sm">
              <p className="break-words">{research.summary}</p>
              <h3 className="font-medium">Sumber riset</h3>
              <ul className="list-disc space-y-1 pl-5">
                {research.sources.map((source) => {
                  const url = safeSourceUrl(source.url)
                  return (
                    url && (
                      <li className="break-words" key={url}>
                        <a
                          className="underline underline-offset-2"
                          href={url}
                          target="_blank"
                          rel="noreferrer"
                        >
                          {source.title}
                        </a>
                      </li>
                    )
                  )
                })}
              </ul>
            </div>
          )}
        </CardContent>
      </Card>

      {hasScript && (
        <>
          <Card>
            <CardHeader>
              <CardTitle>Gaya visual</CardTitle>
            </CardHeader>
            <CardContent className="grid gap-4">
              {options && !options.imageConfigured && (
                <p role="status" className="text-sm">
                  Provider gambar belum dikonfigurasi di server.
                </p>
              )}
              <label className="grid gap-1 text-sm">
                Preset atau profil gaya
                <select
                  className={selectClass}
                  disabled={styleLocked}
                  value={profileId}
                  onChange={(event) => pickProfile(event.target.value)}
                >
                  <option value="">Gaya khusus</option>
                  <option value={modernTechId}>Modern Tech</option>
                  {options?.styles.map((item) => (
                    <option key={item.id} value={item.id}>
                      {item.name} · v{item.version}
                    </option>
                  ))}
                </select>
              </label>
              {profileId === modernTechId && (
                <div className="flex flex-wrap items-end gap-2">
                  <label className="grid min-w-0 flex-1 gap-1 text-sm">
                    Nama salinan Modern Tech
                    <Input
                      value={profileName}
                      maxLength={80}
                      disabled={locked}
                      onChange={(event) => setProfileName(event.target.value)}
                    />
                  </label>
                  <Button
                    variant="outline"
                    disabled={locked || !profileName.trim()}
                    onClick={() => saveStyle(true)}
                  >
                    Salin ke profil kustom
                  </Button>
                </div>
              )}
              <div className="grid grid-cols-3 gap-2">
                {(
                  [
                    ["background", "Latar"],
                    ["text", "Teks"],
                    ["accent", "Aksen"],
                  ] as const
                ).map(([key, label]) => (
                  <label key={key} className="grid gap-1 text-sm">
                    {label}
                    <Input
                      type="color"
                      value={style[key]}
                      disabled={styleLocked}
                      onChange={(event) =>
                        changeStyle({ [key]: event.target.value })
                      }
                    />
                  </label>
                ))}
              </div>
              <div className="grid gap-2 sm:grid-cols-3">
                <label className="grid gap-1 text-sm">
                  Tipografi
                  <select
                    className={selectClass}
                    value={style.font}
                    disabled={styleLocked}
                    onChange={(event) =>
                      changeStyle({
                        font: event.target.value as CarouselStyle["font"],
                      })
                    }
                  >
                    <option value="geist">Geist</option>
                    <option value="serif">Georgia</option>
                  </select>
                </label>
                <label className="grid gap-1 text-sm">
                  Layout
                  <select
                    className={selectClass}
                    value={style.layout}
                    disabled={styleLocked}
                    onChange={(event) =>
                      changeStyle({
                        layout: event.target.value as CarouselStyle["layout"],
                      })
                    }
                  >
                    <option value="split">Teks di atas</option>
                    <option value="top">Gambar di atas</option>
                    <option value="product">Grid produk</option>
                  </select>
                </label>
                <label className="grid gap-1 text-sm">
                  Rasio
                  <select
                    className={selectClass}
                    value={style.ratio}
                    disabled={styleLocked}
                    onChange={(event) =>
                      changeStyle({
                        ratio: event.target.value as CarouselStyle["ratio"],
                      })
                    }
                  >
                    <option value="4:5">4:5 Potret</option>
                    <option value="1:1">1:1 Persegi</option>
                  </select>
                </label>
              </div>
              <label className="grid gap-1 text-sm">
                Arahan ilustrasi bersama
                <Textarea
                  maxLength={500}
                  value={direction}
                  disabled={styleLocked}
                  onChange={(event) => setDirection(event.target.value)}
                />
              </label>
              {([0, 1] as const).map((index) => (
                <label key={index} className="grid gap-1 text-sm">
                  Referensi gambar {index + 1}
                  <select
                    className={selectClass}
                    value={style.references[index] ?? ""}
                    disabled={
                      styleLocked ||
                      Boolean(index && !style.references[0]) ||
                      (!options?.edits && !style.references[index])
                    }
                    onChange={(event) => {
                      const next = [...style.references]
                      next[index] = event.target.value
                      changeStyle({
                        references: [...new Set(next.filter(Boolean))],
                      })
                    }}
                  >
                    <option value="">Tanpa referensi</option>
                    {style.references[index] &&
                      !references.some(
                        (item) => item.id === style.references[index]
                      ) && (
                        <option value={style.references[index]}>
                          Referensi tidak ada di pustaka
                        </option>
                      )}
                    {references.map((item) => (
                      <option key={item.id} value={item.id}>
                        {item.originalName}
                      </option>
                    ))}
                  </select>
                </label>
              ))}
              <p className="text-sm text-muted-foreground">
                {options?.edits
                  ? "Slide berikutnya memakai ilustrasi sebelumnya sebagai acuan gaya."
                  : "Edit dan referensi memerlukan provider yang mendukung images/edits."}{" "}
                Gunakan hanya gambar referensi yang boleh dikirim ke provider.
              </p>
              {styleLocked && !locked && (
                <p className="text-sm text-muted-foreground">
                  Gaya terkunci setelah ilustrasi pertama. Untuk mencoba gaya
                  lain, mulai carousel baru.
                </p>
              )}
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle>Slide dan urutan</CardTitle>
            </CardHeader>
            <CardContent className="grid gap-4">
              <p className="text-sm text-muted-foreground" role="status">
                {options?.edits
                  ? "Provider mendukung pembuatan gambar dan edit dengan foto referensi."
                  : options?.imageConfigured
                    ? "Provider hanya mendukung pembuatan gambar tanpa referensi. Foto asli tetap bisa dipakai."
                    : "Provider gambar belum dikonfigurasi. Unggah atau pilih foto pustaka untuk dipakai langsung."}
              </p>
              {options?.imageConfigured && (
                <Button
                  className="justify-self-start"
                  onClick={() => createArtwork(missingGenerations)}
                  disabled={
                    locked || !missingGenerations.length || !direction.trim()
                  }
                >
                  Buat ilustrasi yang belum ada
                </Button>
              )}
              {slides.map((slide, index) => (
                <article
                  key={slide.id}
                  className="grid min-w-0 gap-3 rounded-lg border p-3 sm:grid-cols-[9rem_minmax(0,1fr)]"
                >
                  <div className="grid content-start gap-2">
                    {slide.artwork ? (
                      <div className="grid gap-1">
                        <img
                          className="w-full rounded-md border"
                          style={{
                            aspectRatio: carouselPhotoAspect(style),
                            objectFit:
                              slide.artwork.fit ??
                              (style.layout === "product"
                                ? "contain"
                                : "cover"),
                            backgroundColor: style.background,
                          }}
                          src={slide.artwork.url}
                          alt={`Bingkai gambar untuk slide ${index + 1}`}
                        />
                        <span className="text-xs text-muted-foreground">
                          {slide.artwork.mode === "original"
                            ? "Foto asli"
                            : "Gambar AI"}
                        </span>
                      </div>
                    ) : (
                      <div className="grid aspect-[2/1] place-items-center rounded-md bg-muted text-muted-foreground sm:aspect-square">
                        <Images aria-hidden />
                      </div>
                    )}
                    <div className="flex flex-wrap gap-1">
                      <Button
                        size="icon"
                        variant="outline"
                        onClick={() => moveSlide(index, -1)}
                        aria-label={`Geser slide ${index + 1} ke atas`}
                        disabled={!index || locked}
                      >
                        <ArrowUp />
                      </Button>
                      <Button
                        size="icon"
                        variant="outline"
                        onClick={() => moveSlide(index, 1)}
                        aria-label={`Geser slide ${index + 1} ke bawah`}
                        disabled={index === slides.length - 1 || locked}
                      >
                        <ArrowDown />
                      </Button>
                    </div>
                  </div>
                  <div className="grid min-w-0 gap-2">
                    <h3 className="font-medium">Slide {index + 1}</h3>
                    <label className="grid gap-1 text-sm">
                      Judul slide
                      <Input
                        maxLength={55}
                        value={slide.headline}
                        disabled={locked}
                        onChange={(event) =>
                          updateSlide(slide.id, {
                            headline: event.target.value,
                          })
                        }
                      />
                    </label>
                    <label className="grid gap-1 text-sm">
                      Teks slide
                      <Textarea
                        maxLength={150}
                        value={slide.body}
                        disabled={locked}
                        onChange={(event) =>
                          updateSlide(slide.id, { body: event.target.value })
                        }
                      />
                    </label>
                    <label className="grid gap-1 text-sm">
                      Arahan gambar slide
                      <Textarea
                        maxLength={500}
                        value={slide.visual}
                        disabled={locked}
                        onChange={(event) =>
                          updateSlide(slide.id, { visual: event.target.value })
                        }
                      />
                    </label>
                    <CarouselProductReference
                      reference={slide.reference}
                      references={productReferences}
                      busy={locked}
                      editAvailable={Boolean(options?.edits)}
                      editInstruction={slide.edit ?? ""}
                      onUpload={(file) => uploadReference(slide, file)}
                      onSelect={(reference) =>
                        updateSlide(slide.id, { reference, error: "" }, false)
                      }
                      onUseOriginal={() => {
                        if (slide.reference)
                          applyOriginalPhoto(slide, slide.reference)
                      }}
                      onEditInstruction={(edit) =>
                        updateSlide(slide.id, { edit }, false)
                      }
                      onGenerate={() => createArtwork([slide], "product")}
                      onEditActive={
                        slide.artwork?.mode === "ai" &&
                        slide.artwork.productMediaId === slide.reference?.id
                          ? () => createArtwork([slide], "edit")
                          : undefined
                      }
                    />
                    {slide.artwork?.mode === "original" && (
                      <label className="grid min-w-0 gap-1 text-sm">
                        Bingkai foto asli
                        <select
                          className={selectClass}
                          value={slide.artwork.fit}
                          disabled={locked}
                          onChange={(event) => {
                            if (!slide.artwork) return
                            const fit =
                              event.target.value === "cover"
                                ? "cover"
                                : "contain"
                            updateSlide(slide.id, {
                              artwork: { ...slide.artwork, fit },
                            })
                          }}
                        >
                          <option value="contain">Tampilkan foto utuh</option>
                          <option value="cover">Potong dari tengah</option>
                        </select>
                      </label>
                    )}
                    {!slide.reference && slide.artwork && options?.edits && (
                      <label className="grid gap-1 text-sm">
                        Instruksi edit gambar aktif
                        <Input
                          maxLength={500}
                          value={slide.edit ?? ""}
                          disabled={locked}
                          placeholder="Misalnya ubah pencahayaan, pertahankan objek utama"
                          onChange={(event) =>
                            updateSlide(
                              slide.id,
                              { edit: event.target.value },
                              false
                            )
                          }
                        />
                      </label>
                    )}
                    {slide.error && (
                      <p role="alert" className="text-sm text-destructive">
                        {slide.error}
                      </p>
                    )}
                    <div className="flex flex-wrap gap-2">
                      {!slide.reference && options?.imageConfigured && (
                        <Button
                          variant="outline"
                          disabled={
                            locked || !slide.visual.trim() || !direction.trim()
                          }
                          onClick={() => createArtwork([slide])}
                        >
                          {slide.artwork
                            ? "Buat ulang gambar tanpa referensi"
                            : "Buat gambar tanpa referensi"}
                        </Button>
                      )}
                      {!slide.reference && slide.artwork && options?.edits && (
                        <Button
                          variant="outline"
                          disabled={locked || !slide.edit?.trim()}
                          onClick={() => createArtwork([slide], "edit")}
                        >
                          Edit gambar aktif
                        </Button>
                      )}
                      {slide.previousArtwork && (
                        <Button
                          variant="ghost"
                          disabled={locked}
                          onClick={() =>
                            updateSlide(slide.id, {
                              artwork: slide.previousArtwork,
                              previousArtwork: slide.artwork,
                            })
                          }
                        >
                          Gambar sebelumnya
                        </Button>
                      )}
                    </div>
                  </div>
                </article>
              ))}
              <Button
                className="justify-self-start"
                onClick={preview}
                disabled={
                  locked ||
                  !complete ||
                  slides.some(
                    (slide) => !slide.headline.trim() || !slide.body.trim()
                  )
                }
              >
                Render pratinjau
              </Button>
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle>
                <span tabIndex={-1} ref={previewHeading}>
                  Tinjau dan simpan
                </span>
              </CardTitle>
            </CardHeader>
            <CardContent className="grid gap-4">
              {previews.length > 0 && (
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-3">
                  {previews.map((item, index) => (
                    <figure className="min-w-0" key={item.url}>
                      <img
                        className="w-full rounded-md border"
                        src={item.url}
                        alt={slides[index].headline + ". " + slides[index].body}
                      />
                      <figcaption className="mt-1 text-sm text-muted-foreground">
                        Slide {index + 1} dari {previews.length}
                      </figcaption>
                    </figure>
                  ))}
                </div>
              )}
              <label className="grid gap-1 text-sm">
                Judul postingan
                <Input
                  maxLength={180}
                  value={title}
                  disabled={locked}
                  onChange={(event) => {
                    setTitle(event.target.value)
                    setReviewed(false)
                    saveKey.current = ""
                  }}
                />
              </label>
              <label className="grid gap-1 text-sm">
                Caption
                <Textarea
                  maxLength={channel?.platform === "threads" ? 500 : 2200}
                  value={caption}
                  disabled={locked}
                  onChange={(event) => {
                    setCaption(event.target.value)
                    setReviewed(false)
                    saveKey.current = ""
                  }}
                />
              </label>
              {previews.length > 0 && (
                <label className="flex items-start gap-2 text-sm">
                  <input
                    type="checkbox"
                    className="mt-1"
                    checked={reviewed}
                    disabled={locked}
                    onChange={(event) => setReviewed(event.target.checked)}
                  />
                  Saya sudah meninjau desain, urutan slide, caption, dan channel
                  tujuan.
                </label>
              )}
              <div className="flex flex-wrap items-end gap-2">
                <Button
                  onClick={saveDraft}
                  disabled={
                    locked ||
                    !reviewed ||
                    !targetValid ||
                    !title.trim() ||
                    !caption.trim()
                  }
                >
                  Simpan draft carousel
                </Button>
                {postId && (
                  <Button variant="outline" onClick={onQueue}>
                    Buka Antrean &amp; Draft
                  </Button>
                )}
                {postId && (
                  <Button variant="ghost" onClick={startNew}>
                    Mulai carousel baru
                  </Button>
                )}
              </div>
              {postId && (
                <p role="status" className="text-sm">
                  Draft tersimpan. Atur jadwal atau terbitkan melalui Antrean
                  &amp; Draft.
                </p>
              )}
              {previews.length > 0 && (
                <div className="flex flex-wrap items-end gap-2 border-t pt-4">
                  <label className="grid min-w-0 flex-1 gap-1 text-sm">
                    Nama profil gaya
                    <Input
                      value={profileName}
                      disabled={Boolean(busy)}
                      maxLength={80}
                      onChange={(event) => setProfileName(event.target.value)}
                    />
                  </label>
                  <Button
                    variant="outline"
                    disabled={Boolean(busy) || !reviewed || !profileName.trim()}
                    onClick={() => saveStyle()}
                  >
                    {profileParent
                      ? "Simpan sebagai versi baru"
                      : "Simpan profil gaya"}
                  </Button>
                </div>
              )}
              {profileId && profileId !== modernTechId && (
                <p className="text-sm text-muted-foreground">
                  Versi profil aktif v
                  {
                    options?.styles.find((item) => item.id === profileId)
                      ?.version
                  }
                </p>
              )}
            </CardContent>
          </Card>
        </>
      )}
      {busy && (
        <p
          role="status"
          className="sticky bottom-2 z-10 flex items-center gap-2 rounded-md border bg-background p-3 text-sm shadow"
        >
          <Loader2
            aria-hidden
            className="size-4 animate-spin motion-reduce:animate-none"
          />
          {busy}
        </p>
      )}
      {error && (
        <p
          role="alert"
          className="sticky bottom-2 z-10 rounded-md border bg-background p-3 text-sm text-destructive shadow"
        >
          {error}
        </p>
      )}
    </section>
  )
}
