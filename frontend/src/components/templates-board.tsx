import { useMemo, useState } from "react"
import {
  Check,
  Copy,
  ExternalLink,
  FileText,
  Link2,
  Pencil,
  Plus,
  RefreshCw,
  Trash2,
} from "lucide-react"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Textarea } from "@/components/ui/textarea"
import {
  deleteContentTemplate,
  deleteShortLink,
  saveContentTemplate,
  saveShortLink,
} from "@/lib/api"
import type {
  ContentTemplate,
  ContentTemplateForm,
  Platform,
  ShortLink,
  ShortLinkForm,
  TemplateKind,
} from "@/lib/types"

export const DEFAULT_NICHES = [
  "Edukasi Teknologi",
  "Tips Praktis",
  "Promosi Unit",
  "Behind the Scenes",
  "Storytelling",
  "Umum",
]

export const TEMPLATE_KIND_LABELS: Record<TemplateKind, string> = {
  caption: "Caption",
  hook: "Hook",
  cta: "CTA",
  hashtags: "Hashtag",
  first_comment: "Komentar Pertama",
}

const SELECT_CLASS =
  "h-9 rounded-md border border-input bg-background px-3 text-sm text-foreground outline-none focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/50"

const EMPTY_TEMPLATE_FORM: ContentTemplateForm = {
  id: null,
  kind: "caption",
  name: "",
  niche: "Edukasi Teknologi",
  platform: "all",
  content: "",
  tagsText: "",
}

const EMPTY_LINK_FORM: ShortLinkForm = {
  id: null,
  label: "",
  slug: "",
  niche: "Edukasi Teknologi",
  targetUrl: "",
  utmSource: "instagram",
  utmMedium: "social",
  utmCampaign: "",
  utmContent: "",
  active: true,
}

function formatDateTime(iso: string | null) {
  if (!iso) return "Belum ada klik"
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return iso
  return d.toLocaleString("id-ID", {
    day: "2-digit",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
  })
}

function slugPreview(raw: string, label: string) {
  const source = raw.trim() || label.trim()
  return source
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9_-]+/g, "-")
    .replace(/-{2,}/g, "-")
    .replace(/^[-_]+|[-_]+$/g, "")
    .slice(0, 64)
}

function previewUtmUrl(form: ShortLinkForm) {
  const raw = form.targetUrl.trim()
  if (!raw) return ""
  try {
    const parsed = new URL(raw)
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return ""
    const pairs: [string, string][] = [
      ["utm_source", form.utmSource],
      ["utm_medium", form.utmMedium],
      ["utm_campaign", form.utmCampaign],
      ["utm_content", form.utmContent],
    ]
    for (const [k, v] of pairs) {
      const clean = v.trim()
      if (clean) parsed.searchParams.set(k, clean)
    }
    return parsed.toString()
  } catch {
    return ""
  }
}

