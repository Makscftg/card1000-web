/**
 * Смоук-тесты локальных ботов без React.
 * Запуск: npx tsx scripts/bot-smoke.ts
 */
import { DEFAULT_GAME_RULES, normalizeRules } from '../src/types/gameRules'
import type { GameRules } from '../src/types/gameRules'
import { createLocalGame } from '../src/local/createGame'
import { runBotTurn } from '../src/local/botTurn'
import { chooseWriteOff } from '../src/engine/strategy'
import { GamePhase } from '../src/engine/types'
import type { Card, GameState, PlayerState } from '../src/engine/types'

const MAX_STEPS = 20000
let failures = 0

function check(name: string, condition: boolean, detail?: string): void {
  if (condition) {
    console.log(`  ok  ${name}`)
  } else {
    failures++
    console.error(`  FAIL ${name}${detail ? ` — ${detail}` : ''}`)
  }
}

function rules(overrides: Partial<GameRules> = {}): GameRules {
  return normalizeRules({ ...DEFAULT_GAME_RULES, ...overrides })
}

function newGame(overrides: Partial<GameRules> = {}): GameState {
  return createLocalGame({ nickname: 'Smoke', rules: rules(overrides) }, { allBots: true })
}

/** Прокручивает партию до выполнения предиката (или лимита шагов). */
function runUntil(
  state: GameState,
  predicate: (s: GameState) => boolean,
  maxSteps = MAX_STEPS
): GameState | null {
  let current = state
  for (let step = 0; step < maxSteps; step++) {
    if (predicate(current)) return current
    if (current.status === 'finished') return null
    const next = runBotTurn(current)
    if (next === current) return null
    current = next
  }
  return null
}

function testAllPassDoesNotHang(): void {
  console.log('all pass with dealerOpensAt100=false')
  const state = runUntil(newGame({ dealerOpensAt100: false }), (s) => s.status === 'finished')
  check('full game finishes', state !== null, 'не завершилась')
  if (state) {
    check('several rounds played', state.roundNumber > 1, String(state.roundNumber))
  }
}

function testBidderTakesTalonAndDiscards(): void {
  console.log('bidder takes talon and gives 2 cards')
  // Слабый заказчик теперь может расписаться вместо сноса — ищем
  // раздачу, где бот будет сносить карты.
  const giveState = runUntil(newGame(), (s) => {
    if (s.phase !== GamePhase.GIVE_CARDS) return false
    const bidder = s.players.find((p) => p.id === s.bidderId)
    return !!bidder && !chooseWriteOff(s, bidder)
  })
  if (!giveState) {
    check('reached give_cards phase without write-off', false)
    return
  }

  const bidder = giveState.players.find((p) => p.id === giveState.bidderId)
  check('bidder found', !!bidder)
  if (!bidder) return
  check('bidder has 10 cards before discard', bidder.hand.length === 10, String(bidder.hand.length))

  const beforeHands = new Map(giveState.players.map((p) => [p.id, p.hand.length]))
  const next = runBotTurn(giveState)
  const nextBidder = next.players.find((p) => p.id === bidder.id)!

  check('phase moves to final bid', next.phase === GamePhase.DECLARE_FINAL_BID, next.phase)
  check('bidder has 8 cards after discard', nextBidder.hand.length === 8, String(nextBidder.hand.length))
  for (const p of next.players) {
    if (p.id === bidder.id) continue
    check(
      `${p.nickname} got exactly one card`,
      p.hand.length === beforeHands.get(p.id)! + 1,
      `${beforeHands.get(p.id)} -> ${p.hand.length}`
    )
  }
}

/** Меняет местами две карты между руками, сохраняя уникальность колоды. */
function swapCards(from: PlayerState, fromCard: Card, to: PlayerState, toCard: Card): void {
  from.hand = from.hand.map((c) => (c === fromCard ? toCard : c))
  to.hand = to.hand.map((c) => (c === toCard ? fromCard : c))
}

