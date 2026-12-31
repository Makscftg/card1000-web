import type { Card, GameLogEntry, PlayerState, RedealLogData, RedealReason } from '../engine/types'

/** Как показывать уведомления о пересдаче и росписи конкретному игроку. */
export type RedealNotificationMode = 'off' | 'auto' | 'manual'

/** Хранилище выбора каждого игрока (по id игрока). */
export const REDEAL_NOTIFICATION_STORAGE_KEY = 'card1000:redealNotifications'

export const DEFAULT_REDEAL_NOTIFICATION_MODE: RedealNotificationMode = 'off'

export const REDEAL_NOTIFICATION_OPTIONS: {
  value: RedealNotificationMode
  label: string
}[] = [
  { value: 'off', label: 'Не показывать' },
  { value: 'auto', label: 'Показывать и скрывать через 2 секунды' },
  { value: 'manual', label: 'Показывать до нажатия «Закрыть»' },
]

export const REDEAL_AUTO_HIDE_MS = 2000

export function isRedealNotificationMode(value: unknown): value is RedealNotificationMode {
  return value === 'off' || value === 'auto' || value === 'manual'
}

function readAll(): Record<string, RedealNotificationMode> {
  try {
    const raw = localStorage.getItem(REDEAL_NOTIFICATION_STORAGE_KEY)
    if (!raw) return {}
    const parsed: unknown = JSON.parse(raw)
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {}
    const result: Record<string, RedealNotificationMode> = {}
    for (const [playerId, mode] of Object.entries(parsed as Record<string, unknown>)) {
      if (isRedealNotificationMode(mode)) result[playerId] = mode
    }
    return result
  } catch {
    return {}
  }
}

/** Настройка уведомлений для конкретного игрока; по умолчанию — выкл. */
export function readRedealNotificationMode(playerId: string): RedealNotificationMode {
  return readAll()[playerId] ?? DEFAULT_REDEAL_NOTIFICATION_MODE
}

/** Сохраняет выбор игрока, не затрагивая настройки остальных. */
export function writeRedealNotificationMode(
  playerId: string,
  mode: RedealNotificationMode
): void {
  try {
    const all = readAll()
    if (mode === DEFAULT_REDEAL_NOTIFICATION_MODE) delete all[playerId]
    else all[playerId] = mode
    if (Object.keys(all).length === 0) {
      localStorage.removeItem(REDEAL_NOTIFICATION_STORAGE_KEY)
    } else {
      localStorage.setItem(REDEAL_NOTIFICATION_STORAGE_KEY, JSON.stringify(all))
    }
  } catch {
    // приватный режим или переполнение — настройка просто не сохранится
  }
}

export type GameNoticeKind = 'redeal' | 'writeOff'

/** Готовая к показу информация об одной пересдаче или росписи. */
export interface RedealNotice {
  id: string
  kind: GameNoticeKind
  automatic: boolean
  requesterName: string
  reason: string
  cards: Card[]
  cardsKind: 'hand' | 'talon'
  handPoints?: number
  talonPoints?: number
  /** Данные росписи (если kind === 'writeOff'). */
  bid?: number
  share?: number
  penalty?: number
  writeOffCount?: number
  writeOffLimit?: number
  goldenKon?: boolean
  multiplier?: number
}

export type GameNotice = RedealNotice

const REDEAL_ACTIONS = new Set([
  'AUTOMATIC_REDEAL',
  'REDEAL_AFTER_DISCARD',
  'REDEAL_TALON',
])

export function isRedealLogEntry(entry: GameLogEntry): boolean {
  return REDEAL_ACTIONS.has(entry.action)
}

export function isWriteOffLogEntry(entry: GameLogEntry): boolean {
  return entry.action === 'WRITE_OFF'
}

