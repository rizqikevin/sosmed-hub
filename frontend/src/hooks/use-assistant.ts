import { useCallback, useEffect, useRef, useState } from "react"

import {
  postAssistantActionCancel,
  postAssistantActionConfirm,
  postAssistantChat,
  postAssistantConfirm,
  postAssistantPlanShortcuts,
} from "@/lib/api"
import {
  createAssistantSession,
  loadSessions,
  newId,
  sanitizeActionOutcome,
  sanitizeActionProposal,
  sanitizeItems,
  sanitizeSources,
  saveSessions,
  sessionTitleFrom,
  toHistory,
} from "@/lib/assistant"
import type { AssistantMessage, AssistantSession } from "@/lib/types"

function errorText(reason: unknown, fallback: string): string {
  return reason instanceof Error && reason.message ? reason.message : fallback
}

function httpStatus(reason: unknown): number | undefined {
  return (reason as Error & { status?: number })?.status
}

function isStaleError(reason: unknown): boolean {
  const status = httpStatus(reason)
  return status === 404 || status === 409
}

export function useAssistant(onConfirmed?: () => void | Promise<void>) {
  const [sessions, setSessions] = useState<AssistantSession[]>(() => {
    const stored = loadSessions()
    return stored.length ? stored : [createAssistantSession()]
  })
  const [activeId, setActiveId] = useState<string>(() => sessions[0]?.id ?? "")
  const [chatBusy, setChatBusy] = useState(false)
  const [confirmBusy, setConfirmBusy] = useState(false)
  const [actionBusyId, setActionBusyId] = useState<string | null>(null)
  const [shortcutBusyPlanId, setShortcutBusyPlanId] = useState<string | null>(
    null
  )
  const [chatError, setChatError] = useState<string | null>(null)
  const [confirmError, setConfirmError] = useState<string | null>(null)
  const [actionError, setActionError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const chatBusyRef = useRef(false)
  const confirmBusyRef = useRef(false)
  const actionBusyRef = useRef<string | null>(null)
  const shortcutBusyRef = useRef<string | null>(null)
  const onConfirmedRef = useRef(onConfirmed)

  useEffect(() => {
    onConfirmedRef.current = onConfirmed
  }, [onConfirmed])

  useEffect(() => {
    saveSessions(sessions)
  }, [sessions])

  const activeSession =
    sessions.find((session) => session.id === activeId) ?? sessions[0] ?? null

  const clearFeedback = useCallback(() => {
    setChatError(null)
    setConfirmError(null)
    setActionError(null)
    setNotice(null)
  }, [])

  const updateSession = useCallback(
    (
      id: string,
      updater: (session: AssistantSession) => AssistantSession
    ) => {
      setSessions((current) =>
        current.map((session) => (session.id === id ? updater(session) : session))
      )
    },
    []
  )

  const selectSession = useCallback(
    (id: string) => {
      setActiveId(id)
      clearFeedback()
    },
    [clearFeedback]
  )

  const newSession = useCallback(() => {
    if (activeSession && activeSession.messages.length === 0) {
      setActiveId(activeSession.id)
      clearFeedback()
      return
    }
    const session = createAssistantSession()
    setSessions((current) => [session, ...current].slice(0, 20))
    setActiveId(session.id)
    clearFeedback()
  }, [activeSession, clearFeedback])

  const deleteSession = useCallback(
    (id: string) => {
      setSessions((current) => {
        const remaining = current.filter((session) => session.id !== id)
        return remaining.length ? remaining : [createAssistantSession()]
      })
      setActiveId((current) => (current === id ? "" : current))
      clearFeedback()
    },
    [clearFeedback]
  )

  const sendMessage = useCallback(
    async (rawMessage: string): Promise<boolean> => {
      const message = rawMessage.replace(/\0/g, "").trim().slice(0, 4000)
      if (!message || chatBusyRef.current || !activeSession) return false
      const snapshot = activeSession
      const sessionId = snapshot.id
      const previousTitle = snapshot.title
      const userMessage: AssistantMessage = {
        id: newId(),
        role: "user",
        content: message,
        createdAt: Date.now(),
      }
      chatBusyRef.current = true
      setChatBusy(true)
      clearFeedback()
      updateSession(sessionId, (session) => ({
        ...session,
        title:
          session.messages.length === 0
            ? sessionTitleFrom(message)
            : session.title,
        messages: [...session.messages, userMessage],
        updatedAt: Date.now(),
      }))
      try {
        const payload: {
          message: string
          history: ReturnType<typeof toHistory>
          planId?: string
        } = { message, history: toHistory(snapshot.messages) }
        if (snapshot.planId && !snapshot.planConfirmed && !snapshot.planStale)
          payload.planId = snapshot.planId

        const result = await postAssistantChat(payload)
        const actionProposal = sanitizeActionProposal(result.actionProposal)
        const assistantMessage: AssistantMessage = {
          id: newId(),
          role: "assistant",
          content: typeof result.reply === "string" ? result.reply : "",
          createdAt: Date.now(),
          sources: sanitizeSources(result.sources),
          planId: result.planId,
          items: sanitizeItems(result.items),
          ...(actionProposal ? { actionProposal } : {}),
        }
        updateSession(sessionId, (session) => ({
          ...session,
          messages: [...session.messages, assistantMessage],
          updatedAt: Date.now(),
          ...(result.planId
            ? { planId: result.planId, planConfirmed: false, planStale: false }
            : {}),
        }))
        return true
      } catch (reason) {
        updateSession(sessionId, (session) => ({
          ...session,
          title:
            session.messages.length === 1 &&
            session.messages[0]?.id === userMessage.id
              ? previousTitle
              : session.title,
          messages: session.messages.filter(
            (item) => item.id !== userMessage.id
          ),
          ...(isStaleError(reason) ? { planStale: true } : {}),
        }))
        setChatError(errorText(reason, "Asisten AI tidak dapat merespons."))
        return false
      } finally {
        chatBusyRef.current = false
        setChatBusy(false)
      }
    },
    [activeSession, clearFeedback, updateSession]
  )

  const confirmActivePlan = useCallback(async () => {
    const session = activeSession
    if (
      !session?.planId ||
      session.planConfirmed ||
      session.planStale ||
      chatBusyRef.current ||
      confirmBusyRef.current
    )
      return
    const { id: sessionId, planId } = session
    confirmBusyRef.current = true
    setConfirmBusy(true)
    setConfirmError(null)
    setActionError(null)
    setNotice(null)
    try {
      const result = await postAssistantConfirm(planId)
      updateSession(sessionId, (current) => ({
        ...current,
        planId: null,
        planConfirmed: true,
        planStale: false,
        messages: current.messages.map((message) =>
          message.planId === planId ? { ...message, confirmed: true } : message
        ),
        updatedAt: Date.now(),
      }))
      setNotice(
        `${result.count} draft berhasil disimpan. Gunakan shortcut di bawah untuk langsung menjadwalkan atau tinjau di Antrean & Draft.`
      )
      await onConfirmedRef.current?.()
    } catch (reason) {
      if (isStaleError(reason))
        updateSession(sessionId, (current) => ({
          ...current,
          planStale: true,
        }))
      setConfirmError(errorText(reason, "Gagal menyimpan draft."))
    } finally {
      confirmBusyRef.current = false
      setConfirmBusy(false)
    }
  }, [activeSession, updateSession])

  const requestPlanShortcut = useCallback(
    async (
      planId: string,
      mode: "by_date" | "next_slot",
      timeHhmm = "19:00"
    ) => {
      if (
        !activeSession ||
        !planId ||
        chatBusyRef.current ||
        confirmBusyRef.current ||
        shortcutBusyRef.current
      )
        return
      const sessionId = activeSession.id
      shortcutBusyRef.current = planId
      setShortcutBusyPlanId(planId)
      setActionError(null)
      setConfirmError(null)
      setNotice(null)
      try {
        const result = await postAssistantPlanShortcuts({
          planId,
          mode,
          ...(mode === "by_date" ? { timeHhmm } : {}),
        })
        const proposal = sanitizeActionProposal(result.actionProposal)
        if (!proposal) throw new Error("Proposal jadwal tidak valid.")
        const summaryText =
          mode === "by_date"
            ? `Siap menjadwalkan draft sesuai tanggal rencana pukul ${timeHhmm}. Tinjau detail di bawah lalu konfirmasi.`
            : "Siap memasukkan draft ke slot kosong berikutnya tanpa bentrok. Tinjau detail di bawah lalu konfirmasi."
        const message: AssistantMessage = {
          id: newId(),
          role: "assistant",
          content:
            proposal.status === "blocked" ? proposal.summary : summaryText,
          createdAt: Date.now(),
          actionProposal: proposal,
        }
        updateSession(sessionId, (current) => ({
          ...current,
          messages: [...current.messages, message],
          updatedAt: Date.now(),
        }))
      } catch (reason) {
        setActionError(
          errorText(reason, "Gagal menyiapkan shortcut penjadwalan.")
        )
      } finally {
        shortcutBusyRef.current = null
        setShortcutBusyPlanId(null)
      }
    },
    [activeSession, updateSession]
  )

  const confirmAction = useCallback(
    async (actionId: string, acknowledge = false) => {
      if (
        !activeSession ||
        !actionId ||
        chatBusyRef.current ||
        confirmBusyRef.current ||
        actionBusyRef.current
      )
        return
      const sessionId = activeSession.id
      actionBusyRef.current = actionId
      setActionBusyId(actionId)
      setActionError(null)
      setNotice(null)
      try {
        const rawOutcome = await postAssistantActionConfirm({
          actionId,
          ...(acknowledge ? { acknowledge: true } : {}),
        })
        const outcome = sanitizeActionOutcome(rawOutcome)
        if (!outcome) throw new Error("Respons eksekusi aksi tidak valid.")
        updateSession(sessionId, (current) => ({
          ...current,
          messages: current.messages.map((message) =>
            message.actionProposal?.actionId === actionId
              ? {
                  ...message,
                  actionProposal: {
                    ...message.actionProposal,
                    status: outcome.status,
                  },
                  actionOutcome: outcome,
                }
              : message
          ),
          updatedAt: Date.now(),
        }))
        setNotice(outcome.summary)
        await onConfirmedRef.current?.()
      } catch (reason) {
        if (httpStatus(reason) === 404) {
          updateSession(sessionId, (current) => ({
            ...current,
            messages: current.messages.map((message) =>
              message.actionProposal?.actionId === actionId
                ? {
                    ...message,
                    actionProposal: {
                      ...message.actionProposal,
                      status: "expired",
                    },
                  }
                : message
            ),
            updatedAt: Date.now(),
          }))
        }
        setActionError(errorText(reason, "Gagal menjalankan aksi."))
      } finally {
        actionBusyRef.current = null
        setActionBusyId(null)
      }
    },
    [activeSession, updateSession]
  )

  const cancelAction = useCallback(
    async (actionId: string) => {
      if (
        !activeSession ||
        !actionId ||
        chatBusyRef.current ||
        confirmBusyRef.current ||
        actionBusyRef.current
      )
        return
      const sessionId = activeSession.id
      actionBusyRef.current = actionId
      setActionBusyId(actionId)
      setActionError(null)
      setNotice(null)
      try {
        await postAssistantActionCancel(actionId)
        updateSession(sessionId, (current) => ({
          ...current,
          messages: current.messages.map((message) =>
            message.actionProposal?.actionId === actionId
              ? {
                  ...message,
                  actionProposal: {
                    ...message.actionProposal,
                    status: "cancelled",
                  },
                }
              : message
          ),
          updatedAt: Date.now(),
        }))
        setNotice("Aksi dibatalkan. Tidak ada perubahan yang diterapkan.")
      } catch (reason) {
        if (httpStatus(reason) === 404) {
          updateSession(sessionId, (current) => ({
            ...current,
            messages: current.messages.map((message) =>
              message.actionProposal?.actionId === actionId
                ? {
                    ...message,
                    actionProposal: {
                      ...message.actionProposal,
                      status: "expired",
                    },
                  }
                : message
            ),
            updatedAt: Date.now(),
          }))
        }
        setActionError(errorText(reason, "Gagal membatalkan aksi."))
      } finally {
        actionBusyRef.current = null
        setActionBusyId(null)
      }
    },
    [activeSession, updateSession]
  )

  return {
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
  }
}
