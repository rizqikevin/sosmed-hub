import { useEffect, useRef, useState, type FormEvent } from "react"
import {
  AlertTriangle,
  ArrowDown,
  ArrowRight,
  ArrowUp,
  Ban,
  CalendarClock,
  Check,
  CheckCircle2,
  Clock,
  Copy,
  ExternalLink,
  History,
  Loader2,
  MessageSquare,
  Plus,
  RotateCcw,
  ShieldAlert,
  Sparkles,
  Trash2,
  UserRound,
  XCircle,
  Zap,
} from "lucide-react"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Textarea } from "@/components/ui/textarea"
import type { useAssistant } from "@/hooks/use-assistant"
import type { DashboardView } from "@/hooks/use-dashboard"
import {
  EXAMPLE_PROMPTS,
  REVISION_PROMPTS,
  SHORTCUT_PROMPTS,
  formatItemDate,
  safeSourceUrl,
} from "@/lib/assistant"
import type {
  AssistantActionOutcome,
  AssistantActionProposal,
  AssistantItem,
  AssistantMessage,
  AssistantRisk,
  AssistantSession,
  AssistantSource,
} from "@/lib/types"

const VIEW_LABELS: Record<string, { view: DashboardView; label: string }> = {
  calendar: { view: "calendar", label: "Buka Kalender" },
  queue: { view: "queue", label: "Buka Antrean & Draft" },
  media: { view: "media", label: "Buka Pustaka Media" },
  accounts: { view: "accounts", label: "Buka Akun & Integrasi" },
  analytics: { view: "analytics", label: "Buka Aktivitas & Metrik" },
  importer: { view: "importer", label: "Buka Impor Paket" },
}

const RISK_META: Record<
  AssistantRisk,
  { label: string; variant: "outline" | "secondary" | "destructive" }
> = {
  low: { label: "Risiko rendah", variant: "outline" },
  medium: { label: "Risiko sedang", variant: "secondary" },
  high: { label: "Risiko tinggi", variant: "destructive" },
}

const PUBLISH_MODE_META: Record<
  string,
  { label: string; variant: "outline" | "secondary" | "destructive" }
> = {
  dry_run: { label: "Simulasi (dry-run)", variant: "outline" },
  webhook: { label: "Webhook", variant: "secondary" },
  live: { label: "LIVE", variant: "destructive" },
}

