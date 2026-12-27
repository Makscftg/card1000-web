import type { GameState } from '../engine/types'
import type { RoundMark, ScoreHistoryEntry } from './types'

/** Строит запись истории раундов по текущему состоянию партии. */
export function buildHistoryEntry(state: GameState): ScoreHistoryEntry {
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
