import type { Platform, PostFormat } from "./types"

export type PlatformValidation = {
  errors: string[]
  warnings: string[]
  charCount: number
  charLimit: number
  hashtagCount: number
}

export function countHashtags(text: string): number {
  return (String(text ?? "").match(/#[\p{L}\p{N}_]+/gu) ?? []).length
}

export function hasMarkdownFormatting(text: string): boolean {
  return /\*[^*\n]{1,60}\*/.test(String(text ?? ""))
}

export function validateForPlatform(
  platform: Platform | undefined,
  {
    caption = "",
    title = "",
    firstComment = "",
    mediaCount = 0,
    postFormat = "auto",
  }: {
    caption?: string
    title?: string
    firstComment?: string
    mediaCount?: number
    postFormat?: PostFormat
  } = {}
): PlatformValidation {
  if (!platform) {
    return {
      errors: ["Platform tidak dikenal."],
      warnings: [],
      charCount: 0,
      charLimit: 0,
      hashtagCount: 0,
    }
  }

  const errors: string[] = []
  const warnings: string[] = []
  const text = String(caption ?? "")
  const trimmed = text.trim()
  const cleanTitle = String(title ?? "").trim()
  const charCount = [...text].length
  const hashtagCount = countHashtags(text)

  if (postFormat === "stories") {
    if (platform.id === "threads") {
      errors.push("Threads: Format Stories belum didukung oleh API Threads.")
    } else if (mediaCount === 0) {
      errors.push(
        `${platform.label}: Format Stories wajib melampirkan 1 media (foto atau video).`
      )
    } else if (mediaCount > 1) {
      errors.push(
        `${platform.label}: Format Stories hanya mendukung 1 media (saat ini ${mediaCount}).`
      )
    }
    if (
      firstComment &&
      (platform.id === "instagram" || platform.id === "facebook")
    ) {
      warnings.push(
        `${platform.label}: Format Stories tidak mendukung komentar pertama otomatis.`
      )
    }
  } else if (postFormat === "carousel") {
    const maxItems = platform.maxCarouselItems ?? 0
    if (platform.id === "facebook") {
      errors.push(
        "Facebook Page: Format Carousel belum didukung oleh API live."
      )
    } else if (mediaCount < 2) {
      errors.push(
        `${platform.label}: Format Carousel membutuhkan minimal 2 media (saat ini ${mediaCount}).`
      )
    } else if (maxItems > 0 && mediaCount > maxItems) {
      errors.push(
        `${platform.label}: Format Carousel maksimal ${maxItems} media (saat ini ${mediaCount}).`
      )
    }
  } else {
    if (!trimmed && mediaCount === 0) {
      errors.push(`${platform.label}: Caption kosong dan tidak ada media.`)
    }
    if (platform.requiresMedia && mediaCount === 0) {
      warnings.push(
        `${platform.label}: Belum ada file media (foto/video) terlampir.`
      )
    }
  }

  if (charCount > platform.captionLimit) {
    errors.push(
      `${platform.label}: Caption melebihi batas (${charCount}/${platform.captionLimit} karakter).`
    )
  }
  if (platform.titleLimit > 0 && [...cleanTitle].length > platform.titleLimit) {
    errors.push(
      `${platform.label}: Judul melebihi batas (${[...cleanTitle].length}/${platform.titleLimit} karakter).`
    )
  }
  if (platform.titleLimit > 0 && !cleanTitle) {
    warnings.push(`${platform.label}: Judul video belum diisi.`)
  }
  if (hashtagCount > platform.hashtagLimit) {
    warnings.push(
      `${platform.label}: Terlalu banyak hashtag (${hashtagCount}, batas disarankan ${platform.hashtagLimit}).`
    )
  }
  if (
    platform.id === "instagram" &&
    hasMarkdownFormatting(text)
  ) {
    warnings.push(
      "Instagram: Tanda *teks* ditampilkan literal sebagai bintang, bukan huruf tebal/miring."
    )
  }
  if (firstComment && !platform.supportsFirstComment) {
    warnings.push(
      `${platform.label}: Platform ini tidak mendukung komentar pertama otomatis.`
    )
  }
  if (firstComment && [...String(firstComment)].length > platform.captionLimit) {
    errors.push(
      `${platform.label}: Komentar pertama melebihi ${platform.captionLimit} karakter.`
    )
  }

  return { errors, warnings, charCount, charLimit: platform.captionLimit, hashtagCount }
}
