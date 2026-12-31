import type { GameState, RoundLastTrick, Trick } from '../engine/types'

/** Данные для просмотра последней взятки в интерфейсе. */
export interface LastTrickViewData {
  trick: Trick
  roundNumber: number
  trickNumber: number
  isPreviousRound: boolean
}

function fromStored(stored: RoundLastTrick): LastTrickViewData {
  return {
    trick: stored.trick,
    roundNumber: stored.roundNumber,
    trickNumber: stored.trickNumber,
    isPreviousRound: true,
  }
}

/**
 * Единственная показываемая последняя взятка: самая свежая завершённая
 * взятка текущего раунда, а если в текущем раунде взяток ещё не было —
 * последняя взятка прошлого раунда.
 */
export function getLatestTrick(state: GameState): LastTrickViewData | null {
  if (state.tricks.length > 0) {
    return {
      trick: state.tricks[state.tricks.length - 1],
      roundNumber: state.roundNumber,
      trickNumber: state.tricks.length,
      isPreviousRound: false,
    }
  }
  return state.previousRoundLastTrick ? fromStored(state.previousRoundLastTrick) : null
}
