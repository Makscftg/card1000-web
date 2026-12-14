import type { GameState, PlayerState } from '../engine/types'
import type { LocalGameConfig, ScoreHistoryEntry } from './types'
import { HUMAN_ID } from './types'

/** Ключ автосохранения. Не пересекается с настройками `card1000:*`. */
export const SAVE_STORAGE_KEY = 'card1000:save'

/** Версия формата сохранения. */
export const SAVE_VERSION = 1

/** Сколько последних записей журнала движка оставляем в сохранении. */
export const MAX_SAVED_LOGS = 200

/** Полный снимок активной партии для `localStorage`. */
export interface SavedGame {
  version: 1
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
 * Читает активное сохранение. Возвращает `null` для отсутствующего, битого,
 * устаревшего или завершённого сохранения.
 */
export function loadSavedGame(): SavedGame | null {
  try {
    const raw = localStorage.getItem(SAVE_STORAGE_KEY)
    if (!raw) return null

    const parsed: unknown = JSON.parse(raw)
    if (!isSavedGame(parsed)) return null
    if (parsed.state.status === 'finished') return null

    return parsed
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
