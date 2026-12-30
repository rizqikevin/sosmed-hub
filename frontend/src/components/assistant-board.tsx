import { useEffect, useRef, useState, type FormEvent } from "react"
import {
  CheckCircle2,
  ExternalLink,
  Loader2,
  MessageSquare,
  Plus,
  Send,
  Sparkles,
  Trash2,
} from "lucide-react"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card"
import { Textarea } from "@/components/ui/textarea"
import type { useAssistant } from "@/hooks/use-assistant"
import {
  EXAMPLE_PROMPTS,
  REVISION_PROMPTS,
  formatItemDate,
  safeSourceUrl,
} from "@/lib/assistant"
import type {
  AssistantItem,
  AssistantMessage,
  AssistantSession,
  AssistantSource,
} from "@/lib/types"

export function AssistantBoard({
  assistant,
}: {
  assistant: ReturnType<typeof useAssistant>
}) {
  const {
    sessions,
    activeSession,
    chatBusy,
    confirmBusy,
    chatError,
    confirmError,
    notice,
    selectSession,
    newSession,
    deleteSession,
    sendMessage,
    confirmActivePlan,
  } = assistant
  const [draft, setDraft] = useState("")
  const inputRef = useRef<HTMLTextAreaElement>(null)
  const scrollRef = useRef<HTMLDivElement>(null)
  const [isAtBottom, setIsAtBottom] = useState(true)
  const messages = activeSession?.messages ?? []
  const hasActivePlan = Boolean(
    activeSession?.planId &&
      !activeSession.planConfirmed &&
      !activeSession.planStale
  )
  const prompts = hasActivePlan ? REVISION_PROMPTS : EXAMPLE_PROMPTS

  useEffect(() => {
    const element = scrollRef.current
    if (!element) return
    const handleScroll = () => {
      const atBottom =
        element.scrollHeight - element.scrollTop - element.clientHeight < 80
      setIsAtBottom(atBottom)
    }
    element.addEventListener("scroll", handleScroll, { passive: true })
    return () => element.removeEventListener("scroll", handleScroll)
  }, [])

  useEffect(() => {
    const element = scrollRef.current
    if (!element || !isAtBottom) return
    element.scrollTo({ top: element.scrollHeight, behavior: "smooth" })
  }, [messages.length, chatBusy, chatError, confirmError, notice, isAtBottom])

  function usePrompt(prompt: string) {
    setDraft(prompt)
    inputRef.current?.focus()
  }

  async function submitDraft() {
    const text = draft.trim()
    if (chatBusy || !text) return
    setIsAtBottom(true)
    const sent = await sendMessage(text)
    if (sent) setDraft("")
  }

  return (
    <div
      data-audit="assistant-board"
      className="grid min-w-0 gap-4 lg:grid-cols-[240px_minmax(0,1fr)]"
    >
      <Card className="min-w-0">
        <CardHeader className="flex-row items-center justify-between gap-2 space-y-0 border-b pb-3">
          <CardTitle className="text-sm">Riwayat Sesi</CardTitle>
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={newSession}
            disabled={chatBusy}
            data-audit="assistant-new-session"
          >
            <Plus className="size-3.5" />
            Baru
          </Button>
        </CardHeader>
        <CardContent className="pt-3">
          <div className="flex gap-2 overflow-x-auto pb-1 lg:flex-col lg:overflow-visible lg:pb-0">
            {sessions.map((session) => {
              const selected = session.id === activeSession?.id
              return (
                <div
                  key={session.id}
                  className="flex items-center gap-1 min-w-0 lg:w-full"
                >
                  <Button
                    type="button"
                    variant={selected ? "secondary" : "ghost"}
                    size="sm"
                    className="flex-1 min-w-0 justify-start gap-2 lg:w-full"
                    aria-current={selected ? "true" : undefined}
                    onClick={() => selectSession(session.id)}
                    data-audit="assistant-session"
                  >
                    <MessageSquare className="size-3.5" />
                    <span className="truncate">{session.title}</span>
                  </Button>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-xs"
                    aria-label={`Hapus sesi ${session.title}`}
                    className="shrink-0 text-muted-foreground hover:text-destructive"
                    disabled={chatBusy}
                    onClick={() => deleteSession(session.id)}
                  >
                    <Trash2 className="size-3.5" />
                  </Button>
                </div>
              )
            })}
          </div>
        </CardContent>
      </Card>

      <Card className="flex min-h-[min(75svh,720px)] min-w-0 flex-col">
        <CardHeader className="flex-row flex-wrap items-center justify-between gap-2 space-y-0 border-b py-3">
          <div className="flex items-center gap-2">
            <Sparkles className="size-4 text-primary" />
            <CardTitle className="text-sm">Asisten Konten AI</CardTitle>
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            {hasActivePlan && (
              <Badge variant="secondary">Mode revisi · rencana aktif</Badge>
            )}
            {activeSession?.planConfirmed && (
              <Badge variant="outline">Draft tersimpan</Badge>
            )}
            {activeSession?.planStale && (
              <Badge variant="destructive">Rencana kedaluwarsa</Badge>
            )}
          </div>
        </CardHeader>

        <CardContent
          ref={scrollRef}
          className="flex-1 space-y-4 overflow-y-auto py-4"
          aria-live="polite"
        >
          {messages.length === 0 ? (
            <div className="grid gap-4 py-4">
              <div className="space-y-1">
                <p className="font-medium">
                  Rancang 7 hari konten bersama asisten berbahasa Indonesia.
                </p>
                <p className="text-xs text-muted-foreground">
                  Pilih contoh prompt atau tulis topik Anda. Tinjau pratinjau per
                  hari dan sumber web sebelum menyimpan draft secara eksplisit.
                </p>
              </div>
              <div className="grid gap-2 sm:grid-cols-2">
                {EXAMPLE_PROMPTS.map((example) => (
                  <button
                    key={example.label}
                    type="button"
                    onClick={() => usePrompt(example.prompt)}
                    className="rounded-lg border p-3 text-left transition-[background-color,border-color,color] hover:bg-muted/50"
                    data-audit="assistant-example-prompt"
                  >
                    <p className="text-xs font-semibold">{example.label}</p>
                    <p className="mt-1 line-clamp-3 text-xs text-muted-foreground">
                      {example.prompt}
                    </p>
                  </button>
                ))}
              </div>
            </div>
          ) : (
            messages.map((message) => (
              <MessageBubble
                key={message.id}
                message={message}
                session={activeSession}
                chatBusy={chatBusy}
                confirmBusy={confirmBusy}
                onConfirm={() => void confirmActivePlan()}
              />
            ))
          )}

          {chatBusy && (
            <div className="flex items-center gap-2 text-xs text-muted-foreground" role="status">
              <Loader2 className="size-4 animate-spin" />
              Asisten sedang menyusun jawaban…
            </div>
          )}
          {chatError && (
            <p
              className="rounded-md border border-destructive/30 bg-destructive/10 px-3 py-2 text-sm text-destructive"
              role="alert"
              data-audit="assistant-error"
            >
              {chatError}
            </p>
          )}
          {confirmError && (
            <p
              className="rounded-md border border-destructive/30 bg-destructive/10 px-3 py-2 text-sm text-destructive"
              role="alert"
              data-audit="assistant-confirm-error"
            >
              {confirmError}
            </p>
          )}
          {notice && (
            <p
              className="rounded-md border border-primary/30 bg-primary/5 px-3 py-2 text-sm"
              role="status"
              data-audit="assistant-notice"
            >
              {notice}
            </p>
          )}
        </CardContent>

        <div className="space-y-2 border-t p-3">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="text-xs text-muted-foreground">
              {hasActivePlan ? "Contoh revisi:" : "Contoh prompt 7 hari:"}
            </span>
            {prompts.map((example) => (
              <Button
                key={example.label}
                type="button"
                variant="outline"
                size="xs"
                onClick={() => usePrompt(example.prompt)}
                disabled={chatBusy}
                data-audit="assistant-prompt-chip"
              >
                {example.label}
              </Button>
            ))}
          </div>
          <form
            onSubmit={(event: FormEvent<HTMLFormElement>) => {
              event.preventDefault()
              void submitDraft()
            }}
            className="flex items-end gap-2"
          >
            <Textarea
              ref={inputRef}
              value={draft}
              onChange={(event) => setDraft(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter" && !event.shiftKey) {
                  event.preventDefault()
                  void submitDraft()
                }
              }}
              placeholder={
                hasActivePlan
                  ? "Tulis revisi untuk rencana 7 hari ini… (Enter kirim, Shift+Enter baris baru)"
                  : "Tulis topik atau minta rencana konten 7 hari… (Enter kirim, Shift+Enter baris baru)"
              }
              maxLength={4000}
              rows={2}
              disabled={chatBusy}
              aria-label="Pesan ke asisten AI"
              data-audit="assistant-input"
              className="min-h-14 flex-1 resize-none"
            />
            <Button
              type="submit"
              disabled={chatBusy || !draft.trim()}
              aria-label={hasActivePlan ? "Kirim revisi" : "Kirim pesan"} data-audit="assistant-send"
            >
              {chatBusy ? (
                <Loader2 className="size-4 animate-spin" />
              ) : (
                <Send className="size-4" />
              )}
              <span className="hidden sm:inline">
                {chatBusy ? "Mengirim…" : hasActivePlan ? "Revisi" : "Kirim"}
              </span>
            </Button>
          </form>
          <p className="text-xs text-muted-foreground">
            Asisten hanya memberi saran. Tujuh draft dibuat hanya setelah Anda
            menekan tombol konfirmasi; tidak ada penjadwalan atau publikasi
            otomatis.
          </p>
        </div>
      </Card>
    </div>
  )
}

