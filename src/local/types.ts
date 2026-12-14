import type { Dispatch, SetStateAction } from 'react'
import type { GameRules } from '../types/gameRules'
import type { Card, GameState } from '../engine/types'

/** Конфигурация локальной партии: имя игрока и правила. */
export interface LocalGameConfig {
  nickname: string
  rules: GameRules
}

/** Компактные маркеры состояния игрока для истории раундов. */
export interface RoundMark {
  barrels: number
  barrelAttempts: number
  onBarrel: boolean
  bolts: number
  writeOffs: number
}

/** Одна строка истории раундов. */
export interface ScoreHistoryEntry {
  roundNumber: number
  scores: Record<string, number>
  marks: Record<string, RoundMark>
  writeOffLimit: number
}

/** Действия игрока, которые стол вызывает у локального контроллера. */
export interface LocalGameActions {
  placeBid: (amount: number) => void
  passBid: () => void
  takeTalon: () => void
  giveCards: (cards: Card[], targetPlayerIds: string[]) => void
  declareFinalBid: (amount: number) => void
  playCard: (card: Card) => void
  declareMarriage: (suit: string) => void
  writeOff: () => void
  requestTalonRedeal: () => void
}

/** Стабильный идентификатор игрока-человека. */
export const HUMAN_ID = 'you'

/** Состояние локальной партии и связанные с ним действия. */
export interface LocalGame {
  state: GameState
  meId: string
  actions: LocalGameActions
  scoreHistory: ScoreHistoryEntry[]
  setScoreHistory: Dispatch<SetStateAction<ScoreHistoryEntry[]>>
  isBotThinking: boolean
  lastError: string | null
}
