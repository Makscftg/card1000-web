/**
 * Смоук-тест движка без ботов и без браузера.
 * Запуск: npx tsx scripts/engine-smoke.ts
 */
import {
  createGameState,
  startGame,
  passBid,
  takeTalon,
  requestTalonRedeal,
} from '../src/engine/game-engine'
import { GamePhase } from '../src/engine/types'
import type { Card, GameState, Trick } from '../src/engine/types'
import { simulationPoints } from '../src/engine/simulation'
import { estimateBidMakeChance } from '../src/engine/bid-simulation'
import { chooseBid, chooseDiscard, heuristicCard } from '../src/engine/strategy'

const PLAYERS = [
  { id: 'p0', nickname: 'Player 0' },
  { id: 'p1', nickname: 'Player 1' },
  { id: 'p2', nickname: 'Player 2' },
]

let failures = 0

function check(name: string, condition: boolean, detail?: string): void {
  if (condition) {
    console.log(`  ok  ${name}`)
  } else {
    failures++
    console.error(`  FAIL ${name}${detail ? ` — ${detail}` : ''}`)
  }
}

function testDeal(): void {
  console.log('deal / startGame')
  const state = createGameState('smoke-deal', PLAYERS, { dealerOpensAt100: true })
  state.dealerIndex = 1
  const next = startGame(state)

  check('phase is bidding', next.phase === GamePhase.BIDDING, next.phase)
  check(
    'each player has 7 cards',
    next.players.every((p) => p.hand.length === 7),
    next.players.map((p) => p.hand.length).join(',')
  )
  check('talon has 3 cards', next.talon.length === 3, String(next.talon.length))
  check('bid is 100 (dealer opens)', next.bid === 100, String(next.bid))
  check(
    'bidder is dealer',
    next.bidderId === next.players[next.dealerIndex].id,
    String(next.bidderId)
  )
}

function testAllPassForcesDealer(): void {
  console.log('all pass with dealerOpensAt100=false')
  const state = createGameState('smoke-pass', PLAYERS, { dealerOpensAt100: false })
  state.dealerIndex = 2
  let next: GameState = startGame(state)

  check('phase starts at bidding', next.phase === GamePhase.BIDDING, next.phase)
  check('bid starts at 0', next.bid === 0, String(next.bid))

  const first = next.players[next.currentPlayerIndex]
  next = passBid(next, first.id)
  check('after 1st pass still bidding', next.phase === GamePhase.BIDDING, next.phase)

  const second = next.players[next.currentPlayerIndex]
  next = passBid(next, second.id)

  const dealer = next.players[next.dealerIndex]
  check('after 2nd pass phase is talon_open', next.phase === GamePhase.TALON_OPEN, next.phase)
  check('forced bid is 100', next.bid === 100, String(next.bid))
  check('forced bidder is dealer', next.bidderId === dealer.id, String(next.bidderId))
  check(
    'current player is dealer',
    next.currentPlayerIndex === next.dealerIndex,
    `${next.currentPlayerIndex} vs ${next.dealerIndex}`
  )
  check(
    'dealer bid recorded',
    (next.bidActions || []).some((a) => a.playerId === dealer.id && a.amount === 100),
    JSON.stringify(next.bidActions)
  )
}

function testSimulationPointsLastTrick(): void {
  console.log('simulation: last trick counted after new deal')
  const first: Trick = { cards: [], winnerId: 'p0', points: 10 }
  const last: Trick = {
    cards: [],
    winnerId: 'p1',
    points: 15,
    marriageBonusOwnerId: 'p0',
    marriagePoints: 40,
  }
  const logs = [
    { action: 'FINISH_TRICK', data: { trick: last } },
    { action: 'DEAL' },
  ] as unknown as GameState['logs']

  check(
    'initial tricks plus last trick from logs',
    simulationPoints(Array(7).fill(first), logs, 'p0') === 110,
    String(simulationPoints(Array(7).fill(first), logs, 'p0'))
  )
  check(
    'last trick winner counted from logs',
    simulationPoints([], logs, 'p1') === 15,
    String(simulationPoints([], logs, 'p1'))
  )
}

