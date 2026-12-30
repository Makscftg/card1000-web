import type { GameLogEntry, GameState } from '../engine/types'
import type { ScoreHistoryEntry } from './types'
import { buildHistoryEntry } from './roundHistory'
import { normalizeRules, type GameRules } from '../types/gameRules'

/**
 * Клиентская синхронизация истории партий с Cloudflare Worker + D1.
 *
 * Модуль не зависит от React. Если VITE_SYNC_API_URL не задан, хуки просто не
 * вызывают его функции — сеть и localStorage не затрагиваются.
 */

export const SYNC_PLAYER_KEY = 'card1000:syncPlayerId'
export const SYNC_ACTIVE_KEY = 'card1000:sync:active'
export const SYNC_OUTBOX_KEY = 'card1000:sync:outbox'

export const SYNC_CLIENT_VERSION = '1.0.0'

/** Ограничения клиентского батча (сервер принимает до 256 КБ). */
export const CLIENT_MAX_BODY_BYTES = 220 * 1024
const MAX_ROUNDS_PER_REQUEST = 200
const MAX_LOGS_PER_REQUEST = 500
const MAX_SNAPSHOT_LOGS = 200

const BACKOFF_MS = [2000, 5000, 10000, 30000, 60000]

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

const encoder = new TextEncoder()

function byteLength(text: string): number {
  return encoder.encode(text).byteLength
}

function getStorage(): Storage | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage
  } catch {
    return null
  }
}

function storageGet(key: string): string | null {
  try {
    return getStorage()?.getItem(key) ?? null
  } catch {
    return null
  }
}

function storageSet(key: string, value: string): void {
  try {
    getStorage()?.setItem(key, value)
  } catch (error) {
    console.warn('[sync] не удалось записать в localStorage:', error)
  }
}