function MessageBubble({
  message,
  session,
  chatBusy,
  confirmBusy,
  onConfirm,
}: {
  message: AssistantMessage
  session: AssistantSession | null
  chatBusy: boolean
  confirmBusy: boolean
  onConfirm: () => void
}) {
  const isUser = message.role === "user"
  const belongsToActivePlan = Boolean(
    !isUser && session?.planId && message.planId === session.planId
  )
  const canConfirm = Boolean(
    belongsToActivePlan &&
      session &&
      !session.planConfirmed &&
      !session.planStale
  )
  const saved = Boolean(!isUser && message.confirmed)

  return (
    <div className={`flex ${isUser ? "justify-end" : "justify-start"}`}>
      <div
        className={`min-w-0 max-w-full text-sm [overflow-wrap:anywhere] ${
          isUser ? "rounded-xl bg-primary px-3 py-2.5 text-primary-foreground sm:max-w-[88%]" : "w-full"
        }`}
      >
        <div className="flex items-center gap-2 text-xs opacity-80">
          <span>{isUser ? "Anda" : "Asisten AI"}</span>
          <span>
            {new Date(message.createdAt).toLocaleTimeString("id-ID", {
              hour: "2-digit",
              minute: "2-digit",
            })}
          </span>
        </div>
        <p className="mt-1 whitespace-pre-wrap break-words">
          {message.content || "(Tidak ada teks)"}
        </p>
        {!isUser && <SourceLinks sources={message.sources} />}
        {!isUser && Boolean(message.items?.length) && (
          <div className="mt-3">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-base font-semibold">Pratinjau per hari</span>
              <Badge variant="outline">{message.items?.length} hari</Badge>
            </div>
            <PlanPreview items={message.items ?? []} />
          </div>
        )}
        {!isUser &&
          (canConfirm || saved || (session?.planStale && belongsToActivePlan)) && (
            <div className="mt-3 flex flex-wrap items-center gap-2 border-t pt-3">
              {canConfirm && (
                <>
                  <Button
                    type="button"
                    size="sm"
                    onClick={onConfirm}
                    disabled={confirmBusy || chatBusy}
                    className="h-auto min-h-11 whitespace-normal px-3" data-audit="assistant-confirm"
                  >
                    {confirmBusy ? (
                      <Loader2 className="size-4 animate-spin" />
                    ) : (
                      <CheckCircle2 className="size-4" />
                    )}
                    {confirmBusy
                      ? "Menyimpan 7 draft…"
                      : "Konfirmasi & Simpan 7 Draft"}
                  </Button>
                  <span className="text-xs text-muted-foreground">
                    Draft disimpan tanpa jadwal dan tidak terbit otomatis.
                  </span>
                </>
              )}
              {saved && <Badge variant="secondary">7 draft tersimpan</Badge>}
              {session?.planStale && belongsToActivePlan && (
                <span className="text-xs text-muted-foreground">
                  Rencana ini sudah kedaluwarsa atau direvisi. Kirim pesan baru
                  untuk membuat rencana.
                </span>
              )}
            </div>
          )}
      </div>
    </div>
  )
}

