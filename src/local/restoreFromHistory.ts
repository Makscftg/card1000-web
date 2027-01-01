import {
  createGameState,
  startGame,
} from '../engine/game-engine'
import { GamePhase } from '../engine/types'
import type { GameLogEntry, GameState } from '../engine/types'
import {
  normalizeRules,
  toEngineRules,
  type GameRules,
} from '../types/gameRules'
import { normalizeSavedGame, type SavedGame } from './persistence'
import { HUMAN_ID, type RoundMark, type ScoreHistoryEntry } from './types'

export interface D1GameMeta {
  id: string
  playerId: string
  nickname: string | null
  rules: Record<string, unknown> | null
  status: string
  startedAt: number | null
  finishedAt: number | null
  updatedAt: number | null
  roundCount: number | null
  finalScores: unknown
  winnerNickname: string | null
  clientVersion: string | null
}

export interface D1Round {
  roundNumber: number
  scores: Record<string, number>
  marks: Record<string, Partial<RoundMark>>
  writeOffLimit: number
  recordedAt?: number | null
}

export interface D1Log {
  id?: number
  logKey?: string | null
  ts: number
  playerId: string | null
  action: string
  description: string
  data: unknown
}

export interface D1GameResponse {
  game: D1GameMeta
  rounds: D1Round[]
  logs: D1Log[]
  snapshot?: unknown
}

export interface ReconstructOptions {
  now?: number
  /** Пробрасывается в движок для детерминированных тестов. */
  random?: () => number
}

export interface ReconstructResult {
  savedGame: SavedGame
  mode: 'snapshot' | 'history'
  warnings: string[]
}

const BOT_NAMES: Record<string, string> = {
  bot_1: 'Bot Alice',
  bot_2: 'Bot Bob',
}

const DEFAULT_PLAYER_IDS = [HUMAN_ID, 'bot_1', 'bot_2']

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function safeNumber(value: unknown, fallback = 0): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback
}

function normalizeMark(value: unknown): RoundMark {
  const raw = isRecord(value) ? value : {}
  return {
    barrels: safeNumber(raw.barrels),
    barrelAttempts: safeNumber(raw.barrelAttempts),
    onBarrel: raw.onBarrel === true,
    bolts: safeNumber(raw.bolts),
    writeOffs: safeNumber(raw.writeOffs),
  }
}

function withTempRandom<T>(random: (() => number) | undefined, fn: () => T): T {
  if (!random) return fn()
  const original = Math.random
  Math.random = random
  try {
    return fn()
  } finally {
    Math.random = original
  }
}

function derivePlayerIds(rounds: D1Round[]): string[] {
  const ids: string[] = []
  const add = (id: string): void => {
    if (!ids.includes(id)) ids.push(id)
  }
  for (const id of DEFAULT_PLAYER_IDS) add(id)
  for (const round of rounds) {
    if (isRecord(round.scores)) {
      for (const id of Object.keys(round.scores)) add(id)
    }
  }
  // Сохраняем стабильный порядок: you, bot_1, bot_2, затем остальные.
  const ordered = DEFAULT_PLAYER_IDS.filter((id) => ids.includes(id))
  for (const id of ids) {
    if (!ordered.includes(id)) ordered.push(id)
  }
  return ordered.slice(0, 3)
}

function deriveGoldenKon(logs: D1Log[]): {
  goldenKon: boolean
  goldenKonRound: number
  goldenKonSuccess: boolean
  goldenKonCycles: number
  goldenKonWriteOffs: Record<string, number>
} {
  let goldenKon = false
  let goldenKonRound = 0
  let goldenKonSuccess = false
  let goldenKonCycles = 0
  let goldenKonWriteOffs: Record<string, number> = {}
  for (const log of logs) {
    const data = isRecord(log.data) ? log.data : {}
    if (log.action === 'GOLDEN_KON') {
      goldenKon = true
      const round = safeNumber(data.round, 1)
      goldenKonRound = round
      goldenKonCycles = Math.max(goldenKonCycles, safeNumber(data.cycle, 0))
      if (round === 1) {
        goldenKonSuccess = false
        goldenKonWriteOffs = {}
      }
    } else if (log.action === 'GOLDEN_KON_SUCCESS') {
      goldenKonSuccess = true
    } else if (log.action === 'GOLDEN_KON_FINISHED') {
      if (data.reason === 'success') goldenKonSuccess = true
      goldenKon = false
      goldenKonRound = 0
      goldenKonWriteOffs = {}
    } else if (log.action === 'GOLDEN_KON_RESET') {
      goldenKonSuccess = false
      goldenKonWriteOffs = {}
    } else if (
      log.action === 'WRITE_OFF' &&
      data.goldenKon === true &&
      typeof log.playerId === 'string' &&
      log.playerId
    ) {
      goldenKonWriteOffs[log.playerId] = (goldenKonWriteOffs[log.playerId] ?? 0) + 1
    }
  }
  return {
    goldenKon,
    goldenKonRound,
    goldenKonSuccess,
    goldenKonCycles,
    goldenKonWriteOffs,
  }
}

function deriveDealerIndex(logs: D1Log[], playerIds: string[]): number {
  let dealerIndex = 0
  for (const log of logs) {
    if (log.action !== 'BID') continue
    const data = isRecord(log.data) ? log.data : {}
    if (data.implicit !== true) continue
    const index = log.playerId ? playerIds.indexOf(log.playerId) : -1
    if (index >= 0) dealerIndex = index
  }
  return dealerIndex
}

