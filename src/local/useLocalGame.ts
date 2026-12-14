import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  placeBid as enginePlaceBid,
  passBid as enginePassBid,
  takeTalon as engineTakeTalon,
  giveCards as engineGiveCards,
  declareFinalBid as engineDeclareFinalBid,
  playCard as enginePlayCard,
  declareMarriage as engineDeclareMarriage,
  writeOff as engineWriteOff,
  requestTalonRedeal as engineRequestTalonRedeal,
} from '../engine/game-engine'
import type { Card, GameState } from '../engine/types'
import { createLocalGame } from './createGame'
import { currentIsBot, runBotTurn } from './botTurn'
import { clearSavedGame, saveGame, SAVE_VERSION } from './persistence'
import type {
  LocalGameActions,
  LocalGameConfig,
  RoundMark,
  ScoreHistoryEntry,
} from './types'
import { HUMAN_ID } from './types'

/** Задержка перед ходом бота (мс), чтобы ходы было видно за столом. */
export const BOT_DELAY_MS = 800

export interface LocalGameInitial {
  state: GameState
  scoreHistory?: ScoreHistoryEntry[]
}

export interface UseLocalGameResult {
  state: GameState
  meId: string
  actions: LocalGameActions
  scoreHistory: ScoreHistoryEntry[]
  setScoreHistory: React.Dispatch<React.SetStateAction<ScoreHistoryEntry[]>>
  isBotThinking: boolean
  lastError: string | null
  clearError: () => void
}

function errorMessage(error: unknown): string {
  if (error instanceof Error) return error.message
  return String(error)
}

/** Строит запись истории по текущему состоянию партии. */
function buildHistoryEntry(state: GameState): ScoreHistoryEntry {
  const key = state.status === 'finished' ? state.roundNumber + 1 : state.roundNumber
  const scores: Record<string, number> = {}
  const marks: Record<string, RoundMark> = {}

  for (const player of state.players) {
    scores[player.id] = player.score
    marks[player.id] = {
      barrels: (player.barrelSlides ?? 0) + (player.isOnBarrel ? 1 : 0),
      barrelAttempts: player.barrelAttempts ?? 0,
      onBarrel: !!player.isOnBarrel,
      bolts: player.bolts ?? 0,
      writeOffs: player.writeOffs ?? 0,
    }
  }

  return {
    roundNumber: key,
    scores,
    marks,
    writeOffLimit: state.rules?.writeOffLimit ?? 0,
  }
}

/**
 * Локальный контроллер партии: состояние, действия игрока и автоматические
 * ходы ботов. Сеть не используется.
 */
export function useLocalGame(
  config: LocalGameConfig,
  initial?: LocalGameInitial
): UseLocalGameResult {
  const { nickname, rules } = config
  const [state, setState] = useState<GameState>(
    () => initial?.state ?? createLocalGame(config)
  )
  const [scoreHistory, setScoreHistory] = useState<ScoreHistoryEntry[]>(
    initial?.scoreHistory ?? []
  )
  const [lastError, setLastError] = useState<string | null>(null)

  const stateRef = useRef(state)
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  // Применяет действие движка синхронно к актуальному состоянию.
  const apply = useCallback((fn: (current: GameState) => GameState) => {
    try {
      const next = fn(stateRef.current)
      stateRef.current = next
      setState(next)
      setLastError(null)
    } catch (error) {
      const message = errorMessage(error)
      setLastError(message)
      console.error('[local game]', message)
    }
  }, [])

  const actions = useMemo<LocalGameActions>(
    () => ({
      placeBid: (amount) => apply((s) => enginePlaceBid(s, HUMAN_ID, amount)),
      passBid: () => apply((s) => enginePassBid(s, HUMAN_ID)),
      takeTalon: () => apply((s) => engineTakeTalon(s, HUMAN_ID)),
      giveCards: (cards: Card[], targetIds: string[]) =>
        apply((s) => engineGiveCards(s, HUMAN_ID, cards, targetIds)),
      declareFinalBid: (amount) =>
        apply((s) => engineDeclareFinalBid(s, HUMAN_ID, amount)),
      playCard: (card) => apply((s) => enginePlayCard(s, HUMAN_ID, card)),
      declareMarriage: (suit) =>
        apply((s) => engineDeclareMarriage(s, HUMAN_ID, suit)),
      writeOff: () => apply((s) => engineWriteOff(s, HUMAN_ID)),
      requestTalonRedeal: () => apply((s) => engineRequestTalonRedeal(s, HUMAN_ID)),
    }),
    [apply]
  )

  // Автоматические ходы ботов: один таймер, очищается при смене состояния.
  useEffect(() => {
    if (timerRef.current) {
      clearTimeout(timerRef.current)
      timerRef.current = null
    }

    if (state.status === 'finished') return
    if (!currentIsBot(state)) return

    timerRef.current = setTimeout(() => {
      timerRef.current = null
      const current = stateRef.current
      if (current.status === 'finished') return
      if (!currentIsBot(current)) return

      try {
        const next = runBotTurn(current)
        if (next === current) {
          setLastError('Бот не смог сделать ход: неизвестное состояние')
          return
        }
        stateRef.current = next
        setState(next)
      } catch (error) {
        const message = errorMessage(error)
        setLastError(message)
        console.error('[bot]', message)
      }
    }, BOT_DELAY_MS)

    return () => {
      if (timerRef.current) {
        clearTimeout(timerRef.current)
        timerRef.current = null
      }
    }
  }, [state])

  // История раундов: добавляем запись при смене раунда/финале.
  useEffect(() => {
    if (state.roundNumber <= 0) return
    const entry = buildHistoryEntry(state)
    setScoreHistory((prev) =>
      prev.some((item) => item.roundNumber === entry.roundNumber)
        ? prev
        : [entry, ...prev].slice(0, 12)
    )
  }, [state.roundNumber, state.players, state.status])

  // Автосохранение: пишем снимок после короткой паузы, чтобы не сохранять
  // каждый промежуточный рендер. Завершённую партию не храним.
  useEffect(() => {
    if (state.status === 'finished') {
      clearSavedGame()
      return
    }

    const timer = setTimeout(() => {
      saveGame({
        version: SAVE_VERSION,
        savedAt: Date.now(),
        // Только настройки партии: в config может прийти служебное поле
        // resume, которое не должно попадать в сохранение.
        config: { nickname, rules },
        state,
        scoreHistory,
      })
    }, 300)

    return () => clearTimeout(timer)
  }, [state, scoreHistory, nickname, rules])

  const isBotThinking =
    state.status !== 'finished' && currentIsBot(state)

  const clearError = useCallback(() => setLastError(null), [])

  return {
    state,
    meId: HUMAN_ID,
    actions,
    scoreHistory,
    setScoreHistory,
    isBotThinking,
    lastError,
    clearError,
  }
}
