import {
  placeBid,
  passBid,
  takeTalon,
  giveCards,
  declareFinalBid,
  playCard,
  declareMarriage,
  requestTalonRedeal,
  writeOff as engineWriteOff,
} from '../engine/game-engine'
import {
  chooseBid,
  chooseCard,
  chooseDiscard,
  chooseFinalBid,
  chooseMarriage,
  chooseWriteOff,
} from '../engine/strategy'
import { GamePhase } from '../engine/types'
import type { Card, GameState, PlayerState } from '../engine/types'

/** Бот определяется по префиксу идентификатора. */
export function isBotId(id: string): boolean {
  return id.startsWith('bot_')
}

/** Ходит ли сейчас бот. */
export function currentIsBot(state: GameState): boolean {
  const player = state.players[state.currentPlayerIndex]
  return !!player && isBotId(player.id)
}

function currentPlayer(state: GameState): PlayerState {
  return state.players[state.currentPlayerIndex]
}

/** Требовать ли пересдачу из-за пустого прикупа (правило + условия). */
function shouldRequestTalonRedeal(state: GameState): boolean {
  return (
    state.rules.redealTalonUnder5 === true &&
    state.bid === 100 &&
    (state.talonPoints ?? 99) < 5
  )
}

/** Снести две карты соперникам (по одной каждому для 3 игроков). */
function giveTwoCards(state: GameState, bot: PlayerState): GameState {
  if (shouldRequestTalonRedeal(state)) {
    return requestTalonRedeal(state, bot.id)
  }

  if (chooseWriteOff(state, bot)) {
    return engineWriteOff(state, bot.id)
  }

  const cards = chooseDiscard(bot.hand, state.trumpSuit, 2)
  const targets = state.players
    .filter((p) => p.id !== bot.id)
    .map((p) => p.id)

  return giveCards(state, bot.id, cards, targets)
}

/**
 * Разыгрывает один ход бота в фазе взяток.
 * Если бот ведёт взятку и может объявить марьяж — объявляет и играет K/Q,
 * чтобы получить бонус. Иначе играет выбранной картой.
 */
function playBotCard(state: GameState, bot: PlayerState): GameState {
  const marriageSuit = chooseMarriage(state, bot)
  if (marriageSuit) {
    const withMarriage = declareMarriage(state, bot.id, marriageSuit)
    const updatedBot = withMarriage.players.find((p) => p.id === bot.id) ?? bot
    const bonusCard = updatedBot.hand.find(
      (c: Card) =>
        c.suit === marriageSuit && (c.rank === 'K' || c.rank === 'Q')
    )
    if (bonusCard) return playCard(withMarriage, bot.id, bonusCard)

    const fallback = chooseCard(withMarriage, updatedBot)
    if (!fallback) throw new Error(`Bot ${bot.nickname}: нет допустимой карты`)
    return playCard(withMarriage, bot.id, fallback)
  }

  const card = chooseCard(state, bot)
  if (!card) throw new Error(`Bot ${bot.nickname}: нет допустимой карты`)
  return playCard(state, bot.id, card)
}

/**
 * Один ход текущего игрока-бота. Чистая функция без таймеров:
 * планированием задержки занимается React-хук.
 *
 * Если сейчас не ход бота — возвращает состояние без изменений.
 */
export function runBotTurn(state: GameState): GameState {
  if (state.status === 'finished') return state
  if (!currentIsBot(state)) return state

  const bot = currentPlayer(state)

  switch (state.phase) {
    case GamePhase.BIDDING: {
      const bid = chooseBid(state, bot)
      return bid === null ? passBid(state, bot.id) : placeBid(state, bot.id, bid)
    }

    case GamePhase.TALON_OPEN:
      return takeTalon(state, bot.id)

    case GamePhase.GIVE_CARDS:
      return giveTwoCards(state, bot)

    case GamePhase.DECLARE_FINAL_BID:
      if (chooseWriteOff(state, bot)) {
        return engineWriteOff(state, bot.id)
      }
      return declareFinalBid(state, bot.id, chooseFinalBid(state, bot))

    case GamePhase.TRICK_PLAYING:
      return playBotCard(state, bot)

    default:
      return state
  }
}