export function AssistantBoard({
  assistant,
  tzLabel = "WIB",
  onNavigate,
}: {
  assistant: ReturnType<typeof useAssistant>
  tzLabel?: string
  onNavigate?: (view: DashboardView) => void
}) {
  const {
    sessions,
    activeSession,
    chatBusy,
    confirmBusy,
    actionBusyId,
    shortcutBusyPlanId,
    chatError,
    confirmError,
    actionError,
    notice,
    selectSession,
    newSession,
    deleteSession,
    sendMessage,
    confirmActivePlan,
    requestPlanShortcut,
    confirmAction,
    cancelAction,
  } = assistant
  const [draft, setDraft] = useState("")
  const [historyOpen, setHistoryOpen] = useState(false)
  const inputRef = useRef<HTMLTextAreaElement>(null)
  const scrollRef = useRef<HTMLDivElement>(null)
  const [isAtBottom, setIsAtBottom] = useState(true)
  const messages = activeSession?.messages ?? []
  const activeSessionId = activeSession?.id ?? ""
  const anyBusy = Boolean(
    chatBusy || confirmBusy || actionBusyId || shortcutBusyPlanId
  )
  const hasActivePlan = Boolean(
    activeSession?.planId &&
    !activeSession.planConfirmed &&
    !activeSession.planStale
  )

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
    if (!element) return
    element.scrollTo({ top: element.scrollHeight, behavior: "auto" })
  }, [activeSessionId])

  useEffect(() => {
    const element = scrollRef.current
    if (!element || !isAtBottom) return
    element.scrollTo({ top: element.scrollHeight, behavior: "smooth" })
  }, [
    messages.length,
    chatBusy,
    actionBusyId,
    chatError,
    confirmError,
    actionError,
    notice,
    isAtBottom,
  ])

  useEffect(() => {
    const textarea = inputRef.current
    if (!textarea) return
    textarea.style.height = "auto"
    textarea.style.height = `${Math.min(textarea.scrollHeight, 144)}px`
  }, [draft])

  function applyPrompt(prompt: string) {
    setDraft(prompt)
    requestAnimationFrame(() => inputRef.current?.focus())
  }

  function scrollToBottom() {
    const element = scrollRef.current
    if (!element) return
    setIsAtBottom(true)
    element.scrollTo({ top: element.scrollHeight, behavior: "smooth" })
  }

  async function submitDraft() {
    const text = draft.trim()
    if (anyBusy || !text) return
    setIsAtBottom(true)
    const sent = await sendMessage(text)
    if (sent) setDraft("")
  }

  return (
    <div
      data-audit="assistant-board"
      className="flex h-[clamp(26rem,72dvh,54rem)] min-w-0 flex-col overflow-hidden rounded-xl border bg-card lg:flex-row"
    >
      <aside
        aria-label="Riwayat percakapan"
        className="flex min-h-0 shrink-0 flex-col border-b bg-muted/30 lg:w-56 lg:border-e lg:border-b-0"
      >
        <div className="flex items-center justify-between gap-2 px-3 py-2 lg:flex-col-reverse lg:items-stretch lg:gap-4 lg:pt-4">
          <Button
            type="button"
            size="sm"
            variant="ghost"
            className="lg:hidden"
            aria-controls="assistant-history"
            aria-expanded={historyOpen}
            onClick={() => setHistoryOpen(!historyOpen)}
          >
            <History className="size-3.5" /> Riwayat
          </Button>
          <h2 className="hidden px-2 text-xs font-medium text-muted-foreground lg:block">
            Riwayat percakapan
          </h2>
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => {
              newSession()
              setIsAtBottom(true)
              setHistoryOpen(false)
              inputRef.current?.focus()
            }}
            disabled={anyBusy}
            data-audit="assistant-new-session"
          >
            <Plus className="size-3.5" />
            Chat baru
          </Button>
        </div>
        <div
          id="assistant-history"
          className={`${historyOpen ? "block" : "hidden"} max-h-52 min-h-0 space-y-1 overflow-y-auto overscroll-contain px-2 pb-2 lg:block lg:max-h-none lg:flex-1`}
        >
          {sessions.map((session) => {
            const selected = session.id === activeSession?.id
            return (
              <div
                key={session.id}
                className="flex min-w-0 items-center gap-1 lg:w-full"
              >
                <Button
                  type="button"
                  variant={selected ? "secondary" : "ghost"}
                  size="sm"
                  className="min-w-0 flex-1 justify-start gap-2 lg:w-full"
                  aria-current={selected ? "true" : undefined}
                  disabled={anyBusy}
                  onClick={() => {
                    selectSession(session.id)
                    setIsAtBottom(true)
                    setHistoryOpen(false)
                    inputRef.current?.focus()
                  }}
                  data-audit="assistant-session"
                >
                  <MessageSquare className="size-3.5 shrink-0" />
                  <span className="truncate">{session.title}</span>
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-xs"
                  aria-label={`Hapus sesi ${session.title}`}
                  className="shrink-0 text-muted-foreground hover:text-destructive"
                  disabled={anyBusy}
                  onClick={() => deleteSession(session.id)}
                >
                  <Trash2 className="size-3.5" />
                </Button>
              </div>
            )
          })}
        </div>
      </aside>

      <section
        aria-label="Percakapan aktif"
        className="relative flex min-h-0 min-w-0 flex-1 flex-col"
      >
        <header className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b px-4 py-3">
          <div className="flex min-w-0 items-center gap-2">
            <Sparkles className="size-4 shrink-0 text-primary" />
            <h2 className="truncate text-sm font-semibold">
              {activeSession?.title || "Percakapan baru"}
            </h2>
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
        </header>

        <div
          ref={scrollRef}
          className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 sm:px-6"
          role="log"
          aria-label="Pesan percakapan"
          aria-live="polite"
          tabIndex={0}
        >
          <div className="mx-auto flex min-h-full max-w-2xl flex-col gap-6 py-6">
            {messages.length === 0 ? (
              <div className="my-auto space-y-5 text-center">
                <Sparkles
                  aria-hidden="true"
                  className="mx-auto size-8 text-primary"
                />
                <div className="space-y-2">
                  <h3 className="text-xl font-semibold tracking-tight sm:text-2xl">
                    Mau buat konten apa?
                  </h3>
                  <p className="mx-auto max-w-md text-sm text-muted-foreground">
                    Susun rencana 7 hari, revisi caption, atau jalankan shortcut
                    proyek (semua tetap menunggu konfirmasi Anda).
                  </p>
                </div>
                <div className="mx-auto grid max-w-lg grid-cols-1 gap-2 sm:grid-cols-2">
                  {EXAMPLE_PROMPTS.map((example) => (
                    <button
                      key={example.label}
                      type="button"
                      onClick={() => applyPrompt(example.prompt)}
                      className="rounded-xl border bg-background px-3.5 py-2.5 text-left transition-colors hover:bg-muted focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
                      data-audit="assistant-example-prompt"
                    >
                      <span className="block text-sm font-medium">
                        {example.label}
                      </span>
                      <span className="mt-0.5 line-clamp-2 block text-xs text-muted-foreground">
                        {example.prompt}
                      </span>
                    </button>
                  ))}
                </div>
                <div
                  className="mx-auto flex max-w-lg flex-wrap items-center justify-center gap-1.5"
                  aria-label="Contoh perintah shortcut"
                >
                  {SHORTCUT_PROMPTS.map((shortcut) => (
                    <Button
                      key={shortcut.label}
                      type="button"
                      variant="outline"
                      size="xs"
                      onClick={() => applyPrompt(shortcut.prompt)}
                      data-audit="assistant-shortcut-chip"
                    >
                      <Zap className="size-3" />
                      {shortcut.label}
                    </Button>
                  ))}
                </div>
              </div>
            ) : (
              messages.map((message) => (
                <MessageBubble
                  key={message.id}
                  message={message}
                  session={activeSession}
                  tzLabel={tzLabel}
                  chatBusy={chatBusy}
                  confirmBusy={confirmBusy}
                  actionBusyId={actionBusyId}
                  shortcutBusyPlanId={shortcutBusyPlanId}
                  onConfirm={() => void confirmActivePlan()}
                  onPlanShortcut={(planId, mode, timeHhmm) =>
                    void requestPlanShortcut(planId, mode, timeHhmm)
                  }
                  onConfirmAction={(actionId, acknowledge) =>
                    void confirmAction(actionId, acknowledge)
                  }
                  onCancelAction={(actionId) => void cancelAction(actionId)}
                  onNavigate={onNavigate}
                />
              ))
            )}

            {chatBusy && (
              <div
                className="flex items-center gap-2.5 text-xs text-muted-foreground"
                role="status"
              >
                <span className="grid size-8 shrink-0 place-items-center rounded-full bg-primary/10 text-primary">
                  <Loader2 className="size-4 animate-spin motion-reduce:animate-none" aria-hidden="true" />
                </span>
                <span>Asisten sedang menyusun jawaban…</span>
              </div>
            )}
            {chatError && (
              <div
                className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2 text-sm text-destructive"
                role="alert"
                data-audit="assistant-error"
              >
                <span className="min-w-0 flex-1 break-words">{chatError}</span>
                {draft.trim() && (
                  <Button
                    type="button"
                    variant="outline"
                    size="xs"
                    className="shrink-0 border-destructive/30 text-destructive hover:bg-destructive/15 hover:text-destructive"
                    disabled={anyBusy}
                    onClick={() => void submitDraft()}
                  >
                    <RotateCcw className="size-3" />
                    Coba lagi
                  </Button>
                )}
              </div>
            )}
            {confirmError && (
              <p
                className="rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2 text-sm text-destructive"
                role="alert"
                data-audit="assistant-confirm-error"
              >
                {confirmError}
              </p>
            )}
            {actionError && (
              <p
                className="rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2 text-sm text-destructive"
                role="alert"
                data-audit="assistant-action-error"
              >
                {actionError}
              </p>
            )}
            {notice && (
              <p
                className="rounded-lg border border-primary/30 bg-primary/5 px-3 py-2 text-sm"
                role="status"
                data-audit="assistant-notice"
              >
                {notice}
              </p>
            )}
          </div>
        </div>

        <div className="relative mx-auto w-full max-w-[45rem] shrink-0 space-y-2 px-4 pt-2 pb-3 sm:px-6">
          {!isAtBottom && messages.length > 0 && (
            <Button
              type="button"
              variant="outline"
              size="icon-sm"
              aria-label="Gulir ke pesan terbaru"
              onClick={scrollToBottom}
              className="absolute -top-9 left-1/2 -translate-x-1/2 rounded-full bg-background shadow-sm"
            >
              <ArrowDown className="size-4" />
            </Button>
          )}
          {hasActivePlan && (
            <div
              className="flex items-center gap-1.5 overflow-x-auto py-1"
              aria-label="Contoh revisi"
            >
              {REVISION_PROMPTS.map((example) => (
                <Button
                  key={example.label}
                  type="button"
                  variant="outline"
                  size="xs"
                  className="shrink-0"
                  onClick={() => applyPrompt(example.prompt)}
                  disabled={anyBusy}
                  data-audit="assistant-prompt-chip"
                >
                  {example.label}
                </Button>
              ))}
            </div>
          )}
          <form
            onSubmit={(event: FormEvent<HTMLFormElement>) => {
              event.preventDefault()
              void submitDraft()
            }}
            className="flex items-end gap-2 rounded-2xl border border-input bg-background p-2 focus-within:border-ring focus-within:ring-2 focus-within:ring-ring/30"
          >
            <Textarea
              ref={inputRef}
              value={draft}
              onChange={(event) => setDraft(event.target.value)}
              onKeyDown={(event) => {
                if (
                  event.key === "Enter" &&
                  !event.shiftKey &&
                  !event.nativeEvent.isComposing
                ) {
                  event.preventDefault()
                  void submitDraft()
                }
              }}
              placeholder={
                hasActivePlan
                  ? "Apa yang ingin diubah dari rencana ini?"
                  : "Kirim pesan atau perintah shortcut ke asisten…"
              }
              maxLength={4000}
              rows={1}
              disabled={chatBusy}
              aria-label="Pesan ke asisten AI"
              data-audit="assistant-input"
              className="max-h-36 min-h-10 flex-1 resize-none overflow-y-auto border-0 shadow-none focus-visible:ring-0 dark:bg-transparent"
            />
            <Button
              type="submit"
              size="icon"
              className="size-10 shrink-0 rounded-full"
              disabled={anyBusy || !draft.trim()}
              aria-label={hasActivePlan ? "Kirim revisi" : "Kirim pesan"}
              data-audit="assistant-send"
            >
              {chatBusy ? (
                <Loader2 className="size-4 animate-spin motion-reduce:animate-none" />
              ) : (
                <ArrowUp className="size-5" />
              )}
            </Button>
          </form>
          <p className="text-center text-xs text-muted-foreground">
            Enter kirim · Shift+Enter baris baru. Draft dan semua aksi proyek
            dijalankan hanya setelah konfirmasi.
          </p>
        </div>
      </section>
    </div>
  )
}

