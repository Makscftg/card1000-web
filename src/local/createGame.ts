import { createGameState, startGame } from '../engine/game-engine'
import type { GameState } from '../engine/types'
import { toEngineRules } from '../types/gameRules'
import type { LocalGameConfig } from './types'
import { HUMAN_ID } from './types'

const BOT_NAMES = ['Bot Alice', 'Bot Bob'] as const

/**
 * Создаёт новую локальную партию: игрок и два бота, случайный раздающий.
 * Движок сразу начинает первую раздачу и торги.
 *
 * `allBots` используется только скриптом симуляции: человек тоже становится
 * ботом, чтобы партия проигрывалась целиком без UI.
 */
export function createLocalGame(
  config: LocalGameConfig,
  options: { allBots?: boolean } = {}
): GameState {
  const players = [
    {
      id: options.allBots ? 'bot_0' : HUMAN_ID,
      nickname: config.nickname.trim() || 'Вы',
    },
    ...BOT_NAMES.map((nickname, index) => ({
      id: `bot_${index + 1}`,
      nickname,
    })),
  ]

  const state = createGameState('local', players, toEngineRules(config.rules))
  state.dealerIndex = Math.floor(Math.random() * players.length)

  return startGame(state)
}
