/**
 * Смоук-тест движка без ботов и без браузера.
 * Запуск: npx tsx scripts/engine-smoke.ts
 */
import {
  createGameState,
  startGame,
  passBid,
} from '../src/engine/game-engine'
import { GamePhase } from '../src/engine/types'
import type { GameState } from '../src/engine/types'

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

function main(): void {
  try {
    testDeal()
    testAllPassForcesDealer()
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