function testMarriageDeclaredAndPlayed(): void {
  console.log('marriage: bot declares and plays K/Q')
  const leadState = runUntil(
    newGame({ marriageFromFirstTrick: true }),
    (s) => s.phase === GamePhase.TRICK_PLAYING && s.currentTrick.length === 0
  )
  if (!leadState) {
    check('reached trick_playing with empty trick', false)
    return
  }

  const bot = leadState.players[leadState.currentPlayerIndex]
  const king = findCard(leadState, 'hearts', 'K')
  const queen = findCard(leadState, 'hearts', 'Q')
  check('hearts K and Q exist in the deal', !!king && !!queen)
  if (!king || !queen) return

  // Перекладываем K и Q червей боту, отдавая взамен его карты.
  ensureCardInHand(leadState, bot, king)
  ensureCardInHand(leadState, bot, queen)

  // Тест про червовый брак: убираем из руки бота возможные пары K+Q
  // других мастей, иначе chooseMarriage может выбрать другую масть.
  for (const suit of ['diamonds', 'clubs', 'spades'] as const) {
    const suitCards = bot.hand.filter((c) => c.suit === suit)
    if (!suitCards.some((c) => c.rank === 'K') || !suitCards.some((c) => c.rank === 'Q')) {
      continue
    }
    const extra = suitCards.find((c) => c.rank === 'K' || c.rank === 'Q')!
    const donor = leadState.players.find(
      (p) => p.id !== bot.id && p.hand.some((c) => c.rank !== 'K' && c.rank !== 'Q')
    )
    const donorCard = donor?.hand.find((c) => c.rank !== 'K' && c.rank !== 'Q')
    if (donor && donorCard) swapCards(donor, donorCard, bot, extra)
  }

  bot.marriagePoints = 0
  bot.marriageSuit = undefined

  const next = runBotTurn(leadState)
  const played = next.currentTrick[0]?.card

  check('trump is hearts', next.trumpSuit === 'hearts', String(next.trumpSuit))
  check('bot is trump declarer', next.trumpDeclarerId === bot.id, String(next.trumpDeclarerId))
  check(
    'bot played K or Q of hearts',
    !!played && played.suit === 'hearts' && (played.rank === 'K' || played.rank === 'Q'),
    played ? `${played.rank}${played.suit}` : 'нет карты'
  )
  const after = next.players.find((p) => p.id === bot.id)!
  check('marriage points assigned', (after.marriagePoints ?? 0) > 0, String(after.marriagePoints))
}

function findCard(state: GameState, suit: string, rank: string): Card | null {
  for (const player of state.players) {
    const card = player.hand.find((c) => c.suit === suit && c.rank === rank)
    if (card) return card
  }
  return null
}

function ensureCardInHand(state: GameState, bot: PlayerState, card: Card): void {
  if (bot.hand.some((c) => c.suit === card.suit && c.rank === card.rank)) return
  const owner = state.players.find(
    (p) => p.id !== bot.id && p.hand.some((c) => c.suit === card.suit && c.rank === card.rank)
  )
  if (!owner) return
  const ownerCard = owner.hand.find((c) => c.suit === card.suit && c.rank === card.rank)!
  const botCard = bot.hand.find(
    (c) => !(c.suit === 'hearts' && (c.rank === 'K' || c.rank === 'Q'))
  )!
  swapCards(owner, ownerCard, bot, botCard)
}

function testNextRoundStarts(): void {
  console.log('engine advances to the next round after 8 tricks')
  const state = runUntil(newGame(), (s) => s.roundNumber >= 2)
  check('round number advanced', state !== null && state.roundNumber >= 2, state ? String(state.roundNumber) : 'нет')
}

function main(): void {
  try {
    testAllPassDoesNotHang()
    testBidderTakesTalonAndDiscards()
    testMarriageDeclaredAndPlayed()
    testNextRoundStarts()
  } catch (error) {
    failures++
    console.error('Unexpected error:', error)
  }

  if (failures > 0) {
    console.error(`\nFAILED: ${failures} check(s)`)
    process.exit(1)
  }
  console.log('\nOK')
}

main()
