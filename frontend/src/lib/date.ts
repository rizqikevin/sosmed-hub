import type { CalendarCell, CalendarMode, DateParts } from "./types"

export const MONTHS = [
  "Januari",
  "Februari",
  "Maret",
  "April",
  "Mei",
  "Juni",
  "Juli",
  "Agustus",
  "September",
  "Oktober",
  "November",
  "Desember",
]
export const DAYS = ["Sen", "Sel", "Rab", "Kam", "Jum", "Sab", "Min"]

export function pad(value: number) {
  return String(value).padStart(2, "0")
}

export function makeDateParts(
  year: number,
  month: number,
  day: number
): DateParts {
  const date = new Date(Date.UTC(year, month - 1, day))
  const actualYear = date.getUTCFullYear()
  const actualMonth = date.getUTCMonth() + 1
  const actualDay = date.getUTCDate()
  return {
    year: actualYear,
    month: actualMonth,
    day: actualDay,
    dateKey: `${actualYear}-${pad(actualMonth)}-${pad(actualDay)}`,
  }
}

export function shiftDate(date: DateParts, days: number) {
  return makeDateParts(date.year, date.month, date.day + days)
}

export function defaultSchedule(now?: DateParts) {
  const base =
    now ??
    makeDateParts(
      new Date().getFullYear(),
      new Date().getMonth() + 1,
      new Date().getDate()
    )
  const next = shiftDate(base, 1)
  return `${next.dateKey}T19:00`
}

export function getCalendarCells(
  anchor: DateParts,
  mode: CalendarMode
): { label: string; cells: CalendarCell[] } {
  if (mode === "week") {
    const weekday = new Date(
      Date.UTC(anchor.year, anchor.month - 1, anchor.day)
    ).getUTCDay()
    const mondayOffset = (weekday + 6) % 7
    const first = shiftDate(anchor, -mondayOffset)
    const cells = Array.from({ length: 7 }, (_, index) => ({
      ...shiftDate(first, index),
      inMonth: true,
    }))
    const last = cells[cells.length - 1]
    return {
      label: `${cells[0].day} ${MONTHS[cells[0].month - 1].slice(0, 3)} – ${last.day} ${MONTHS[last.month - 1].slice(0, 3)} ${last.year}`,
      cells,
    }
  }

  const firstOfMonth = makeDateParts(anchor.year, anchor.month, 1)
  const weekday = new Date(
    Date.UTC(firstOfMonth.year, firstOfMonth.month - 1, 1)
  ).getUTCDay()
  const startOffset = (weekday + 6) % 7
  const daysInMonth = new Date(
    Date.UTC(anchor.year, anchor.month, 0)
  ).getUTCDate()
  const totalCells = Math.ceil((startOffset + daysInMonth) / 7) * 7
  const start = shiftDate(firstOfMonth, -startOffset)
  const cells = Array.from({ length: totalCells }, (_, index) => {
    const date = shiftDate(start, index)
    return { ...date, inMonth: date.month === anchor.month }
  })
  return { label: `${MONTHS[anchor.month - 1]} ${anchor.year}`, cells }
}

export function formatIsoLocal(
  iso: string | null | undefined,
  tzOffsetMinutes = 420,
  tzLabel = "WIB"
): string | null {
  if (!iso) return null
  const ms = Date.parse(iso)
  if (!Number.isFinite(ms)) return null
  const local = new Date(ms + tzOffsetMinutes * 60_000)
  return `${local.getUTCFullYear()}-${pad(local.getUTCMonth() + 1)}-${pad(local.getUTCDate())} ${pad(local.getUTCHours())}:${pad(local.getUTCMinutes())} ${tzLabel}`
}