function MessageBubble({
  message,
  session,
  tzLabel,
  chatBusy,
  confirmBusy,
  actionBusyId,
  shortcutBusyPlanId,
  onConfirm,
  onPlanShortcut,
  onConfirmAction,
  onCancelAction,
  onNavigate,
}: {
  message: AssistantMessage
  session: AssistantSession | null
  tzLabel: string
  chatBusy: boolean
  confirmBusy: boolean
  actionBusyId: string | null
  shortcutBusyPlanId: string | null
  onConfirm: () => void
  onPlanShortcut: (
    planId: string,
    mode: "by_date" | "next_slot",
    timeHhmm?: string
  ) => void
  onConfirmAction: (actionId: string, acknowledge: boolean) => void
  onCancelAction: (actionId: string) => void
  onNavigate?: (view: DashboardView) => void
}) {
  const [copied, setCopied] = useState(false)
  const [scheduleTime, setScheduleTime] = useState("19:00")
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
  const canShortcutPlan = Boolean(saved && message.planId)
  const shortcutBusy = Boolean(
    canShortcutPlan && shortcutBusyPlanId === message.planId
  )
  const controlsLocked = Boolean(
    chatBusy || confirmBusy || actionBusyId || shortcutBusyPlanId
  )

  async function copyReply() {
    if (
      !message.content ||
      typeof navigator === "undefined" ||
      !navigator.clipboard
    )
      return
    try {
      await navigator.clipboard.writeText(message.content)
      setCopied(true)
      window.setTimeout(() => setCopied(false), 1800)
    } catch {
      // Clipboard API tidak tersedia atau ditolak browser.
    }
  }

  return (
    <div
      className={`flex items-start gap-2.5 ${isUser ? "justify-end" : "justify-start"}`}
    >
      {!isUser && (
        <span className="grid size-8 shrink-0 place-items-center rounded-full bg-primary/10 text-primary">
          <Sparkles className="size-4" aria-hidden="true" />
        </span>
      )}
      <div
        className={`max-w-full min-w-0 text-sm [overflow-wrap:anywhere] ${
          isUser
            ? "max-w-[80%] rounded-2xl rounded-se-sm bg-secondary px-4 py-2.5 text-secondary-foreground"
            : "flex-1 py-1"
        }`}
      >
        <div className="flex items-center gap-2 text-xs text-muted-foreground">
          <span>{isUser ? "Anda" : "Asisten AI"}</span>
          <span>
            {new Date(message.createdAt).toLocaleTimeString("id-ID", {
              hour: "2-digit",
              minute: "2-digit",
            })}
          </span>
          {!isUser && message.content && (
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              aria-label={copied ? "Jawaban disalin" : "Salin jawaban"}
              className="ml-auto text-muted-foreground hover:text-foreground"
              onClick={() => void copyReply()}
            >
              {copied ? (
                <Check className="size-3.5 text-primary" />
              ) : (
                <Copy className="size-3.5" />
              )}
            </Button>
          )}
        </div>
        <p className="mt-1 leading-relaxed break-words whitespace-pre-wrap">
          {message.content || "(Tidak ada teks)"}
        </p>
        {!isUser && <SourceLinks sources={message.sources} />}
        {!isUser && Boolean(message.items?.length) && (
          <div className="mt-3">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-base font-semibold">
                Pratinjau per hari
              </span>
              <Badge variant="outline">{message.items?.length} hari</Badge>
            </div>
            <PlanPreview items={message.items ?? []} />
          </div>
        )}
        {!isUser &&
          (canConfirm ||
            saved ||
            (session?.planStale && belongsToActivePlan)) && (
            <div className="mt-3 space-y-2.5 border-t pt-3">
              <div className="flex flex-wrap items-center gap-2">
                {canConfirm && (
                  <>
                    <Button
                      type="button"
                      size="sm"
                      onClick={onConfirm}
                      disabled={controlsLocked}
                      className="h-auto min-h-11 px-3 whitespace-normal"
                      data-audit="assistant-confirm"
                    >
                      {confirmBusy ? (
                        <Loader2 className="size-4 animate-spin motion-reduce:animate-none" />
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
                    Rencana ini sudah kedaluwarsa atau direvisi. Kirim pesan
                    baru untuk membuat rencana.
                  </span>
                )}
              </div>

              {canShortcutPlan && message.planId && (
                <div
                  className="flex flex-wrap items-center gap-2 rounded-lg border bg-muted/30 px-3 py-2"
                  data-audit="assistant-plan-shortcuts"
                >
                  <label className="inline-flex items-center gap-1.5 text-xs text-muted-foreground">
                    <span>Jam ({tzLabel})</span>
                    <input
                      type="time"
                      value={scheduleTime}
                      disabled={controlsLocked}
                      onChange={(event) => setScheduleTime(event.target.value)}
                      aria-label={`Jam jadwal ${tzLabel}`}
                      className="h-8 rounded-md border border-input bg-background px-2 text-xs text-foreground outline-none focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/50"
                      data-audit="assistant-shortcut-time"
                    />
                  </label>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    disabled={controlsLocked}
                    onClick={() =>
                      onPlanShortcut(message.planId!, "by_date", scheduleTime)
                    }
                    data-audit="assistant-shortcut-by-date"
                  >
                    {shortcutBusy ? (
                      <Loader2 className="size-3.5 animate-spin motion-reduce:animate-none" />
                    ) : (
                      <CalendarClock className="size-3.5" />
                    )}
                    Jadwalkan sesuai tanggal
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    disabled={controlsLocked}
                    onClick={() =>
                      onPlanShortcut(message.planId!, "next_slot")
                    }
                    data-audit="assistant-shortcut-next-slot"
                  >
                    <Clock className="size-3.5" />
                    Slot kosong berikutnya
                  </Button>
                  <span className="w-full text-xs text-muted-foreground">
                    Membuka kartu konfirmasi terlebih dahulu sebelum jadwal
                    berubah.
                  </span>
                </div>
              )}
            </div>
          )}

        {!isUser && message.actionProposal && (
          <ActionProposalCard
            proposal={message.actionProposal}
            outcome={message.actionOutcome}
            busy={Boolean(
              message.actionProposal.actionId &&
                actionBusyId === message.actionProposal.actionId
            )}
            locked={controlsLocked}
            onConfirm={onConfirmAction}
            onCancel={onCancelAction}
            onNavigate={onNavigate}
          />
        )}
      </div>
      {isUser && (
        <span className="grid size-8 shrink-0 place-items-center rounded-full border text-muted-foreground">
          <UserRound className="size-4" aria-hidden="true" />
        </span>
      )}
    </div>
  )
}

function ActionProposalCard({
  proposal,
  outcome,
  busy,
  locked,
  onConfirm,
  onCancel,
  onNavigate,
}: {
  proposal: AssistantActionProposal
  outcome?: AssistantActionOutcome
  busy: boolean
  locked: boolean
  onConfirm: (actionId: string, acknowledge: boolean) => void
  onCancel: (actionId: string) => void
  onNavigate?: (view: DashboardView) => void
}) {
  const [acknowledged, setAcknowledged] = useState(false)
  const riskMeta = RISK_META[proposal.risk] ?? RISK_META.low
  const isHighRisk = proposal.risk === "high"
  const isPending = proposal.status === "pending" && Boolean(proposal.actionId)
  const isBlocked = proposal.status === "blocked"
  const isCancelled = proposal.status === "cancelled"
  const isExpired = proposal.status === "expired"
  const isFinished =
    proposal.status === "executed" ||
    proposal.status === "partial" ||
    proposal.status === "failed"

  const navTargets = Array.from(
    new Set(
      (outcome?.results ?? [])
        .map((result) => result.navigateTo)
        .filter((nav): nav is string => Boolean(nav && VIEW_LABELS[nav]))
    )
  )

  return (
    <section
      aria-label={`Konfirmasi aksi: ${proposal.summary}`}
      data-audit="assistant-action-card"
      className={`mt-3 overflow-hidden rounded-xl border bg-background ${
        isHighRisk && isPending
          ? "border-destructive/50"
          : isFinished && outcome?.status === "executed"
            ? "border-primary/40"
            : "border-border"
      }`}
    >
      <div className="flex flex-wrap items-start justify-between gap-2 border-b bg-muted/30 px-3.5 py-2.5">
        <div className="flex min-w-0 items-center gap-2">
          {isHighRisk ? (
            <ShieldAlert
              className="size-4 shrink-0 text-destructive"
              aria-hidden="true"
            />
          ) : isBlocked || isExpired ? (
            <Ban
              className="size-4 shrink-0 text-muted-foreground"
              aria-hidden="true"
            />
          ) : (
            <Zap className="size-4 shrink-0 text-primary" aria-hidden="true" />
          )}
          <span className="text-sm font-semibold break-words">
            {proposal.summary}
          </span>
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          {!isBlocked && (
            <Badge variant={riskMeta.variant} data-audit="assistant-action-risk">
              {riskMeta.label}
            </Badge>
          )}
          {isPending && (
            <Badge variant="outline">Menunggu konfirmasi</Badge>
          )}
          {isBlocked && <Badge variant="destructive">Diblokir</Badge>}
          {isCancelled && <Badge variant="outline">Dibatalkan</Badge>}
          {isExpired && <Badge variant="destructive">Kedaluwarsa</Badge>}
          {outcome?.status === "executed" && (
            <Badge variant="secondary">Berhasil dijalankan</Badge>
          )}
          {outcome?.status === "partial" && (
            <Badge variant="secondary">Sebagian berhasil</Badge>
          )}
          {outcome?.status === "failed" && (
            <Badge variant="destructive">Gagal</Badge>
          )}
        </div>
      </div>

      <div className="divide-y">
        {proposal.previews.map((preview, idx) => {
          const modeMeta = preview.publishMode
            ? PUBLISH_MODE_META[preview.publishMode]
            : undefined
          return (
            <div key={`${preview.type}-${idx}`} className="space-y-2 px-3.5 py-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="text-sm font-medium break-words">
                  {preview.title}
                </p>
                {modeMeta && (
                  <Badge
                    variant={modeMeta.variant}
                    data-audit="assistant-action-publish-mode"
                  >
                    {modeMeta.label}
                  </Badge>
                )}
              </div>
              {preview.summary && (
                <p className="text-xs leading-relaxed text-muted-foreground break-words">
                  {preview.summary}
                </p>
              )}
              {preview.blockedReason && (
                <p className="flex items-start gap-1.5 rounded-md border border-destructive/30 bg-destructive/10 px-2.5 py-1.5 text-xs text-destructive">
                  <AlertTriangle className="mt-0.5 size-3.5 shrink-0" />
                  <span className="break-words">{preview.blockedReason}</span>
                </p>
              )}
              {preview.items.length > 0 && (
                <ul className="space-y-1 rounded-md border bg-muted/20 px-2.5 py-2">
                  {preview.items.map((item, itemIdx) => (
                    <li
                      key={`${item.label}-${itemIdx}`}
                      className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5 text-xs"
                    >
                      <span className="min-w-0 font-medium break-words">
                        {item.label}
                      </span>
                      <span className="text-muted-foreground break-words">
                        {item.detail}
                      </span>
                    </li>
                  ))}
                </ul>
              )}
              {preview.warnings.length > 0 && (
                <ul className="space-y-1">
                  {preview.warnings.map((warning, warnIdx) => (
                    <li
                      key={warnIdx}
                      className="flex items-start gap-1.5 text-xs text-warning"
                    >
                      <AlertTriangle className="mt-0.5 size-3.5 shrink-0" />
                      <span className="break-words">{warning}</span>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )
        })}
      </div>

      {isPending && proposal.actionId && (
        <div className="space-y-2.5 border-t bg-muted/20 px-3.5 py-3">
          {isHighRisk && (
            <label className="flex cursor-pointer items-start gap-2 text-xs leading-relaxed text-destructive">
              <input
                type="checkbox"
                checked={acknowledged}
                disabled={locked}
                onChange={(event) => setAcknowledged(event.target.checked)}
                className="mt-0.5 size-4 shrink-0 accent-destructive"
                data-audit="assistant-action-ack"
              />
              <span>
                Saya memahami dampak aksi risiko tinggi ini (permanen atau
                publikasi langsung).
              </span>
            </label>
          )}
          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="button"
              size="sm"
              variant={isHighRisk ? "destructive" : "default"}
              disabled={locked || (isHighRisk && !acknowledged)}
              onClick={() => onConfirm(proposal.actionId!, acknowledged)}
              className="h-auto min-h-10 px-3 whitespace-normal"
              data-audit="assistant-action-confirm"
            >
              {busy ? (
                <Loader2 className="size-4 animate-spin motion-reduce:animate-none" />
              ) : (
                <CheckCircle2 className="size-4" />
              )}
              {busy ? "Menjalankan…" : "Konfirmasi & Jalankan"}
            </Button>
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={locked}
              onClick={() => onCancel(proposal.actionId!)}
              data-audit="assistant-action-cancel"
            >
              Batalkan
            </Button>
          </div>
        </div>
      )}

      {isBlocked && (
        <div className="border-t bg-muted/20 px-3.5 py-2.5 text-xs text-muted-foreground">
          Aksi ini diblokir oleh validasi keamanan dan tidak bisa dijalankan.
        </div>
      )}

      {isExpired && (
        <div className="border-t bg-muted/20 px-3.5 py-2.5 text-xs text-muted-foreground">
          Proposal aksi ini sudah kedaluwarsa. Minta asisten menyiapkan ulang
          jika masih diperlukan.
        </div>
      )}

      {outcome && outcome.results.length > 0 && (
        <div
          className="space-y-2 border-t bg-muted/20 px-3.5 py-3"
          data-audit="assistant-action-outcome"
        >
          <p className="text-xs font-semibold">Hasil eksekusi</p>
          <ul className="space-y-1.5">
            {outcome.results.map((result, idx) => (
              <li key={`${result.type}-${idx}`} className="space-y-0.5 text-xs">
                <div className="flex items-start gap-1.5">
                  {result.ok ? (
                    <CheckCircle2 className="mt-0.5 size-3.5 shrink-0 text-primary" />
                  ) : (
                    <XCircle className="mt-0.5 size-3.5 shrink-0 text-destructive" />
                  )}
                  <span className="break-words">{result.message}</span>
                </div>
                {result.details && result.details.length > 0 && (
                  <ul className="ms-5 space-y-0.5 text-muted-foreground">
                    {result.details.map((detail, detailIdx) => (
                      <li key={detailIdx} className="break-words">
                        · {detail}
                      </li>
                    ))}
                  </ul>
                )}
              </li>
            ))}
          </ul>
          {onNavigate && navTargets.length > 0 && (
            <div className="flex flex-wrap items-center gap-1.5 pt-1">
              {navTargets.map((navKey) => {
                const target = VIEW_LABELS[navKey]
                if (!target) return null
                return (
                  <Button
                    key={navKey}
                    type="button"
                    size="xs"
                    variant="outline"
                    onClick={() => onNavigate(target.view)}
                    data-audit={`assistant-nav-${navKey}`}
                  >
                    {target.label}
                    <ArrowRight className="size-3" />
                  </Button>
                )
              })}
            </div>
          )}
        </div>
      )}
    </section>
  )
}

function PlanPreview({ items }: { items: AssistantItem[] }) {
  return (
    <div className="mt-2 divide-y border-y" data-audit="assistant-preview">
      {items.map((item, index) => (
        <article key={`${item.date}-${index}`} className="py-4">
          <div className="flex flex-wrap items-center gap-1.5">
            <Badge variant="secondary">Hari {index + 1}</Badge>
            <span className="text-xs font-medium">
              {formatItemDate(item.date)}
            </span>
          </div>
          <p className="mt-1.5 text-sm font-semibold break-words">
            {item.title}
          </p>
          <p className="mt-1 max-w-[70ch] text-sm leading-relaxed break-words whitespace-pre-wrap">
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
    .filter((source): source is AssistantSource & { href: string } =>
      Boolean(source.href)
    )
  if (!safe.length) return null
  return (
    <div className="mt-3 border-t pt-2" data-audit="assistant-sources">
      <p className="text-xs font-medium text-muted-foreground">Sumber web</p>
      <ul className="mt-1 grid gap-1">
        {safe.map((source, index) => (
          <li key={`${source.href}-${index}`}>
            <a
              href={source.href}
              target="_blank"
              rel="noopener noreferrer nofollow"
              referrerPolicy="no-referrer"
              className="inline-flex items-start gap-1 text-xs break-all text-primary hover:underline"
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
