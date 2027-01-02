import { Upload } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Textarea } from "@/components/ui/textarea"
import { productImageTypes, type ProductReference } from "@/lib/carousel"

export function CarouselProductReference({
  reference,
  references,
  busy,
  editAvailable,
  editInstruction,
  onUpload,
  onSelect,
  onUseOriginal,
  onEditInstruction,
  onGenerate,
  onEditActive,
}: {
  reference?: ProductReference
  references: ProductReference[]
  busy: boolean
  editAvailable: boolean
  editInstruction: string
  onUpload: (file: File) => void
  onSelect: (reference?: ProductReference) => void
  onUseOriginal: () => void
  onEditInstruction: (instruction: string) => void
  onGenerate: () => void
  onEditActive?: () => void
}) {
  return (
    <fieldset className="grid min-w-0 gap-3 border-t pt-3" disabled={busy}>
      <legend className="pr-2 text-sm font-medium">
        Foto referensi produk
      </legend>
      <div className="grid gap-3 sm:grid-cols-2">
        <label className="grid min-w-0 content-start gap-1 text-sm">
          <span>File foto</span>
          <input
            className="peer sr-only"
            type="file"
            aria-label="Unggah foto produk"
            accept={productImageTypes.join(",")}
            onChange={(event) => {
              const file = event.currentTarget.files?.[0]
              event.currentTarget.value = ""
              if (file) onUpload(file)
            }}
          />
          <span className="inline-flex h-9 w-fit cursor-pointer items-center gap-2 rounded-md border border-input bg-background px-3 font-medium peer-focus-visible:ring-2 peer-focus-visible:ring-ring peer-disabled:cursor-not-allowed peer-disabled:opacity-50 hover:bg-muted">
            <Upload aria-hidden className="size-4" />
            Unggah foto
          </span>
        </label>
        <label className="grid min-w-0 gap-1 text-sm">
          Pilih dari Pustaka Media
          <select
            className="h-9 w-full min-w-0 rounded-md border border-input bg-background px-2 text-sm text-foreground focus-visible:ring-2 focus-visible:ring-ring"
            value={reference?.id ?? ""}
            onChange={(event) =>
              onSelect(
                references.find((item) => item.id === event.target.value)
              )
            }
          >
            <option value="">Tanpa foto referensi</option>
            {references.map((item) => (
              <option key={item.id} value={item.id}>
                {item.name}
              </option>
            ))}
          </select>
        </label>
      </div>
      {reference && (
        <>
          <div className="flex min-w-0 flex-wrap items-center gap-3">
            <img
              className="size-20 rounded-md border bg-muted object-contain"
              src={reference.url}
              alt="Pratinjau foto referensi produk"
            />
            <div className="grid min-w-0 flex-1 justify-items-start gap-1">
              <span className="w-full text-sm break-words">
                {reference.name}
              </span>
              <Button size="sm" variant="ghost" onClick={() => onSelect()}>
                Lepas referensi
              </Button>
            </div>
          </div>
          <div className="flex flex-wrap gap-2">
            <Button variant="outline" onClick={onUseOriginal}>
              Pakai foto asli
            </Button>
            <Button
              variant="outline"
              disabled={!editAvailable || !editInstruction.trim()}
              onClick={onGenerate}
            >
              Buat gambar dari referensi
            </Button>
            {onEditActive && (
              <Button
                variant="outline"
                disabled={!editAvailable || !editInstruction.trim()}
                onClick={onEditActive}
              >
                Edit hasil AI aktif
              </Button>
            )}
          </div>
          {editAvailable && (
            <label className="grid gap-1 text-sm">
              Arahan edit foto produk
              <Textarea
                maxLength={500}
                value={editInstruction}
                placeholder="Contoh: ubah latar menjadi studio netral, pertahankan bentuk dan warna laptop."
                onChange={(event) => onEditInstruction(event.target.value)}
              />
            </label>
          )}
          <p className="text-xs text-muted-foreground">
            Foto asli diproses di browser. Pembuatan gambar dari referensi
            mengirim foto ke provider.
          </p>
        </>
      )}
    </fieldset>
  )
}