function PlanPreview({ items }: { items: AssistantItem[] }) {
  return (
    <div
      className="mt-2 divide-y border-y"
      data-audit="assistant-preview"
    >
      {items.map((item, index) => (
        <article
          key={`${item.date}-${index}`}
          className="py-4"
        >
          <div className="flex flex-wrap items-center gap-1.5">
            <Badge variant="secondary">Hari {index + 1}</Badge>
            <span className="text-xs font-medium">
              {formatItemDate(item.date)}
            </span>
          </div>
          <p className="mt-1.5 text-sm font-semibold break-words">
            {item.title}
          </p>
          <p className="mt-1 max-w-[70ch] text-sm leading-relaxed whitespace-pre-wrap break-words">
            {item.caption}
          </p>
        </article>
      ))}
    </div>
  )
}

function SourceLinks({ sources }: { sources?: AssistantSource[] }) {
  const safe = (sources ?? [])
    .map((source) => ({ ...source, href: safeSourceUrl(source.url) }))
    .filter(
      (source): source is AssistantSource & { href: string } =>
        Boolean(source.href)
    )
  if (!safe.length) return null
  return (
    <div className="mt-3 border-t pt-2" data-audit="assistant-sources">
      <p className="text-xs font-medium text-muted-foreground">
        Sumber web
      </p>
      <ul className="mt-1 grid gap-1">
        {safe.map((source, index) => (
          <li key={`${source.href}-${index}`}>
            <a
              href={source.href}
              target="_blank"
              rel="noopener noreferrer nofollow"
              referrerPolicy="no-referrer"
              className="inline-flex items-start gap-1 break-all text-xs text-primary hover:underline"
            >
              <ExternalLink className="mt-0.5 size-3 shrink-0" />
              <span>{source.title}</span>
              <span className="text-muted-foreground">
                ({new URL(source.href).hostname})
              </span>
            </a>
          </li>
        ))}
      </ul>
    </div>
  )
}
