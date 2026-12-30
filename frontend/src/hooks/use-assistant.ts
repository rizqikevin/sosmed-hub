import { useCallback, useEffect, useRef, useState } from "react"

import { postAssistantChat, postAssistantConfirm } from "@/lib/api"
import {
  createAssistantSession,
  loadSessions,
  newId,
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

function isStaleError(reason: unknown): boolean {
  const status = (reason as Error & { status?: number })?.status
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
  const [chatError, setChatError] = useState<string | null>(null)
  const [confirmError, setConfirmError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const chatBusyRef = useRef(false)
  const confirmBusyRef = useRef(false)
  const onConfirmedRef = useRef(onConfirmed)

  useEffect(() => {
    onConfirmedRef.current = onConfirmed
  }, [onConfirmed])

  useEffect(() => {
    saveSessions(sessions)
  }, [sessions])

  const activeSession =
    sessions.find((session) => session.id === activeId) ?? sessions[0] ?? null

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

  const selectSession = useCallback((id: string) => {
    setActiveId(id)
    setChatError(null)
    setConfirmError(null)
    setNotice(null)
  }, [])

  const newSession = useCallback(() => {
    if (activeSession && activeSession.messages.length === 0) {
      setActiveId(activeSession.id)
      setChatError(null)
      setConfirmError(null)
      setNotice(null)
      return
    }
    const session = createAssistantSession()
    setSessions((current) => [session, ...current].slice(0, 20))
    setActiveId(session.id)
    setChatError(null)
    setConfirmError(null)
    setNotice(null)
  }, [activeSession])

  const deleteSession = useCallback((id: string) => {
    setSessions((current) => {
      const remaining = current.filter((session) => session.id !== id)
      return remaining.length ? remaining : [createAssistantSession()]
    })
    setActiveId((current) => (current === id ? "" : current))
    setChatError(null)
    setConfirmError(null)
    setNotice(null)
  }, [])

  const sendMessage = useCallback(
    async (rawMessage: string): Promise<boolean> => {
      const message = rawMessage.replace(/\0/g, "").trim().slice(0, 4000)
      if (!message || chatBusyRef.current || !activeSession) return false
      const snapshot = activeSession
      const sessionId = snapshot.id
      const userMessage: AssistantMessage = {
        id: newId(),
        role: "user",
        content: message,
        createdAt: Date.now(),
      }
      chatBusyRef.current = true
      setChatBusy(true)
      setChatError(null)
      setConfirmError(null)
      setNotice(null)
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
        const assistantMessage: AssistantMessage = {
          id: newId(),
          role: "assistant",
          content: typeof result.reply === "string" ? result.reply : "",
          createdAt: Date.now(),
          sources: sanitizeSources(result.sources),
          planId: result.planId,
          items: sanitizeItems(result.items),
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
        if (isStaleError(reason))
          updateSession(sessionId, (session) => ({
            ...session,
            planStale: true,
          }))
        setChatError(errorText(reason, "Asisten AI tidak dapat merespons."))
        return false
      } finally {
        chatBusyRef.current = false
        setChatBusy(false)
      }
    },
    [activeSession, updateSession]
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
        `${result.count} draft berhasil disimpan. Tinjau di Antrean & Draft sebelum mempublikasikan.`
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

  return {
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
  }
}