export function TemplatesBoard({
  templates,
  links,
  platforms,
  publicBaseUrlConfigured,
  onRefresh,
  onUseTemplate,
  onInsertLink,
}: {
  templates: ContentTemplate[]
  links: ShortLink[]
  platforms: Platform[]
  publicBaseUrlConfigured: boolean
  onRefresh: () => Promise<void>
  onUseTemplate: (template: ContentTemplate) => void
  onInsertLink: (link: ShortLink, field: "caption" | "firstComment") => void
}) {
  const [tab, setTab] = useState<"templates" | "links">("templates")
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [copiedId, setCopiedId] = useState<string | null>(null)

  const [tplSearch, setTplSearch] = useState("")
  const [tplKindFilter, setTplKindFilter] = useState<TemplateKind | "all">(
    "all"
  )
  const [tplNicheFilter, setTplNicheFilter] = useState("all")
  const [tplPlatformFilter, setTplPlatformFilter] = useState("all")
  const [tplFormOpen, setTplFormOpen] = useState(false)
  const [tplForm, setTplForm] =
    useState<ContentTemplateForm>(EMPTY_TEMPLATE_FORM)

  const [lnkSearch, setLnkSearch] = useState("")
  const [lnkNicheFilter, setLnkNicheFilter] = useState("all")
  const [lnkStatusFilter, setLnkStatusFilter] = useState<
    "all" | "active" | "inactive"
  >("all")
  const [lnkFormOpen, setLnkFormOpen] = useState(false)
  const [lnkForm, setLnkForm] = useState<ShortLinkForm>(EMPTY_LINK_FORM)

  const allNiches = useMemo(() => {
    const unique = new Set<string>(DEFAULT_NICHES)
    for (const tpl of templates) {
      if (tpl.niche) unique.add(tpl.niche)
    }
    for (const lnk of links) {
      if (lnk.niche) unique.add(lnk.niche)
    }
    return [...unique]
  }, [templates, links])

  const filteredTemplates = useMemo(() => {
    const query = tplSearch.trim().toLowerCase()
    return templates.filter((item) => {
      if (tplKindFilter !== "all" && item.kind !== tplKindFilter) return false
      if (
        tplNicheFilter !== "all" &&
        item.niche.toLowerCase() !== tplNicheFilter.toLowerCase()
      ) {
        return false
      }
      if (
        tplPlatformFilter !== "all" &&
        item.platform !== "all" &&
        item.platform !== tplPlatformFilter
      ) {
        return false
      }
      if (!query) return true
      return `${item.name} ${item.niche} ${item.content} ${item.tags.join(" ")}`
        .toLowerCase()
        .includes(query)
    })
  }, [templates, tplSearch, tplKindFilter, tplNicheFilter, tplPlatformFilter])

  const filteredLinks = useMemo(() => {
    const query = lnkSearch.trim().toLowerCase()
    return links.filter((item) => {
      if (
        lnkNicheFilter !== "all" &&
        item.niche.toLowerCase() !== lnkNicheFilter.toLowerCase()
      ) {
        return false
      }
      if (lnkStatusFilter === "active" && !item.active) return false
      if (lnkStatusFilter === "inactive" && item.active) return false
      if (!query) return true
      return `${item.label} ${item.slug} ${item.niche} ${item.targetUrl} ${item.utmCampaign}`
        .toLowerCase()
        .includes(query)
    })
  }, [links, lnkSearch, lnkNicheFilter, lnkStatusFilter])

  const totalUses = templates.reduce((sum, t) => sum + t.usageCount, 0)
  const totalClicks = links.reduce((sum, l) => sum + l.clickCount, 0)
  const activeLinksCount = links.filter((l) => l.active).length
  const liveSlug = slugPreview(lnkForm.slug, lnkForm.label)
  const liveUtm = previewUtmUrl(lnkForm)

  async function copyText(id: string, value: string) {
    try {
      await navigator.clipboard.writeText(value)
      setCopiedId(id)
      window.setTimeout(() => {
        setCopiedId((current) => (current === id ? null : current))
      }, 1500)
    } catch {
      setError("Gagal menyalin ke clipboard.")
    }
  }

  function openNewTemplate() {
    setTplForm({ ...EMPTY_TEMPLATE_FORM })
    setError(null)
    setTplFormOpen(true)
  }

  function openEditTemplate(item: ContentTemplate) {
    setTplForm({
      id: item.id,
      kind: item.kind,
      name: item.name,
      niche: item.niche,
      platform: item.platform,
      content: item.content,
      tagsText: item.tags.join(", "),
    })
    setError(null)
    setTplFormOpen(true)
  }

  async function handleSaveTemplate() {
    if (!tplForm.name.trim()) return setError("Nama template wajib diisi.")
    if (!tplForm.content.trim()) return setError("Isi template wajib diisi.")
    setBusy(true)
    setError(null)
    try {
      await saveContentTemplate(
        {
          kind: tplForm.kind,
          name: tplForm.name.trim(),
          niche: tplForm.niche.trim() || "Umum",
          platform: tplForm.platform,
          content: tplForm.content,
          tags: tplForm.tagsText,
        },
        tplForm.id
      )
      setTplFormOpen(false)
      setTplForm({ ...EMPTY_TEMPLATE_FORM })
      await onRefresh()
    } catch (reason) {
      setError(
        reason instanceof Error ? reason.message : "Gagal menyimpan template."
      )
    } finally {
      setBusy(false)
    }
  }

  async function handleDeleteTemplate(item: ContentTemplate) {
    if (!window.confirm(`Hapus template "${item.name}"?`)) return
    setBusy(true)
    setError(null)
    try {
      await deleteContentTemplate(item.id)
      await onRefresh()
    } catch (reason) {
      setError(
        reason instanceof Error ? reason.message : "Gagal menghapus template."
      )
    } finally {
      setBusy(false)
    }
  }

  function openNewLink() {
    setLnkForm({ ...EMPTY_LINK_FORM })
    setError(null)
    setLnkFormOpen(true)
  }

  function openEditLink(item: ShortLink) {
    setLnkForm({
      id: item.id,
      label: item.label,
      slug: item.slug,
      niche: item.niche,
      targetUrl: item.targetUrl,
      utmSource: item.utmSource,
      utmMedium: item.utmMedium,
      utmCampaign: item.utmCampaign,
      utmContent: item.utmContent,
      active: item.active,
    })
    setError(null)
    setLnkFormOpen(true)
  }

  async function handleSaveLink() {
    if (!lnkForm.label.trim()) return setError("Label link wajib diisi.")
    if (!lnkForm.targetUrl.trim()) return setError("URL tujuan wajib diisi.")
    setBusy(true)
    setError(null)
    try {
      await saveShortLink(
        {
          label: lnkForm.label.trim(),
          slug: lnkForm.slug.trim(),
          niche: lnkForm.niche.trim() || "Umum",
          targetUrl: lnkForm.targetUrl.trim(),
          utmSource: lnkForm.utmSource.trim(),
          utmMedium: lnkForm.utmMedium.trim(),
          utmCampaign: lnkForm.utmCampaign.trim(),
          utmContent: lnkForm.utmContent.trim(),
          active: lnkForm.active,
        },
        lnkForm.id
      )
      setLnkFormOpen(false)
      setLnkForm({ ...EMPTY_LINK_FORM })
      await onRefresh()
    } catch (reason) {
      setError(
        reason instanceof Error ? reason.message : "Gagal menyimpan short link."
      )
    } finally {
      setBusy(false)
    }
  }

  async function handleToggleLink(item: ShortLink) {
    setBusy(true)
    setError(null)
    try {
      await saveShortLink({ active: !item.active }, item.id)
      await onRefresh()
    } catch (reason) {
      setError(
        reason instanceof Error
          ? reason.message
          : "Gagal memperbarui status link."
      )
    } finally {
      setBusy(false)
    }
  }

  async function handleDeleteLink(item: ShortLink) {
    if (!window.confirm(`Hapus short link "/r/${item.slug}"?`)) return
    setBusy(true)
    setError(null)
    try {
      await deleteShortLink(item.id)
      await onRefresh()
    } catch (reason) {
      setError(
        reason instanceof Error ? reason.message : "Gagal menghapus short link."
      )
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="space-y-4">
      <datalist id="library-niche-options">
        {allNiches.map((niche) => (
          <option key={niche} value={niche} />
        ))}
      </datalist>

      <div className="flex flex-wrap items-center justify-between gap-3">
        <div
          className="flex rounded-md border p-1"
          role="tablist"
          aria-label="Bagian template dan tautan"
        >
          <Button
            type="button"
            size="sm"
            role="tab"
            aria-selected={tab === "templates"}
            variant={tab === "templates" ? "secondary" : "ghost"}
            className="gap-2"
            onClick={() => {
              setTab("templates")
              setError(null)
            }}
          >
            <FileText className="size-4" />
            Template Konten ({templates.length})
          </Button>
          <Button
            type="button"
            size="sm"
            role="tab"
            aria-selected={tab === "links"}
            variant={tab === "links" ? "secondary" : "ghost"}
            className="gap-2"
            onClick={() => {
              setTab("links")
              setError(null)
            }}
          >
            <Link2 className="size-4" />
            UTM & Short Link ({links.length})
          </Button>
        </div>
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={busy}
          title="Muat ulang daftar template dan short link"
          onClick={() => void onRefresh()}
        >
          <RefreshCw
            className={
              busy ? "size-4 animate-spin motion-reduce:animate-none" : "size-4"
            }
          />
          Muat Ulang Daftar
        </Button>
      </div>

      {error && (
        <Card className="border-destructive">
          <CardContent className="text-sm text-destructive" role="alert">
            {error}
          </CardContent>
        </Card>
      )}

      {tab === "templates" ? (
        <div className="space-y-4">
          <div className="grid gap-3 sm:grid-cols-3">
            <Card>
              <CardContent>
                <p className="text-xs text-muted-foreground">Total Template</p>
                <p className="mt-1 text-2xl font-semibold tabular-nums">
                  {templates.length}
                </p>
              </CardContent>
            </Card>
            <Card>
              <CardContent>
                <p className="text-xs text-muted-foreground">Niche Aktif</p>
                <p className="mt-1 text-2xl font-semibold tabular-nums">
                  {
                    new Set(
                      templates.map((t) => t.niche.toLowerCase()).filter(Boolean)
                    ).size
                  }
                </p>
              </CardContent>
            </Card>
            <Card>
              <CardContent>
                <p className="text-xs text-muted-foreground">Total Pemakaian</p>
                <p className="mt-1 text-2xl font-semibold tabular-nums">
                  {totalUses}
                </p>
              </CardContent>
            </Card>
          </div>

          <Card>
            <CardContent className="flex flex-wrap items-center gap-3">
              <Input
                className="min-w-0 flex-1 sm:max-w-xs"
                type="search"
                placeholder="Cari template, isi, atau tag..."
                value={tplSearch}
                onChange={(event) => setTplSearch(event.target.value)}
              />
              <select
                aria-label="Filter tipe template"
                className={SELECT_CLASS}
                value={tplKindFilter}
                onChange={(event) =>
                  setTplKindFilter(event.target.value as TemplateKind | "all")
                }
              >
                <option value="all">Semua tipe</option>
                {(Object.keys(TEMPLATE_KIND_LABELS) as TemplateKind[]).map(
                  (kind) => (
                    <option key={kind} value={kind}>
                      {TEMPLATE_KIND_LABELS[kind]}
                    </option>
                  )
                )}
              </select>
              <select
                aria-label="Filter niche template"
                className={SELECT_CLASS}
                value={tplNicheFilter}
                onChange={(event) => setTplNicheFilter(event.target.value)}
              >
                <option value="all">Semua niche</option>
                {allNiches.map((niche) => (
                  <option key={niche} value={niche}>
                    {niche}
                  </option>
                ))}
              </select>
              <select
                aria-label="Filter platform template"
                className={SELECT_CLASS}
                value={tplPlatformFilter}
                onChange={(event) => setTplPlatformFilter(event.target.value)}
              >
                <option value="all">Semua platform</option>
                {platforms.map((platform) => (
                  <option key={platform.id} value={platform.id}>
                    {platform.label}
                  </option>
                ))}
              </select>
              <Button
                type="button"
                className="ml-auto"
                onClick={openNewTemplate}
              >
                <Plus className="size-4" />
                Tambah Template
              </Button>
            </CardContent>
          </Card>

          {tplFormOpen && (
            <Card className="border-primary/40">
              <CardHeader>
                <CardTitle className="text-base">
                  {tplForm.id ? "Edit Template Konten" : "Template Konten Baru"}
                </CardTitle>
              </CardHeader>
              <CardContent className="space-y-3">
                <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
                  <div className="grid gap-1.5 sm:col-span-2">
                    <Label htmlFor="tpl-name">Nama Template</Label>
                    <Input
                      id="tpl-name"
                      value={tplForm.name}
                      maxLength={100}
                      placeholder="Misal: Hook Tutorial Cepat"
                      onChange={(event) =>
                        setTplForm({ ...tplForm, name: event.target.value })
                      }
                    />
                  </div>
                  <div className="grid gap-1.5">
                    <Label htmlFor="tpl-kind">Tipe</Label>
                    <select
                      id="tpl-kind"
                      className={SELECT_CLASS}
                      value={tplForm.kind}
                      onChange={(event) =>
                        setTplForm({
                          ...tplForm,
                          kind: event.target.value as TemplateKind,
                        })
                      }
                    >
                      {(
                        Object.keys(TEMPLATE_KIND_LABELS) as TemplateKind[]
                      ).map((kind) => (
                        <option key={kind} value={kind}>
                          {TEMPLATE_KIND_LABELS[kind]}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div className="grid gap-1.5">
                    <Label htmlFor="tpl-platform">Platform</Label>
                    <select
                      id="tpl-platform"
                      className={SELECT_CLASS}
                      value={tplForm.platform}
                      onChange={(event) =>
                        setTplForm({ ...tplForm, platform: event.target.value })
                      }
                    >
                      <option value="all">Semua platform</option>
                      {platforms.map((platform) => (
                        <option key={platform.id} value={platform.id}>
                          {platform.label}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>

                <div className="grid gap-3 sm:grid-cols-2">
                  <div className="grid gap-1.5">
                    <Label htmlFor="tpl-niche">Niche / Pilar</Label>
                    <Input
                      id="tpl-niche"
                      list="library-niche-options"
                      maxLength={60}
                      value={tplForm.niche}
                      placeholder="Edukasi Teknologi"
                      onChange={(event) =>
                        setTplForm({ ...tplForm, niche: event.target.value })
                      }
                    />
                  </div>
                  <div className="grid gap-1.5">
                    <Label htmlFor="tpl-tags">Tag (pisahkan koma)</Label>
                    <Input
                      id="tpl-tags"
                      value={tplForm.tagsText}
                      placeholder="reels, viral, edutech"
                      onChange={(event) =>
                        setTplForm({ ...tplForm, tagsText: event.target.value })
                      }
                    />
                  </div>
                </div>

                <div className="grid gap-1.5">
                  <div className="flex items-center justify-between">
                    <Label htmlFor="tpl-content">Isi Template</Label>
                    <span className="text-xs text-muted-foreground">
                      {tplForm.content.length}/10000
                    </span>
                  </div>
                  <Textarea
                    id="tpl-content"
                    rows={5}
                    maxLength={10000}
                    value={tplForm.content}
                    placeholder="Tulis hook, caption, CTA, kumpulan hashtag, atau komentar pertama..."
                    onChange={(event) =>
                      setTplForm({ ...tplForm, content: event.target.value })
                    }
                  />
                </div>

                <div className="flex flex-wrap justify-end gap-2 pt-1">
                  <Button
                    type="button"
                    variant="outline"
                    onClick={() => setTplFormOpen(false)}
                  >
                    Batal
                  </Button>
                  <Button
                    type="button"
                    disabled={busy}
                    onClick={() => void handleSaveTemplate()}
                  >
                    {busy ? "Menyimpan…" : "Simpan Template"}
                  </Button>
                </div>
              </CardContent>
            </Card>
          )}

          {filteredTemplates.length === 0 ? (
            <Card>
              <CardContent className="py-12 text-center text-sm text-muted-foreground">
                <p className="font-medium text-foreground">
                  Belum ada template yang cocok.
                </p>
                <p className="mt-1">
                  Buat template hook, caption, CTA, hashtag, atau komentar
                  pertama untuk dipakai ulang di Composer.
                </p>
              </CardContent>
            </Card>
          ) : (
            <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
              {filteredTemplates.map((item) => (
                <Card key={item.id} className="flex flex-col">
                  <CardHeader className="space-y-2 pb-3">
                    <div className="flex items-start justify-between gap-2">
                      <CardTitle className="text-base leading-snug">
                        {item.name}
                      </CardTitle>
                      <span className="shrink-0 text-xs text-muted-foreground">
                        {item.usageCount}× dipakai
                      </span>
                    </div>
                    <div className="flex flex-wrap gap-1.5">
                      <Badge variant="default">
                        {TEMPLATE_KIND_LABELS[item.kind]}
                      </Badge>
                      <Badge variant="secondary">{item.niche}</Badge>
                      <Badge variant="outline">
                        {item.platform === "all"
                          ? "Semua Platform"
                          : (platforms.find((p) => p.id === item.platform)
                              ?.label ?? item.platform)}
                      </Badge>
                    </div>
                  </CardHeader>
                  <CardContent className="flex flex-1 flex-col gap-3">
                    <p className="line-clamp-4 flex-1 rounded-md bg-muted/50 p-3 text-xs whitespace-pre-wrap text-foreground">
                      {item.content}
                    </p>
                    {item.tags.length > 0 && (
                      <div className="flex flex-wrap gap-1">
                        {item.tags.map((tag) => (
                          <span
                            key={tag}
                            className="rounded border px-1.5 py-0.5 text-[11px] text-muted-foreground"
                          >
                            #{tag.replace(/^#/, "")}
                          </span>
                        ))}
                      </div>
                    )}
                    <div className="flex flex-wrap items-center gap-1.5 border-t pt-3">
                      <Button
                        type="button"
                        size="sm"
                        onClick={() => onUseTemplate(item)}
                      >
                        Pakai di Composer
                      </Button>
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        aria-label={`Salin template ${item.name}`}
                        onClick={() => void copyText(item.id, item.content)}
                      >
                        {copiedId === item.id ? (
                          <Check className="size-3.5" />
                        ) : (
                          <Copy className="size-3.5" />
                        )}
                      </Button>
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        aria-label={`Edit template ${item.name}`}
                        onClick={() => openEditTemplate(item)}
                      >
                        <Pencil className="size-3.5" />
                      </Button>
                      <Button
                        type="button"
                        size="sm"
                        variant="ghost"
                        className="ml-auto text-destructive hover:text-destructive"
                        aria-label={`Hapus template ${item.name}`}
                        disabled={busy}
                        onClick={() => void handleDeleteTemplate(item)}
                      >
                        <Trash2 className="size-3.5" />
                      </Button>
                    </div>
                  </CardContent>
                </Card>
              ))}
            </div>
          )}
        </div>
      ) : (
        <div className="space-y-4">
          {!publicBaseUrlConfigured && (
            <Card className="border-warning/40 bg-warning/5">
              <CardContent className="text-xs text-foreground">
                <span className="font-medium">Info domain publik:</span>{" "}
                <code>PUBLIC_BASE_URL</code> HTTPS belum dikonfigurasi di{" "}
                <code>.env</code>, sehingga short link ditampilkan sebagai path
                relatif <code>/r/&lt;slug&gt;</code>. Redirect tetap aktif di
                server ini.
              </CardContent>
            </Card>
          )}

          <div className="grid gap-3 sm:grid-cols-3">
            <Card>
              <CardContent>
                <p className="text-xs text-muted-foreground">Total Link</p>
                <p className="mt-1 text-2xl font-semibold tabular-nums">
                  {links.length}
                </p>
              </CardContent>
            </Card>
            <Card>
              <CardContent>
                <p className="text-xs text-muted-foreground">Link Aktif</p>
                <p className="mt-1 text-2xl font-semibold tabular-nums">
                  {activeLinksCount}
                </p>
              </CardContent>
            </Card>
            <Card>
              <CardContent>
                <p className="text-xs text-muted-foreground">Total Klik</p>
                <p className="mt-1 text-2xl font-semibold tabular-nums">
                  {totalClicks}
                </p>
              </CardContent>
            </Card>
          </div>

          <Card>
            <CardContent className="flex flex-wrap items-center gap-3">
              <Input
                className="min-w-0 flex-1 sm:max-w-xs"
                type="search"
                placeholder="Cari label, slug, kampanye, URL..."
                value={lnkSearch}
                onChange={(event) => setLnkSearch(event.target.value)}
              />
              <select
                aria-label="Filter niche link"
                className={SELECT_CLASS}
                value={lnkNicheFilter}
                onChange={(event) => setLnkNicheFilter(event.target.value)}
              >
                <option value="all">Semua niche</option>
                {allNiches.map((niche) => (
                  <option key={niche} value={niche}>
                    {niche}
                  </option>
                ))}
              </select>
              <select
                aria-label="Filter status link"
                className={SELECT_CLASS}
                value={lnkStatusFilter}
                onChange={(event) =>
                  setLnkStatusFilter(
                    event.target.value as "all" | "active" | "inactive"
                  )
                }
              >
                <option value="all">Semua status</option>
                <option value="active">Aktif</option>
                <option value="inactive">Nonaktif</option>
              </select>
              <Button type="button" className="ml-auto" onClick={openNewLink}>
                <Plus className="size-4" />
                Buat Short Link
              </Button>
            </CardContent>
          </Card>

          {lnkFormOpen && (
            <Card className="border-primary/40">
              <CardHeader>
                <CardTitle className="text-base">
                  {lnkForm.id
                    ? "Edit Short Link & UTM"
                    : "Short Link & UTM Baru"}
                </CardTitle>
              </CardHeader>
              <CardContent className="space-y-3">
                <div className="grid gap-3 sm:grid-cols-3">
                  <div className="grid gap-1.5">
                    <Label htmlFor="lnk-label">Label</Label>
                    <Input
                      id="lnk-label"
                      maxLength={120}
                      value={lnkForm.label}
                      placeholder="Misal: Katalog Produk Mei"
                      onChange={(event) =>
                        setLnkForm({ ...lnkForm, label: event.target.value })
                      }
                    />
                  </div>
                  <div className="grid gap-1.5">
                    <Label htmlFor="lnk-slug">Slug (opsional)</Label>
                    <Input
                      id="lnk-slug"
                      className="font-mono"
                      maxLength={64}
                      value={lnkForm.slug}
                      placeholder="otomatis-dari-label"
                      onChange={(event) =>
                        setLnkForm({ ...lnkForm, slug: event.target.value })
                      }
                    />
                  </div>
                  <div className="grid gap-1.5">
                    <Label htmlFor="lnk-niche">Niche / Pilar</Label>
                    <Input
                      id="lnk-niche"
                      list="library-niche-options"
                      maxLength={60}
                      value={lnkForm.niche}
                      placeholder="Edukasi Teknologi"
                      onChange={(event) =>
                        setLnkForm({ ...lnkForm, niche: event.target.value })
                      }
                    />
                  </div>
                </div>

                <div className="grid gap-1.5">
                  <Label htmlFor="lnk-target">URL Tujuan (http/https)</Label>
                  <Input
                    id="lnk-target"
                    type="url"
                    value={lnkForm.targetUrl}
                    placeholder="https://contoh.com/produk"
                    onChange={(event) =>
                      setLnkForm({ ...lnkForm, targetUrl: event.target.value })
                    }
                  />
                </div>

                <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
                  <div className="grid gap-1.5">
                    <Label htmlFor="lnk-source">utm_source</Label>
                    <Input
                      id="lnk-source"
                      maxLength={120}
                      value={lnkForm.utmSource}
                      placeholder="instagram"
                      onChange={(event) =>
                        setLnkForm({
                          ...lnkForm,
                          utmSource: event.target.value,
                        })
                      }
                    />
                  </div>
                  <div className="grid gap-1.5">
                    <Label htmlFor="lnk-medium">utm_medium</Label>
                    <Input
                      id="lnk-medium"
                      maxLength={120}
                      value={lnkForm.utmMedium}
                      placeholder="social"
                      onChange={(event) =>
                        setLnkForm({
                          ...lnkForm,
                          utmMedium: event.target.value,
                        })
                      }
                    />
                  </div>
                  <div className="grid gap-1.5">
                    <Label htmlFor="lnk-campaign">utm_campaign</Label>
                    <Input
                      id="lnk-campaign"
                      maxLength={120}
                      value={lnkForm.utmCampaign}
                      placeholder="promo_ramadan"
                      onChange={(event) =>
                        setLnkForm({
                          ...lnkForm,
                          utmCampaign: event.target.value,
                        })
                      }
                    />
                  </div>
                  <div className="grid gap-1.5">
                    <Label htmlFor="lnk-content">utm_content</Label>
                    <Input
                      id="lnk-content"
                      maxLength={120}
                      value={lnkForm.utmContent}
                      placeholder="komentar_pertama"
                      onChange={(event) =>
                        setLnkForm({
                          ...lnkForm,
                          utmContent: event.target.value,
                        })
                      }
                    />
                  </div>
                </div>

                <div className="rounded-md bg-muted/50 p-3 text-xs">
                  <p className="text-muted-foreground">
                    Pratinjau redirect:{" "}
                    <span className="font-mono text-foreground">
                      /r/{liveSlug || "slug-link"}
                    </span>
                  </p>
                  <p className="mt-1 break-all text-muted-foreground">
                    URL UTM:{" "}
                    <span className="font-mono text-foreground">
                      {liveUtm || "Isi URL tujuan yang valid"}
                    </span>
                  </p>
                </div>

                <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                  <label className="flex items-center gap-2 text-sm">
                    <input
                      type="checkbox"
                      checked={lnkForm.active}
                      onChange={(event) =>
                        setLnkForm({
                          ...lnkForm,
                          active: event.target.checked,
                        })
                      }
                    />
                    Aktifkan redirect publik
                  </label>
                  <div className="flex gap-2">
                    <Button
                      type="button"
                      variant="outline"
                      onClick={() => setLnkFormOpen(false)}
                    >
                      Batal
                    </Button>
                    <Button
                      type="button"
                      disabled={busy}
                      onClick={() => void handleSaveLink()}
                    >
                      {busy ? "Menyimpan…" : "Simpan Link"}
                    </Button>
                  </div>
                </div>
              </CardContent>
            </Card>
          )}

          {filteredLinks.length === 0 ? (
            <Card>
              <CardContent className="py-12 text-center text-sm text-muted-foreground">
                <p className="font-medium text-foreground">
                  Belum ada short link yang cocok.
                </p>
                <p className="mt-1">
                  Buat tautan dengan parameter UTM untuk melacak klik dari
                  caption atau komentar pertama.
                </p>
              </CardContent>
            </Card>
          ) : (
            <div className="grid gap-4">
              {filteredLinks.map((item) => (
                <Card key={item.id}>
                  <CardContent className="space-y-3">
                    <div className="flex flex-wrap items-start justify-between gap-3">
                      <div className="min-w-0 flex-1 space-y-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <p className="font-medium">{item.label}</p>
                          <Badge
                            variant={item.active ? "default" : "secondary"}
                          >
                            {item.active ? "Aktif" : "Nonaktif"}
                          </Badge>
                          <Badge variant="outline">{item.niche}</Badge>
                          {item.utmCampaign && (
                            <Badge variant="secondary">
                              {item.utmCampaign}
                            </Badge>
                          )}
                        </div>
                        <p className="break-all font-mono text-xs text-primary">
                          {item.shortUrl}
                        </p>
                        <p className="break-all text-xs text-muted-foreground">
                          → {item.finalUrl}
                        </p>
                      </div>
                      <div className="shrink-0 text-right text-xs text-muted-foreground">
                        <p className="text-lg font-semibold text-foreground">
                          {item.clickCount} klik
                        </p>
                        <p>{formatDateTime(item.lastClickedAt)}</p>
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center gap-2 border-t pt-3">
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        onClick={() =>
                          void copyText(`short-${item.id}`, item.shortUrl)
                        }
                      >
                        {copiedId === `short-${item.id}` ? (
                          <Check className="size-3.5" />
                        ) : (
                          <Copy className="size-3.5" />
                        )}
                        Salin Short
                      </Button>
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        onClick={() =>
                          void copyText(`utm-${item.id}`, item.finalUrl)
                        }
                      >
                        {copiedId === `utm-${item.id}` ? (
                          <Check className="size-3.5" />
                        ) : (
                          <ExternalLink className="size-3.5" />
                        )}
                        Salin UTM
                      </Button>
                      <Button
                        type="button"
                        size="sm"
                        onClick={() => onInsertLink(item, "firstComment")}
                      >
                        Sisip ke Komentar
                      </Button>
                      <Button
                        type="button"
                        size="sm"
                        variant="secondary"
                        onClick={() => onInsertLink(item, "caption")}
                      >
                        Sisip ke Caption
                      </Button>
                      <label className="ml-auto flex items-center gap-2 text-xs">
                        <input
                          type="checkbox"
                          checked={item.active}
                          disabled={busy}
                          onChange={() => void handleToggleLink(item)}
                        />
                        Aktif
                      </label>
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        aria-label={`Edit link ${item.label}`}
                        onClick={() => openEditLink(item)}
                      >
                        <Pencil className="size-3.5" />
                      </Button>
                      <Button
                        type="button"
                        size="sm"
                        variant="ghost"
                        className="text-destructive hover:text-destructive"
                        aria-label={`Hapus link ${item.label}`}
                        disabled={busy}
                        onClick={() => void handleDeleteLink(item)}
                      >
                        <Trash2 className="size-3.5" />
                      </Button>
                    </div>
                  </CardContent>
                </Card>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  )
}