export function isNoticeLogEntry(entry: GameLogEntry): boolean {
  return isRedealLogEntry(entry) || isWriteOffLogEntry(entry)
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

function numberFrom(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined
}

function cardsFrom(value: unknown): Card[] {
  if (!Array.isArray(value)) return []
  return value.filter((item): item is Card => {
    if (!isRecord(item)) return false
    return typeof item.suit === 'string' && typeof item.rank === 'string'
  })
}

function reasonCode(entry: GameLogEntry, data: Record<string, unknown>): RedealReason {
  if (typeof data.reason === 'string') {
    if (
      data.reason === 'four_nines' ||
      data.reason === 'low_hand' ||
      data.reason === 'four_nines_after_discard' ||
      data.reason === 'talon_under_5'
    ) {
      return data.reason
    }
    // Старые сохранения: reason был человекочитаемой строкой на английском.
    if (data.reason === 'four nines') return 'four_nines'
    if (data.reason === 'less than 14 points') return 'low_hand'
  }
  if (entry.action === 'REDEAL_TALON') return 'talon_under_5'
  if (entry.action === 'REDEAL_AFTER_DISCARD') return 'four_nines_after_discard'
  return 'four_nines'
}

function reasonText(
  reason: RedealReason,
  handPoints: number | undefined,
  talonPoints: number | undefined
): string {
  switch (reason) {
    case 'four_nines':
      return 'четыре девятки на руке'
    case 'low_hand':
      return handPoints !== undefined
        ? `меньше 14 очков на руке (${handPoints})`
        : 'меньше 14 очков на руке'
    case 'four_nines_after_discard':
      return 'четыре девятки после сноса'
    case 'talon_under_5':
      return talonPoints !== undefined && talonPoints !== null
        ? `прикуп ${talonPoints} очк. — меньше 5`
        : 'прикуп меньше 5 очков'
  }
}

/**
 * Превращает запись лога о пересдаче в уведомление для игрока.
 * Возвращает null для старых/неполных записей, которые не о чем сообщить.
 */
export function buildRedealNotice(
  entry: GameLogEntry,
  players: PlayerState[],
  id: string
): RedealNotice | null {
  if (!isRedealLogEntry(entry)) return null

  const raw = isRecord(entry.data) ? entry.data : {}
  const data = raw as Partial<RedealLogData> & Record<string, unknown>
  const reason = reasonCode(entry, raw)
  const requesterId =
    (typeof data.requesterId === 'string' && data.requesterId) ||
    (typeof entry.playerId === 'string' && entry.playerId) ||
    ''
  const requester = players.find((player) => player.id === requesterId)
  const requesterName = requester?.nickname || 'Игрок'

  const automatic =
    typeof data.automatic === 'boolean'
      ? data.automatic
      : entry.action !== 'REDEAL_TALON'
  const cardsKind: 'hand' | 'talon' =
    data.cardsKind === 'talon' || reason === 'talon_under_5' ? 'talon' : 'hand'
  // В старых сохранениях карт в логе нет — тогда просто не показываем их,
  // чтобы не подсунуть игроку уже новую руку вместо причины пересдачи.
  const cards = cardsFrom(data.cards)
  const handPoints = numberFrom(data.handPoints)
  const talonPoints = numberFrom(data.talonPoints)

  return {
    id,
    kind: 'redeal',
    automatic,
    requesterName,
    reason: reasonText(reason, handPoints, talonPoints),
    cards,
    cardsKind,
    handPoints,
    talonPoints,
  }
}

/**
 * Превращает запись лога о росписи в уведомление для игрока.
 * Показывает, кто расписался, заказ, долю соперников и штраф (если был).
 */
export function buildWriteOffNotice(
  entry: GameLogEntry,
  players: PlayerState[],
  id: string,
  rules?: { writeOffLimit?: number } | null
): RedealNotice | null {
  if (!isWriteOffLogEntry(entry)) return null

  const raw = isRecord(entry.data) ? entry.data : {}
  const requesterId =
    (typeof raw.requesterId === 'string' && raw.requesterId) ||
    (typeof entry.playerId === 'string' && entry.playerId) ||
    ''
  const requester = players.find((player) => player.id === requesterId)
  const requesterName = requester?.nickname || 'Игрок'

  const bid = numberFrom(raw.bid)
  const share = numberFrom(raw.share)
  const penalty = numberFrom(raw.penalty)
  const writeOffCount = numberFrom(raw.count)
  const goldenKon = raw.goldenKon === true
  const multiplier = numberFrom(raw.multiplier) ?? (goldenKon ? 2 : 1)
  const limit = numberFrom(rules?.writeOffLimit)
  const writeOffLimit = limit !== undefined && limit > 0 ? limit : undefined

  const details: string[] = []
  if (bid !== undefined) details.push(`заказ ${bid}`)
  if (share !== undefined) details.push(`соперникам по ${share}`)
  if (penalty !== undefined && penalty > 0) details.push(`штраф −${penalty}`)
  if (goldenKon) details.push(`золотой кон ×${multiplier}`)
  const reason = details.length > 0
    ? details.join(', ')
    : 'игрок отказался от игры'

  return {
    id,
    kind: 'writeOff',
    automatic: false,
    requesterName,
    reason,
    cards: [],
    cardsKind: 'hand',
    bid,
    share,
    penalty,
    writeOffCount,
    writeOffLimit,
    goldenKon,
    multiplier,
  }
}

/** Строит уведомление для любой записи лога, о которой стоит сообщать. */
export function buildGameNotice(
  entry: GameLogEntry,
  players: PlayerState[],
  id: string,
  rules?: { writeOffLimit?: number } | null
): RedealNotice | null {
  if (isRedealLogEntry(entry)) return buildRedealNotice(entry, players, id)
  if (isWriteOffLogEntry(entry)) return buildWriteOffNotice(entry, players, id, rules)
  return null
}