function reconstructFromHistory(
  payload: D1GameResponse,
  options: ReconstructOptions
): ReconstructResult {
  const { game, rounds } = payload
  const logs = [...(payload.logs ?? [])].sort((a, b) => a.ts - b.ts)
  const warnings: string[] = []

  if (!Array.isArray(rounds) || rounds.length === 0) {
    throw new Error('В базе нет раундов партии для восстановления')
  }
  if (
    game.status === 'finished' ||
    (game.finalScores !== null && game.finalScores !== undefined)
  ) {
    throw new Error('Партия уже завершена — продолжать её нельзя')
  }
  if (!isRecord(game.rules)) {
    throw new Error('В базе нет правил партии')
  }

  const now = options.now ?? Date.now()
  const clientRules: GameRules = normalizeRules(
    game.rules as unknown as Partial<GameRules>
  )
  const sortedRounds = [...rounds].sort(
    (a, b) => a.roundNumber - b.roundNumber
  )
  const latestRound = sortedRounds[sortedRounds.length - 1]
  const playerIds = derivePlayerIds(sortedRounds)
  const nickname = (game.nickname ?? '').trim() || HUMAN_ID
  const players = playerIds.map((id) => ({
    id,
    nickname: id === HUMAN_ID ? nickname : BOT_NAMES[id] ?? id,
  }))

  const state: GameState = createGameState(
    'local',
    players,
    toEngineRules(clientRules)
  )

  for (const player of state.players) {
    player.score = safeNumber(latestRound.scores?.[player.id])
    const marks = normalizeMark(latestRound.marks?.[player.id])
    player.isOnBarrel = marks.onBarrel
    player.barrelAttempts = marks.barrelAttempts
    player.barrelSlides = Math.max(
      0,
      marks.barrels - (marks.onBarrel ? 1 : 0)
    )
    player.bolts = marks.bolts
    player.writeOffs = marks.writeOffs
  }

  const goldenKon = deriveGoldenKon(logs)
  for (const player of state.players) {
    player.goldenKonWriteOffs = goldenKon.goldenKonWriteOffs[player.id] ?? 0
  }
  const roundNumber = Math.max(
    1,
    safeNumber(game.roundCount, 1),
    ...sortedRounds.map((round) => round.roundNumber)
  )
  const dealerIndex = deriveDealerIndex(logs, playerIds)
  const historyLogs: GameLogEntry[] = logs.slice(-200).map((log) => ({
    timestamp: log.ts,
    playerId: log.playerId ?? undefined,
    action: log.action,
    description: log.description,
    data: log.data ?? null,
  }))

  state.status = 'waiting'
  state.phase = GamePhase.WAITING
  state.roundNumber = roundNumber
  state.dealerIndex = dealerIndex
  state.currentPlayerIndex = dealerIndex
  state.goldenKon = goldenKon.goldenKon
  state.goldenKonRound = goldenKon.goldenKonRound
  state.goldenKonSuccess = goldenKon.goldenKonSuccess
  state.goldenKonCycles = goldenKon.goldenKonCycles
  state.logs = historyLogs
  state.createdAt = safeNumber(game.startedAt, logs[0]?.ts ?? now)
  state.updatedAt = safeNumber(game.updatedAt, now)

  const restoredState = withTempRandom(options.random, () => startGame(state))

  const scoreHistory: ScoreHistoryEntry[] = sortedRounds
    .map((round) => {
      const scores: Record<string, number> = {}
      const marks: Record<string, RoundMark> = {}
      for (const id of playerIds) {
        scores[id] = safeNumber(round.scores?.[id])
        marks[id] = normalizeMark(round.marks?.[id])
      }
      return {
        roundNumber: round.roundNumber,
        scores,
        marks,
        writeOffLimit: safeNumber(round.writeOffLimit),
      }
    })
    .sort((a, b) => b.roundNumber - a.roundNumber)

  warnings.push(
    `В D1 нет полного снапшота этой партии: счёт, метки, правила и история восстановлены, но рука и прикуп раунда ${roundNumber} не сохранялись — раунд пересдан заново.`
  )

  return {
    savedGame: {
      version: 3,
      savedAt: now,
      config: { nickname, rules: clientRules },
      state: restoredState,
      scoreHistory,
    },
    mode: 'history',
    warnings,
  }
}

/**
 * Восстанавливает партию из ответа `GET /api/games/:id`:
 *  - при наличии `snapshot` возвращает точный снимок (рука, прикуп, фаза);
 *  - иначе пересобирает счёт/метки/историю из `game_rounds` и заново
 *    раздаёт текущий раунд (скрытые карты в логах не хранятся).
 */
export function reconstructFromD1(
  payload: D1GameResponse,
  options: ReconstructOptions = {}
): ReconstructResult {
  if (!payload || !isRecord(payload.game)) {
    throw new Error('Некорректный ответ API: нет game')
  }
  const warnings: string[] = []

  if (payload.snapshot) {
    const snapshot = normalizeSavedGame(payload.snapshot)
    if (snapshot) {
      if (snapshot.state.status === 'finished') {
        throw new Error('Партия уже завершена — продолжать её нельзя')
      }
      return {
        savedGame: snapshot,
        mode: 'snapshot',
        warnings,
      }
    }
    warnings.push('Снапшот в базе повреждён — восстановление по истории.')
  }

  const result = reconstructFromHistory(payload, options)
  return {
    savedGame: result.savedGame,
    mode: result.mode,
    warnings: [...warnings, ...result.warnings],
  }
}
