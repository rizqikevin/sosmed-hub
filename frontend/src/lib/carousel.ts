import { throwResponseError } from "./api"

export type CarouselStyle = {
  background: string
  text: string
  accent: string
  font: "geist" | "serif"
  layout: "top" | "split"
  ratio: "1:1" | "4:5"
  references: string[]
}
export type StyleProfile = {
  id: string
  name: string
  version: number
  settings: CarouselStyle
}
export type Artwork = { id: string; url: string }
export type SlideScript = { headline: string; body: string; visual: string }
export type CarouselResearch = {
  id: string
  title: string
  caption: string
  summary: string
  sources: { title: string; url: string }[]
  slides: SlideScript[]
}

export const initialStyle: CarouselStyle = {
  background: "#191b22",
  text: "#ffffff",
  accent: "#a8dcff",
  font: "geist",
  layout: "split",
  ratio: "4:5",
  references: [],
}

export async function carouselPost<T>(name: string, body: object): Promise<T> {
  const response = await fetch("/api/carousel/" + name, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  })
  if (!response.ok)
    await throwResponseError(response, "Carousel gagal diproses")
  return response.json()
}

export async function uploadCarouselPreview(blob: Blob, index: number) {
  const response = await fetch("/api/media/upload", {
    method: "POST",
    headers: {
      "Content-Type": "image/png",
      "X-Filename": `carousel-slide-${index + 1}.png`,
    },
    body: blob,
  })
  if (!response.ok)
    await throwResponseError(response, "Gagal menyimpan gambar slide")
  const data: { media: { id: string } } = await response.json()
  return data.media.id
}

function imageFrom(url: string) {
  return new Promise<HTMLImageElement>((resolve, reject) => {
    const image = new Image()
    image.onload = () => resolve(image)
    image.onerror = () =>
      reject(new Error("Ilustrasi tidak dapat dibuka. Buat ulang slide ini."))
    image.src = url
  })
}

function lines(ctx: CanvasRenderingContext2D, text: string, maxWidth: number) {
  const rows: string[] = []
  let line = ""
  for (const word of text.trim().split(/\s+/u)) {
    const next = line ? line + " " + word : word
    if (ctx.measureText(next).width <= maxWidth) {
      line = next
      continue
    }
    if (line) rows.push(line)
    line = ""
    for (const char of word) {
      if (line && ctx.measureText(line + char).width > maxWidth) {
        rows.push(line)
        line = ""
      }
      line += char
    }
  }
  if (line) rows.push(line)
  return rows
}

function drawCopy(
  ctx: CanvasRenderingContext2D,
  slide: SlideScript,
  font: string,
  top: number,
  available: number
) {
  for (let size = 62; size >= 44; size -= 2) {
    const headlineFont = `700 ${size}px ${font}`
    const bodySize = Math.max(34, size - 20)
    const bodyFont = `400 ${bodySize}px ${font}`
    ctx.font = headlineFont
    const headline = lines(ctx, slide.headline, 936)
    ctx.font = bodyFont
    const body = lines(ctx, slide.body, 936)
    const headLeading = size * 1.17
    const bodyLeading = bodySize * 1.28
    if (
      headline.length * headLeading + body.length * bodyLeading + 18 >
      available
    )
      continue
    ctx.font = headlineFont
    for (const line of headline) {
      ctx.fillText(line, 72, top)
      top += headLeading
    }
    top += 18
    ctx.font = bodyFont
    for (const line of body) {
      ctx.fillText(line, 72, top)
      top += bodyLeading
    }
    return
  }
  throw new Error("Teks tidak muat pada slide. Ringkas judul atau isi.")
}

// The preview and uploaded image use the same PNG. Text never passes through the image model.
export async function renderCarouselSlide(
  style: CarouselStyle,
  slide: SlideScript,
  artwork: Artwork,
  index: number,
  total: number
) {
  const canvas = document.createElement("canvas")
  canvas.width = 1080
  canvas.height = style.ratio === "4:5" ? 1350 : 1080
  const ctx = canvas.getContext("2d")
  if (!ctx) throw new Error("Browser tidak mendukung Canvas.")
  const font =
    style.font === "serif" ? "Georgia, serif" : '"Geist Variable", sans-serif'
  const [image] = await Promise.all([
    imageFrom(artwork.url),
    document.fonts.load(`700 62px ${font}`),
    document.fonts.load(`400 42px ${font}`),
  ])
  ctx.fillStyle = style.background
  ctx.fillRect(0, 0, canvas.width, canvas.height)
  const photoHeight = Math.round(canvas.height * 0.52)
  const photoY = style.layout === "top" ? 0 : canvas.height - photoHeight
  const scale = Math.max(canvas.width / image.width, photoHeight / image.height)
  const width = canvas.width / scale
  const height = photoHeight / scale
  ctx.drawImage(
    image,
    (image.width - width) / 2,
    (image.height - height) / 2,
    width,
    height,
    0,
    photoY,
    canvas.width,
    photoHeight
  )

  const panelY = style.layout === "top" ? photoHeight : 0
  ctx.fillStyle = style.accent
  ctx.fillRect(72, panelY + 60, 72, 8)
  ctx.fillStyle = style.text
  ctx.textBaseline = "top"
  ctx.font = `700 27px ${font}`
  ctx.textAlign = "right"
  ctx.fillText(`${index + 1} / ${total}`, 1008, panelY + 51)
  ctx.textAlign = "left"
  drawCopy(ctx, slide, font, panelY + 101, canvas.height - photoHeight - 145)
  return new Promise<Blob>((resolve, reject) => {
    canvas.toBlob(
      (blob) => (blob ? resolve(blob) : reject(new Error("Render PNG gagal."))),
      "image/png"
    )
  })
}
