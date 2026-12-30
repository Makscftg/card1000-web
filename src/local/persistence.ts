import type { GameState, PlayerState } from '../engine/types'
import type { LocalGameConfig, ScoreHistoryEntry } from './types'
import { HUMAN_ID } from './types'

/** Ключ автосохранения. Не пересекается с настройками `card1000:*`. */
export const SAVE_STORAGE_KEY = 'card1000:save'

/** Версия формата сохранения (3 — раунды с 1, история с ключами 1..N). */
export const SAVE_VERSION = 3

/** Сколько последних записей журнала движка оставляем в сохранении. */
export const MAX_SAVED_LOGS = 200

export interface SavedGame {
  version: 3
  savedAt: number
  config: LocalGameConfig
  state: GameState
  scoreHistory: ScoreHistoryEntry[]
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isPlayer(value: unknown): value is PlayerState {
  if (!isRecord(value)) return false
  return (
    typeof value.id === 'string' &&
    typeof value.nickname === 'string' &&
    typeof value.score === 'number' &&
    Array.isArray(value.hand)
  )
}

/**
 * Минимальная проверка формы состояния: её достаточно, чтобы не пускать в
 * приложение заведомо битые данные, но без полной валидации движка.
 */
function isGameState(value: unknown): value is GameState {
  if (!isRecord(value)) return false
  if (typeof value.id !== 'string') return false
  if (typeof value.status !== 'string') return false
  if (typeof value.phase !== 'string') return false
  if (!Array.isArray(value.players) || value.players.length !== 3) return false
  if (!value.players.every(isPlayer)) return false
  if (!value.players.some((player) => player.id === HUMAN_ID)) return false
  if (typeof value.currentPlayerIndex !== 'number') return false
  if (
    value.currentPlayerIndex < 0 ||
    value.currentPlayerIndex >= value.players.length
  ) {
    return false
  }
  if (typeof value.bid !== 'number') return false
  if (typeof value.roundNumber !== 'number') return false
  if (!isRecord(value.rules)) return false
  if (
    !Array.isArray(value.talon) ||
    !Array.isArray(value.tricks) ||
    !Array.isArray(value.currentTrick) ||
    !Array.isArray(value.discard) ||
    !Array.isArray(value.logs)
  ) {
    return false
  }
  return true
}

function isScoreHistory(value: unknown): value is ScoreHistoryEntry[] {
  if (!Array.isArray(value)) return false
  return value.every((entry) => {
    if (!isRecord(entry)) return false
    return (
      typeof entry.roundNumber === 'number' &&
      isRecord(entry.scores) &&
      isRecord(entry.marks) &&
      typeof entry.writeOffLimit === 'number'
    )
  })
}

function isSavedGame(value: unknown): value is SavedGame {
  if (!isRecord(value)) return false
  if (value.version !== SAVE_VERSION) return false
  if (typeof value.savedAt !== 'number') return false
  if (!isRecord(value.config)) return false
  if (typeof value.config.nickname !== 'string') return false
  if (!isRecord(value.config.rules)) return false
  if (!isGameState(value.state)) return false
  if (!isScoreHistory(value.scoreHistory)) return false
  return true
}

/**
 * Приводит старые сохранения к актуальному формату (v3, раунды с 1):
 *  - v1 уже нумеровала раунды с 1 и хранила ключи истории 1..N — просто
 *    поднимаем версию;
 *  - v2 нумеровала раунды с 0 — прибавляем 1 к номеру раунда и ключам истории.
 */
function migrateSavedGame(value: Record<string, unknown>): SavedGame | null {
  if (!isRecord(value.config) || typeof value.config.nickname !== 'string') return null
  if (!isRecord(value.config.rules)) return null
  if (!isRecord(value.state) || !isGameState(value.state)) return null
  if (!isScoreHistory(value.scoreHistory)) return null
  if (typeof value.savedAt !== 'number') return null

  const shift = value.version === 2 ? 1 : 0
  const state = shift
    ? { ...value.state, roundNumber: value.state.roundNumber + shift }
    : value.state
  let scoreHistory = value.scoreHistory
  if (shift) {
    const seen = new Set<number>()
    scoreHistory = scoreHistory
      .map((entry) => ({ ...entry, roundNumber: entry.roundNumber + shift }))
      .filter((entry) => {
        if (seen.has(entry.roundNumber)) return false
        seen.add(entry.roundNumber)
        return true
      })
  }

  return {
    version: SAVE_VERSION,
    savedAt: value.savedAt,
    config: value.config as unknown as SavedGame['config'],
    state,
    scoreHistory,
  }
}

/**
 * Проверяет и приводит сохранение (v1/v2/v3) к актуальному формату.
 * Возвращает `null` для битых или неподходящих данных.
 */
export function normalizeSavedGame(value: unknown): SavedGame | null {
  if (!isRecord(value)) return null
  if (value.version === 1 || value.version === 2) {
    return migrateSavedGame(value)
  }
  if (isSavedGame(value)) return value
  return null
}

/**
 * Читает активное сохранение. Возвращает `null` для отсутствующего, битого,
 * устаревшего или завершённого сохранения. Старые сохранения (v1/v2)
 * переводятся в актуальный формат.
 */
export function loadSavedGame(): SavedGame | null {
  try {
    const raw = localStorage.getItem(SAVE_STORAGE_KEY)
    if (!raw) return null

    const parsed: unknown = JSON.parse(raw)
    const save = normalizeSavedGame(parsed)
    if (!save) return null
    if (save.state.status === 'finished') return null

    return save
  } catch {
    return null
  }
}

/**
 * Записывает снимок партии. Журнал движка обрезается, а завершённое состояние
 * не сохраняется как активное. При переполнении хранилища сохранение тихо
 * удаляется, чтобы игра продолжалась.
 */
export function saveGame(save: SavedGame): void {
  if (save.state.status === 'finished') {
    clearSavedGame()
    return
  }

  try {
    const state: GameState = {
      ...save.state,
      logs: save.state.logs.slice(-MAX_SAVED_LOGS),
    }
    const payload: SavedGame = {
      version: SAVE_VERSION,
      savedAt: save.savedAt,
      config: save.config,
      state,
      scoreHistory: save.scoreHistory,
    }
    localStorage.setItem(SAVE_STORAGE_KEY, JSON.stringify(payload))
  } catch (error) {
    console.warn('[persistence] не удалось сохранить партию:', error)
    clearSavedGame()
  }
}

/** Удаляет сохранение; ошибки хранилища не должны ломать игру. */
export function clearSavedGame(): void {
  try {
    localStorage.removeItem(SAVE_STORAGE_KEY)
  } catch {
    // localStorage недоступен (приватный режим) — очищать нечего
  }
}

/** Есть ли активная партия, которую можно продолжить. */
export function hasSavedGame(): boolean {
  return loadSavedGame() !== null
}