function storageRemove(key: string): void {
  try {
    getStorage()?.removeItem(key)
  } catch {
    // хранилище недоступно — удалять нечего
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function normalizeApiUrl(raw: string | null | undefined): string | null {
  const trimmed = (raw ?? '').trim().replace(/\/+$/, '')
  return trimmed ? trimmed : null
}

/** URL синхронизации из переменной сборки; null — синхронизация выключена. */
export function getSyncApiUrl(): string | null {
  try {
    const raw =
      typeof import.meta.env !== 'undefined'
        ? import.meta.env.VITE_SYNC_API_URL
        : undefined
    return normalizeApiUrl(raw)
  } catch {
    return null
  }
}

function generateUuid(): string {
  const cryptoObj = globalThis.crypto
  if (cryptoObj && typeof cryptoObj.randomUUID === 'function') {
    return cryptoObj.randomUUID()
  }
  if (cryptoObj && typeof cryptoObj.getRandomValues === 'function') {
    const bytes = new Uint8Array(16)
    cryptoObj.getRandomValues(bytes)
    bytes[6] = (bytes[6] & 0x0f) | 0x40
    bytes[8] = (bytes[8] & 0x3f) | 0x80
    const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')
    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`
  }
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (char) => {
    const r = Math.floor(Math.random() * 16)
    const v = char === 'x' ? r : (r & 0x3) | 0x8
    return v.toString(16)
  })
}

/** Анонимный идентификатор игрока (UUID в localStorage). */
export function getOrCreatePlayerId(): string {
  const raw = storageGet(SYNC_PLAYER_KEY)
  if (raw && UUID_RE.test(raw)) return raw
  const id = generateUuid()
  storageSet(SYNC_PLAYER_KEY, id)
  return id
}

/**
 * Возвращает gameId для партии: при продолжении — сохранённый ранее,
 * для новой партии — новый UUID. `state.id` движка здесь не используется.
 */
export function startOrResumeGame(resume: boolean): string {
  if (resume) {
    const raw = storageGet(SYNC_ACTIVE_KEY)
    if (raw) {
      try {
        const parsed: unknown = JSON.parse(raw)
        if (
          isRecord(parsed) &&
          typeof parsed.gameId === 'string' &&
          UUID_RE.test(parsed.gameId)
        ) {
          return parsed.gameId
        }
      } catch {
        // битое значение — создадим новую партию
      }
    }
  }
  const gameId = generateUuid()
  storageSet(
    SYNC_ACTIVE_KEY,
    JSON.stringify({ gameId, createdAt: Date.now() })
  )
  return gameId
}

function clearActiveGameIf(gameId: string): void {
  const raw = storageGet(SYNC_ACTIVE_KEY)
  if (!raw) return
  try {
    const parsed: unknown = JSON.parse(raw)
    if (isRecord(parsed) && parsed.gameId === gameId) {
      storageRemove(SYNC_ACTIVE_KEY)
    }
  } catch {
    storageRemove(SYNC_ACTIVE_KEY)
  }
}

/**
 * Привязывает локальные ключи синхронизации к восстановленной партии,
 * чтобы продолжение уходило в тот же gameId и с тем же владельцем.
 */
export function prepareSyncForRestore(
  playerId: string,
  gameId: string,
  options: { keepOutbox?: boolean } = {}
): void {
  if (!UUID_RE.test(playerId)) {
    throw new Error('playerId в файле восстановления не является UUID')
  }
  if (!UUID_RE.test(gameId)) {
    throw new Error('gameId в файле восстановления не является UUID')
  }
  storageSet(SYNC_PLAYER_KEY, playerId)
  storageSet(
    SYNC_ACTIVE_KEY,
    JSON.stringify({ gameId, createdAt: Date.now() })
  )
  if (!options.keepOutbox) {
    const outbox = readOutbox()
    if (outbox.games[gameId]) {
      delete outbox.games[gameId]
      writeOutbox(outbox)
    }
  }
  resetSyncBackoff()
}

/** Текущая активная облачная партия из localStorage (если есть). */
export function getActiveSyncInfo(): { playerId: string; gameId: string } | null {
  const playerId = storageGet(SYNC_PLAYER_KEY)
  if (!playerId || !UUID_RE.test(playerId)) return null
  const raw = storageGet(SYNC_ACTIVE_KEY)
  if (!raw) return null
  try {
    const parsed: unknown = JSON.parse(raw)
    if (
      isRecord(parsed) &&
      typeof parsed.gameId === 'string' &&
      UUID_RE.test(parsed.gameId)
    ) {
      return { playerId, gameId: parsed.gameId }
    }
  } catch {
    // битое значение
  }
  return null
}

/** Забывает локальную активную партию (явный выход/удаление сохранения). */
export function clearActiveGameSync(): void {
  const info = getActiveSyncInfo()
  storageRemove(SYNC_ACTIVE_KEY)
  if (!info) return
  const outbox = readOutbox()
  if (outbox.games[info.gameId]) {
    delete outbox.games[info.gameId]
    writeOutbox(outbox)
  }
}

/** Последний неотправленный снапшот партии из локального outbox. */
export function getPendingSnapshotSavedGame(gameId: string): {
  savedAt: number
  config: { nickname: string; rules: GameRules }
  state: GameState
  scoreHistory: ScoreHistoryEntry[]
} | null {
  const outbox = readOutbox()
  const snapshot = outbox.games[gameId]?.snapshot
  if (!snapshot) return null
  return {
    savedAt: snapshot.savedAt,
    config: snapshot.config,
    state: snapshot.state,
    scoreHistory: snapshot.scoreHistory,
  }
}

// ---------------------------------------------------------------------------
// Хеш записи лога
// ---------------------------------------------------------------------------

/** Детерминированный хеш cyrb53 (53 бита, hex). */
function cyrb53(text: string, seed: number): string {
  let h1 = 0xdeadbeef ^ seed
  let h2 = 0x41c6ce57 ^ seed
  for (let i = 0; i < text.length; i++) {
    const ch = text.charCodeAt(i)
    h1 = Math.imul(h1 ^ ch, 2654435761)
    h2 = Math.imul(h2 ^ ch, 1597334677)
  }
  h1 =
    Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^
    Math.imul(h2 ^ (h2 >>> 13), 3266489909)
  h2 =
    Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^
    Math.imul(h1 ^ (h1 >>> 13), 3266489909)
  return (4294967296 * (2097151 & h2) + (h1 >>> 0))
    .toString(16)
    .padStart(14, '0')
}

/** Детерминированный log_key для идемпотентной вставки на сервере. */
export function computeLogKey(
  entry: Pick<GameLogEntry, 'timestamp' | 'playerId' | 'action' | 'description' | 'data'>
): string {
  const payload = JSON.stringify([
    entry.timestamp,
    entry.playerId ?? null,
    entry.action,
    entry.description,
    entry.data ?? null,
  ])
  return `${cyrb53(payload, 0)}${cyrb53(payload, 1)}`
}

// ---------------------------------------------------------------------------
// Outbox
// ---------------------------------------------------------------------------

export interface SyncPlayer {
  id: string
  nickname: string
}

export interface SyncGameMeta {
  playerId: string
  nickname: string
  rules: Record<string, unknown>
  status: string
  startedAt: number
  finishedAt: number | null
  updatedAt: number
  roundCount: number
  finalScores: unknown
  winnerNickname: string | null
  clientVersion: string
}

export interface PendingRound {
  roundNumber: number
  scores: Record<string, number>
  marks: Record<string, unknown>
  writeOffLimit: number
  recordedAt: number
}

export interface PendingLog {
  logKey: string
  ts: number
  playerId: string | null
  action: string
  description: string
  data: unknown
}

export interface PendingSnapshot {
  savedAt: number
  config: {
    nickname: string
    rules: GameRules
  }
  state: GameState
  scoreHistory: ScoreHistoryEntry[]
}

export interface OutboxGame {
  gameId: string
  player: SyncPlayer
  game: SyncGameMeta
  rounds: Record<string, PendingRound>
  logs: PendingLog[]
  roundCursor: number
  rev: number
  syncedRev: number
  snapshot?: PendingSnapshot
  snapshotRev?: number
  snapshotSyncedRev?: number
}

export interface Outbox {
  version: 1
  games: Record<string, OutboxGame>
}

function emptyOutbox(): Outbox {
  return { version: 1, games: {} }
}

function isOutboxGame(value: unknown): value is OutboxGame {
  if (!isRecord(value)) return false
  if (typeof value.gameId !== 'string') return false
  if (!isRecord(value.player) || typeof value.player.id !== 'string') return false
  if (!isRecord(value.game)) return false
  if (!isRecord(value.rounds)) return false
  if (!Array.isArray(value.logs)) return false
  if (typeof value.roundCursor !== 'number') return false
  if (typeof value.rev !== 'number') return false
  if (typeof value.syncedRev !== 'number') return false
  return true
}

function readOutbox(): Outbox {
  const raw = storageGet(SYNC_OUTBOX_KEY)
  if (!raw) return emptyOutbox()
  try {
    const parsed: unknown = JSON.parse(raw)
    if (!isRecord(parsed) || !isRecord(parsed.games)) return emptyOutbox()
    const games: Record<string, OutboxGame> = {}
    for (const [id, value] of Object.entries(parsed.games)) {
      if (isOutboxGame(value)) games[id] = value
    }
    return { version: 1, games }
  } catch {
    return emptyOutbox()
  }
}

function writeOutbox(outbox: Outbox): void {
  storageSet(SYNC_OUTBOX_KEY, JSON.stringify(outbox))
}

function toPendingLog(entry: GameLogEntry): PendingLog {
  return {
    logKey: computeLogKey(entry),
    ts: entry.timestamp,
    playerId: entry.playerId ?? null,
    action: entry.action,
    description: entry.description,
    data: entry.data ?? null,
  }
}

export interface EnqueueSnapshotInput {
  gameId: string
  state: GameState
  meId: string
  nickname: string
  scoreHistory?: ScoreHistoryEntry[]
  logEntries: GameLogEntry[]
  now?: number
}

/**
 * Добавляет в outbox свежие метаданные партии, новые раунды и переданный
 * срез логов. Дубли логов/раундов отсеиваются локально, а на сервере —
 * через log_key и PRIMARY KEY(game_id, round_number).
 */
export function enqueueSnapshot(input: EnqueueSnapshotInput): void {
  const { gameId, state, meId, logEntries } = input
  const now = input.now ?? Date.now()
  const outbox = readOutbox()
  const existing = outbox.games[gameId]

  const playerId = existing?.player.id ?? getOrCreatePlayerId()
  const human =
    state.players.find((player) => player.id === meId) ??
    state.players.find((player) => !player.id.startsWith('bot_'))
  const nickname =
    (human?.nickname ?? input.nickname).trim() || input.nickname.trim() || 'Вы'

  const finished = state.status === 'finished'
  const finalScores: Record<string, { nickname: string; score: number }> = {}
  let winnerNickname: string | null = null
  if (finished) {
    let best = state.players[0]
    for (const player of state.players) {
      finalScores[player.id] = { nickname: player.nickname, score: player.score }
      if (!best || player.score > best.score) best = player
    }
    winnerNickname = best?.nickname ?? null
  }

  const game: SyncGameMeta = {
    playerId,
    nickname,
    rules: state.rules as unknown as Record<string, unknown>,
    status: state.status,
    startedAt: existing?.game.startedAt ?? state.createdAt ?? now,
    finishedAt: existing?.game.finishedAt ?? (finished ? state.updatedAt || now : null),
    updatedAt: now,
    roundCount: state.roundNumber,
    finalScores: finished ? finalScores : null,
    winnerNickname: finished ? winnerNickname : null,
    clientVersion: SYNC_CLIENT_VERSION,
  }

  const rounds: Record<string, PendingRound> = existing ? { ...existing.rounds } : {}
  let roundCursor = existing?.roundCursor ?? 0

  const addRound = (
    entry: ScoreHistoryEntry,
    options: { skipIfNotNewer: boolean }
  ): void => {
    if (!Number.isFinite(entry.roundNumber)) return
    if (options.skipIfNotNewer && entry.roundNumber <= roundCursor) return
    const key = String(entry.roundNumber)
    if (!rounds[key]) {
      rounds[key] = {
        roundNumber: entry.roundNumber,
        scores: { ...entry.scores },
        marks: { ...entry.marks },
        writeOffLimit: entry.writeOffLimit,
        recordedAt: now,
      }
    }
    if (entry.roundNumber > roundCursor) roundCursor = entry.roundNumber
  }

  // Старое сохранение без sync-состояния: подхватываем доступную историю
  // (последние 12 записей) как начальные раунды.
  if ((!existing || existing.roundCursor === 0) && input.scoreHistory) {
    for (const entry of input.scoreHistory) {
      addRound(entry, { skipIfNotNewer: false })
    }
  }

  if (state.roundNumber > 0) {
    addRound(buildHistoryEntry(state), { skipIfNotNewer: true })
  }

  const logs: PendingLog[] = existing ? [...existing.logs] : []
  const knownLogKeys = new Set(logs.map((log) => log.logKey))
  for (const entry of logEntries) {
    const pending = toPendingLog(entry)
    if (!knownLogKeys.has(pending.logKey)) {
      knownLogKeys.add(pending.logKey)
      logs.push(pending)
    }
  }

  const snapshotHistory =
    input.scoreHistory ?? existing?.snapshot?.scoreHistory ?? []
  const snapshot: PendingSnapshot = {
    savedAt: now,
    config: {
      nickname,
      rules: normalizeRules(state.rules as unknown as Partial<GameRules>),
    },
    state: {
      ...state,
      logs: (state.logs ?? []).slice(-MAX_SNAPSHOT_LOGS),
    },
    scoreHistory: snapshotHistory,
  }

  outbox.games[gameId] = {
    gameId,
    player: { id: playerId, nickname },
    game,
    rounds,
    logs,
    roundCursor,
    rev: (existing?.rev ?? 0) + 1,
    syncedRev: existing?.syncedRev ?? 0,
    snapshot,
    snapshotRev: (existing?.snapshotRev ?? 0) + 1,
    snapshotSyncedRev: existing?.snapshotSyncedRev ?? 0,
  }
  writeOutbox(outbox)
}

// ---------------------------------------------------------------------------
// Отправка
// ---------------------------------------------------------------------------

export interface FlushResult {
  ok: boolean
  sentGames: number
  remaining: number
  retryAt: number | null
  error?: string
}

interface SyncBatch {
  body: {
    player: SyncPlayer
    game: SyncGameMeta
    rounds: PendingRound[]
    logs: PendingLog[]
  }
  sentRoundNumbers: number[]
  sentLogKeys: string[]
  oversizeLogKey?: string
}

function hasPendingSnapshot(game: OutboxGame): boolean {
  return (
    !!game.snapshot &&
    (game.snapshotRev ?? 0) > (game.snapshotSyncedRev ?? 0)
  )
}

function hasRegularPending(game: OutboxGame): boolean {
  return (
    game.rev > game.syncedRev ||
    Object.keys(game.rounds).length > 0 ||
    game.logs.length > 0
  )
}

function gameNeedsSync(game: OutboxGame): boolean {
  return hasRegularPending(game) || hasPendingSnapshot(game)
}

function countPendingGames(outbox: Outbox): number {
  return Object.values(outbox.games).filter(gameNeedsSync).length
}

function backoffDelay(attempts: number): number {
  const index = Math.min(Math.max(attempts - 1, 0), BACKOFF_MS.length - 1)
  return BACKOFF_MS[index]
}

function selectBatch(record: OutboxGame): SyncBatch | null {
  const allRounds = Object.values(record.rounds).sort(
    (a, b) => a.roundNumber - b.roundNumber
  )
  let roundsChosen = allRounds.slice(0, MAX_ROUNDS_PER_REQUEST)
  const base = { player: record.player, game: record.game }

  // Ужимаем число раундов, если метаданные + раунды не влезают в лимит.
  while (
    roundsChosen.length > 1 &&
    byteLength(JSON.stringify({ ...base, rounds: roundsChosen, logs: [] })) >
      CLIENT_MAX_BODY_BYTES
  ) {
    roundsChosen = roundsChosen.slice(0, Math.max(1, Math.floor(roundsChosen.length / 2)))
  }

  const logsAll = record.logs
  let chosenLogs: PendingLog[] = []
  if (logsAll.length > 0) {
    let lo = 0
    let hi = Math.min(logsAll.length, MAX_LOGS_PER_REQUEST)
    while (lo < hi) {
      const mid = Math.ceil((lo + hi) / 2)
      const candidate = logsAll.slice(0, mid)
      const payload = { ...base, rounds: roundsChosen, logs: candidate }
      if (byteLength(JSON.stringify(payload)) <= CLIENT_MAX_BODY_BYTES) {
        lo = mid
      } else {
        hi = mid - 1
      }
    }
    chosenLogs = logsAll.slice(0, lo)
    if (lo === 0) {
      return {
        body: { ...base, rounds: roundsChosen, logs: [] },
        sentRoundNumbers: roundsChosen.map((round) => round.roundNumber),
        sentLogKeys: [],
        oversizeLogKey: logsAll[0].logKey,
      }
    }
  }

  if (
    roundsChosen.length === 0 &&
    chosenLogs.length === 0 &&
    record.rev <= record.syncedRev
  ) {
    return null
  }

  return {
    body: { ...base, rounds: roundsChosen, logs: chosenLogs },
    sentRoundNumbers: roundsChosen.map((round) => round.roundNumber),
    sentLogKeys: chosenLogs.map((log) => log.logKey),
  }
}

const backoff = new Map<string, { attempts: number; nextRetryAt: number }>()
let inFlight: Promise<FlushResult> | null = null

/** Сбрасывает backoff (например, при событии online). */
export function resetSyncBackoff(): void {
  backoff.clear()
}

export interface FlushOptions {
  fetchImpl?: typeof fetch
  now?: () => number
}

async function runFlush(
  apiUrl: string,
  fetchImpl: typeof fetch,
  nowFn: () => number
): Promise<FlushResult> {
  let sentGames = 0

  while (true) {
    const now = nowFn()
    const outbox = readOutbox()

    let nextId: string | null = null
    let anyPending = false
    let earliestRetry: number | null = null

    for (const [id, game] of Object.entries(outbox.games)) {
      if (!gameNeedsSync(game)) continue
      anyPending = true
      const currentBackoff = backoff.get(id)
      if (currentBackoff && currentBackoff.nextRetryAt > now) {
        if (earliestRetry === null || currentBackoff.nextRetryAt < earliestRetry) {
          earliestRetry = currentBackoff.nextRetryAt
        }
        continue
      }
      nextId = id
      break
    }

    if (!nextId) {
      const remaining = countPendingGames(readOutbox())
      if (anyPending && earliestRetry !== null) {
        return {
          ok: true,
          sentGames,
          remaining,
          retryAt: earliestRetry,
        }
      }
      return { ok: true, sentGames, remaining, retryAt: null }
    }

    const record = outbox.games[nextId]

    const failWithBackoff = (message: string): FlushResult => {
      const fresh = readOutbox()
      if (fresh.games[nextId]) {
        const attempts = (backoff.get(nextId)?.attempts ?? 0) + 1
        const nextRetryAt = nowFn() + backoffDelay(attempts)
        backoff.set(nextId, { attempts, nextRetryAt })
        return {
          ok: false,
          sentGames,
          remaining: countPendingGames(fresh),
          retryAt: nextRetryAt,
          error: message,
        }
      }
      return { ok: true, sentGames, remaining: 0, retryAt: null }
    }

    const cleanupFinished = (fresh: Outbox, game: OutboxGame): void => {
      if (
        game.game.status === 'finished' &&
        !hasRegularPending(game) &&
        !hasPendingSnapshot(game)
      ) {
        delete fresh.games[nextId]
        clearActiveGameIf(nextId)
      }
    }

    if (hasRegularPending(record)) {
      const sentRev = record.rev
      const batch = selectBatch(record)

      if (!batch) {
        const fresh = readOutbox()
        const game = fresh.games[nextId]
        if (game) {
          game.syncedRev = Math.max(game.syncedRev, game.rev)
          writeOutbox(fresh)
        }
        continue
      }

      if (batch.oversizeLogKey) {
        console.warn('[sync] пропущен слишком большой лог', batch.oversizeLogKey)
        const fresh = readOutbox()
        const game = fresh.games[nextId]
        if (game) {
          game.logs = game.logs.filter((log) => log.logKey !== batch.oversizeLogKey)
          writeOutbox(fresh)
        }
        continue
      }

      const url = `${apiUrl}/api/games/${encodeURIComponent(nextId)}/sync`
      let response: Response
      try {
        response = await fetchImpl(url, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(batch.body),
        })
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error)
        const result = failWithBackoff(message)
        if (!result.ok) return result
        continue
      }

      let responseJson: unknown = null
      try {
        responseJson = await response.json()
      } catch {
        responseJson = null
      }

      if (!response.ok) {
        const message =
          isRecord(responseJson) && typeof responseJson.error === 'string'
            ? responseJson.error
            : `HTTP ${response.status}`
        const result = failWithBackoff(message)
        if (!result.ok) return result
        continue
      }

      sentGames++
      backoff.delete(nextId)

      const fresh = readOutbox()
      const game = fresh.games[nextId]
      if (game) {
        for (const roundNumber of batch.sentRoundNumbers) {
          delete game.rounds[String(roundNumber)]
        }
        if (batch.sentLogKeys.length > 0) {
          const sentKeys = new Set(batch.sentLogKeys)
          game.logs = game.logs.filter((log) => !sentKeys.has(log.logKey))
        }
        game.syncedRev = Math.max(game.syncedRev, sentRev)
        cleanupFinished(fresh, game)
        writeOutbox(fresh)
      }
      continue
    }

    if (hasPendingSnapshot(record) && record.snapshot) {
      const snapshotRev = record.snapshotRev ?? 0
      const url = `${apiUrl}/api/games/${encodeURIComponent(nextId)}/snapshot`
      let response: Response
      try {
        response = await fetchImpl(url, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            player: record.player,
            snapshot: record.snapshot,
          }),
        })
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error)
        const result = failWithBackoff(message)
        if (!result.ok) return result
        continue
      }

      let responseJson: unknown = null
      try {
        responseJson = await response.json()
      } catch {
        responseJson = null
      }

      if (!response.ok) {
        const message =
          isRecord(responseJson) && typeof responseJson.error === 'string'
            ? responseJson.error
            : `HTTP ${response.status}`
        const result = failWithBackoff(message)
        if (!result.ok) return result
        continue
      }

      sentGames++
      backoff.delete(nextId)

      const fresh = readOutbox()
      const game = fresh.games[nextId]
      if (game) {
        game.snapshotSyncedRev = Math.max(
          game.snapshotSyncedRev ?? 0,
          snapshotRev
        )
        cleanupFinished(fresh, game)
        writeOutbox(fresh)
      }
      continue
    }

    // Неожиданное состояние: ни обычных данных, ни снапшота — снимаем флаг.
    const fresh = readOutbox()
    const game = fresh.games[nextId]
    if (game) {
      game.syncedRev = Math.max(game.syncedRev, game.rev)
      writeOutbox(fresh)
    }
  }
}

/**
 * Отправляет outbox чанками. Никогда не бросает исключения наружу:
 * ошибки сети возвращаются в FlushResult и не должны ломать игру.
 */
export function flushOutbox(
  apiUrl: string | null,
  options: FlushOptions = {}
): Promise<FlushResult> {
  const baseUrl = normalizeApiUrl(apiUrl)
  if (!baseUrl) {
    return Promise.resolve({
      ok: true,
      sentGames: 0,
      remaining: 0,
      retryAt: null,
    })
  }
  if (inFlight) return inFlight

  const fetchImpl = options.fetchImpl ?? globalThis.fetch.bind(globalThis)
  const nowFn = options.now ?? Date.now
  const run = runFlush(baseUrl, fetchImpl, nowFn)
  inFlight = run
  return run.finally(() => {
    if (inFlight === run) inFlight = null
  })
}

/**
 * Вспомогательная функция для отладки/тестов: сколько записей ещё ждёт
 * отправки в outbox.
 */
export function getOutboxSummary(): {
  games: number
  pendingGames: number
  logs: number
  rounds: number
  snapshots: number
} {
  const outbox = readOutbox()
  let logs = 0
  let rounds = 0
  let snapshots = 0
  for (const game of Object.values(outbox.games)) {
    logs += game.logs.length
    rounds += Object.keys(game.rounds).length
    if (hasPendingSnapshot(game)) snapshots++
  }
  return {
    games: Object.keys(outbox.games).length,
    pendingGames: countPendingGames(outbox),
    logs,
    rounds,
    snapshots,
  }
}
