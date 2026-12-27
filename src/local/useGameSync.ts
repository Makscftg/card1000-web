import { useCallback, useEffect, useRef } from 'react'
import type { GameLogEntry, GameState } from '../engine/types'
import type { ScoreHistoryEntry } from './types'
import {
  enqueueSnapshot,
  flushOutbox,
  getSyncApiUrl,
  resetSyncBackoff,
  startOrResumeGame,
} from './cloudSync'

/** Пауза перед отправкой накопленных изменений (мс). */
export const SYNC_DEBOUNCE_MS = 1500

/** Сколько последних логов отправить при первом снимке/после перезагрузки. */
const MAX_INITIAL_LOGS = 200

/** Перекрытие при инкрементальной отправке логов (дубли решает log_key). */
const LOG_OVERLAP = 20

export interface UseGameSyncParams {
  state: GameState
  scoreHistory: ScoreHistoryEntry[]
  meId: string
  nickname: string
  resume?: boolean
}

/**
 * Фоновая синхронизация партии с Worker API. Полностью необязательная:
 * без VITE_SYNC_API_URL ничего не делает; ошибки только пишутся в console.
 */
export function useGameSync({
  state,
  scoreHistory,
  meId,
  nickname,
  resume = false,
}: UseGameSyncParams): void {
  const apiUrl = getSyncApiUrl()
  const gameIdRef = useRef<string | null>(null)
  const initializedRef = useRef(false)
  const seenLogCountRef = useRef(0)
  const prevRoundRef = useRef<number | null>(null)
  const resumeRef = useRef(resume)
  const scoreHistoryRef = useRef(scoreHistory)
  const debounceRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const retryRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  resumeRef.current = resume
  scoreHistoryRef.current = scoreHistory

  const scheduleFlush = useCallback(
    (delayMs: number) => {
      if (!apiUrl) return

      const run = () => {
        if (retryRef.current) {
          clearTimeout(retryRef.current)
          retryRef.current = null
        }
        void flushOutbox(apiUrl)
          .then((result) => {
            if (result.remaining > 0 && result.retryAt !== null) {
              if (retryRef.current) clearTimeout(retryRef.current)
              const wait = Math.max(0, result.retryAt - Date.now())
              retryRef.current = setTimeout(() => {
                retryRef.current = null
                run()
              }, wait)
            }
          })
          .catch((error) => {
            console.warn('[sync] flush failed:', error)
          })
      }

      if (delayMs <= 0) {
        if (debounceRef.current) {
          clearTimeout(debounceRef.current)
          debounceRef.current = null
        }
        run()
        return
      }

      // Не отодвигаем уже запланированную отправку: при непрерывных ходах
      // ботов логи всё равно уйдут через ~1.5 с от первого изменения.
      if (debounceRef.current === null) {
        debounceRef.current = setTimeout(() => {
          debounceRef.current = null
          run()
        }, delayMs)
      }
    },
    [apiUrl]
  )

  // Снимок состояния → outbox → отложенная отправка.
  useEffect(() => {
    if (!apiUrl) return

    const isFirst = !initializedRef.current
    if (isFirst) {
      initializedRef.current = true
      gameIdRef.current = startOrResumeGame(Boolean(resumeRef.current))
      seenLogCountRef.current = 0
      prevRoundRef.current = null
    }
    const gameId = gameIdRef.current
    if (!gameId) return

    const logs = state.logs ?? []
    let logSlice: GameLogEntry[]
    if (isFirst) {
      logSlice = logs.slice(-MAX_INITIAL_LOGS)
    } else {
      const previousCount = seenLogCountRef.current
      if (logs.length < previousCount) {
        logSlice = logs.slice(-MAX_INITIAL_LOGS)
      } else if (logs.length > previousCount) {
        logSlice = logs.slice(Math.max(0, previousCount - LOG_OVERLAP), logs.length)
      } else {
        logSlice = []
      }
    }
    seenLogCountRef.current = logs.length

    const previousRound = prevRoundRef.current
    const roundAdvanced =
      previousRound !== null && state.roundNumber !== previousRound
    prevRoundRef.current = state.roundNumber

    enqueueSnapshot({
      gameId,
      state,
      meId,
      nickname,
      scoreHistory: isFirst ? scoreHistoryRef.current : undefined,
      logEntries: logSlice,
    })

    if (roundAdvanced || state.status === 'finished') {
      scheduleFlush(0)
    } else {
      scheduleFlush(SYNC_DEBOUNCE_MS)
    }
  }, [state, meId, nickname, apiUrl, scheduleFlush])

  // Событие online и досылка при размонтировании.
  useEffect(() => {
    if (!apiUrl) return

    const handleOnline = () => {
      resetSyncBackoff()
      scheduleFlush(0)
    }
    window.addEventListener('online', handleOnline)

    return () => {
      window.removeEventListener('online', handleOnline)
      if (debounceRef.current) {
        clearTimeout(debounceRef.current)
        debounceRef.current = null
      }
      if (retryRef.current) {
        clearTimeout(retryRef.current)
        retryRef.current = null
      }
      void flushOutbox(apiUrl).catch((error) => {
        console.warn('[sync] flush on unmount failed:', error)
      })
    }
  }, [apiUrl, scheduleFlush])
}