function testBidSimulationAndDarkBid(): void {
  console.log('strategy: bid simulation RNG isolation and dark bid')
  const state = startGame(createGameState('smoke-bid', PLAYERS, {}))
  const originalRandom = Math.random
  let seed = 1
  const rng = () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 2 ** 32
  let calls = 0
  try {
    Math.random = () => {
      calls++
      return rng()
    }
    estimateBidMakeChance(
      state,
      state.players[0],
      100,
      (hand) => chooseDiscard(hand, null, 2),
      { samples: 24, policy: heuristicCard, rng }
    )
  } finally {
    Math.random = originalRandom
  }
  check('estimateBidMakeChance does not use global Math.random', calls === 0, String(calls))

  const dark = createGameState('smoke-dark', PLAYERS, {})
  dark.phase = GamePhase.BIDDING
  dark.bid = 0
  dark.players[0].score = -200
  const strong: Card[] = [
    { suit: 'hearts', rank: 'A', value: 11 },
    { suit: 'diamonds', rank: 'A', value: 11 },
    { suit: 'clubs', rank: 'A', value: 11 },
    { suit: 'spades', rank: 'A', value: 11 },
    { suit: 'hearts', rank: '10', value: 10 },
    { suit: 'diamonds', rank: '10', value: 10 },
    { suit: 'clubs', rank: '10', value: 10 },
    { suit: 'spades', rank: '10', value: 10 },
  ]
  const weak: Card[] = [
    { suit: 'hearts', rank: '9', value: 0 },
    { suit: 'diamonds', rank: '9', value: 0 },
    { suit: 'clubs', rank: '9', value: 0 },
    { suit: 'spades', rank: 'J', value: 2 },
    { suit: 'hearts', rank: 'J', value: 2 },
    { suit: 'diamonds', rank: 'J', value: 2 },
    { suit: 'clubs', rank: 'Q', value: 3 },
  ]
  dark.players[0].hand = strong
  check('dark bid 100 with a strong hand', chooseBid(dark, dark.players[0]) === 100, String(chooseBid(dark, dark.players[0])))
  dark.players[0].hand = weak
  check('pass with a weak hand at score <= -120', chooseBid(dark, dark.players[0]) === null, String(chooseBid(dark, dark.players[0])))
}

function testRedealNotificationData(): void {
  console.log('redeal logs: requester, reason and cards for notifications')

  // Пересдача по требованию из-за пустого прикупа.
  const base = createGameState('smoke-redeal-talon', PLAYERS, {
    dealerOpensAt100: true,
    redealTalonUnder5: true,
  })
  base.dealerIndex = 0
  let state: GameState = startGame(base)
  while (state.phase === GamePhase.BIDDING) {
    state = passBid(state, state.players[state.currentPlayerIndex].id)
  }
  check('talon_open reached', state.phase === GamePhase.TALON_OPEN, state.phase)
  const bidderId = state.bidderId
  check('bidder exists', !!bidderId, String(bidderId))
  state = takeTalon(state, bidderId as string)
  const talonSnapshot = [...(state.talonCards || [])]
  check(
    'talon cards kept after taking',
    talonSnapshot.length === 3,
    String(talonSnapshot.length)
  )
  state = { ...state, talonPoints: 3 }
  state = requestTalonRedeal(state, bidderId as string)
  const talonLog = state.logs.find((entry) => entry.action === 'REDEAL_TALON')
  const talonData = talonLog?.data as any
  check('REDEAL_TALON logged', !!talonLog)
  check(
    'REDEAL_TALON has requester and is manual',
    talonData?.requesterId === bidderId && talonData?.automatic === false,
    JSON.stringify(talonData)
  )
  check(
    'REDEAL_TALON carries talon cards',
    talonData?.cardsKind === 'talon' &&
      JSON.stringify(talonData?.cards) === JSON.stringify(talonSnapshot),
    JSON.stringify(talonData)
  )
  check(
    'talonCards cleared for the new deal',
    state.talonCards === undefined,
    JSON.stringify(state.talonCards)
  )

  // Автоматическая пересдача: ищем любую раздачу с пересдачей.
  let autoLog: GameState['logs'][number] | undefined
  for (let i = 0; i < 120 && !autoLog; i++) {
    const game = startGame(
      createGameState(`smoke-redeal-auto-${i}`, PLAYERS, { dealerOpensAt100: true })
    )
    autoLog = game.logs.find((entry) => entry.action === 'AUTOMATIC_REDEAL')
  }
  const autoData = autoLog?.data as any
  check('AUTOMATIC_REDEAL logged', !!autoLog)
  check(
    'AUTOMATIC_REDEAL has reason, requester and hand cards',
    autoData?.automatic === true &&
      typeof autoData?.reason === 'string' &&
      typeof autoData?.requesterId === 'string' &&
      autoData?.cardsKind === 'hand' &&
      Array.isArray(autoData?.cards) &&
      autoData.cards.length === 7,
    JSON.stringify(autoData)
  )
}

function main(): void {
  try {
    testDeal()
    testAllPassForcesDealer()
    testSimulationPointsLastTrick()
    testBidSimulationAndDarkBid()
    testRedealNotificationData()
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
