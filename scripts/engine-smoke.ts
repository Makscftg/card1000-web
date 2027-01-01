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
  declareFinalBid,
  declareMarriage,
  canDeclareMarriageInTrick,
  playCard,
  scoreRound,
  writeOff,
} from '../src/engine/game-engine'
import { GamePhase } from '../src/engine/types'
import type { Card, GameState, PlayerState, Trick } from '../src/engine/types'
import { sampleHands, simulationPoints } from '../src/engine/simulation'
import { estimateBidMakeChance } from '../src/engine/bid-simulation'
import {
  chooseBid,
  chooseCard,
  chooseDiscard,
  chooseFinalBid,
  chooseMarriage,
  chooseWriteOff,
  heuristicCard,
  marriagePointsOf,
  setBidMargin,
  setBidOptions,
} from '../src/engine/strategy'
import { runBotTurn } from '../src/local/botTurn'
import { buildGameNotice } from '../src/local/redealNotifications'
import { normalizeRules } from '../src/types/gameRules'
import { getLatestTrick } from '../src/local/lastTrick'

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

function testSampleHandsKnownInfo(): void {
  console.log('simulation: known discards and voids from current round')
  const suits: Card['suit'][] = ['hearts', 'diamonds', 'clubs', 'spades']
  const ranks: Array<[Card['rank'], number]> = [
    ['9', 0], ['J', 2], ['Q', 3], ['K', 4], ['10', 10], ['A', 11],
  ]
  const deck: Card[] = suits.flatMap((suit) =>
    ranks.map(([rank, value]) => ({ suit, rank, value }))
  )
  const card = (suit: Card['suit'], rank: Card['rank']): Card => ({
    suit, rank, value: ranks.find(([r]) => r === rank)?.[1] ?? 0,
  })
  const key = (c: Card): string => `${c.rank}${c.suit}`
  const makeRng = (start: number) => {
    let seed = start >>> 0
    return () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 2 ** 32
  }

  // Сброс заказчика: одна карта ещё в руке соперника, вторая уже сыграна.
  const giveKept = card('hearts', 'A')
  const givePlayed = card('clubs', '10')
  const played: Card[] = [card('diamonds', '9'), card('diamonds', 'J'), givePlayed]
  const playedKeys = new Set(played.map(key))
  const rest = deck.filter((c) => !playedKeys.has(key(c)) && key(c) !== key(giveKept))
  const giveState = createGameState('smoke-known-give', PLAYERS, {})
  giveState.phase = GamePhase.TRICK_PLAYING
  giveState.trumpSuit = 'spades'
  giveState.bidderId = 'p0'
  giveState.bid = 100
  giveState.currentPlayerIndex = 0
  giveState.players[0].hand = rest.slice(0, 7)
  giveState.players[1].hand = [giveKept, ...rest.slice(7, 13)]
  giveState.players[2].hand = rest.slice(13, 20)
  giveState.tricks = [{
    cards: [
      { card: played[0], playerId: 'p0' },
      { card: played[1], playerId: 'p1' },
      { card: givePlayed, playerId: 'p2' },
    ],
    winnerId: 'p0',
    points: 0,
  }]
  giveState.logs = [
    { timestamp: 0, action: 'DEAL_CARDS', data: {}, description: '' },
    {
      timestamp: 0,
      playerId: 'p0',
      action: 'GIVE_CARDS',
      data: { cards: [giveKept, givePlayed], targetPlayerIds: ['p1', 'p2'] },
      description: '',
    },
  ]
  const giveSamples = sampleHands(giveState, 'p0', 8, makeRng(12345))
  check(
    'sampleHands places known given card at its target',
    giveSamples.every((s) => s.p1.some((c) => key(c) === key(giveKept))),
    giveSamples.map((s) => s.p1.map(key).join(',')).join(' | ')
  )
  check(
    'sampleHands does not move known given card to another opponent',
    giveSamples.every((s) => !s.p2.some((c) => key(c) === key(giveKept)))
  )
  check(
    'sampleHands ignores an already played given card',
    giveSamples.every(
      (s) => ![...s.p1, ...s.p2].some((c) => key(c) === key(givePlayed))
    )
  )
  check(
    'sampleHands keeps opponent hand sizes with known cards',
    giveSamples.every((s) => s.p1.length === 7 && s.p2.length === 7),
    giveSamples.map((s) => `${s.p1.length}/${s.p2.length}`).join(',')
  )
  check(
    'sampleHands has no duplicates or viewer overlaps with known cards',
    giveSamples.every((s) => {
      const viewerKeys = new Set(giveState.players[0].hand.map(key))
      const all = [...s.p1, ...s.p2]
      if (all.some((c) => viewerKeys.has(key(c)))) return false
      return new Set(all.map(key)).size === all.length
    })
  )
  check(
    'sampleHands respects void shown in a completed trick',
    giveSamples.every((s) => !s.p2.some((c) => c.suit === 'diamonds')),
    giveSamples.map((s) => s.p2.map(key).join(',')).join(' | ')
  )

  // Закрытый снос: наблюдатель-не заказчик не должен знать, кому ушла карта.
  const hiddenDiscardSamples = sampleHands(giveState, 'p2', 40, makeRng(54321))
  const keptInP1 = hiddenDiscardSamples.filter((s) =>
    s.p1.some((c) => key(c) === key(giveKept))
  ).length
  check(
    'non-bidder does not know hidden discard recipients',
    keptInP1 > 0 && keptInP1 < hiddenDiscardSamples.length,
    `keptInP1=${keptInP1}/${hiddenDiscardSamples.length}`
  )

  // Показанный всем прикуп: карты прикупа не могут обе оказаться у
  // одного соперника-не заказчика (снос — не больше одной карты ему).
  const talonState = createGameState('smoke-public-talon', PLAYERS, {
    showTalonToAll: true,
  })
  talonState.phase = GamePhase.TRICK_PLAYING
  talonState.bidderId = 'p1'
  talonState.bid = 100
  talonState.currentPlayerIndex = 0
  const talonCards = [deck[0], deck[1], deck[2]]
  talonState.talonCards = talonCards
  talonState.players[0].hand = deck.slice(3, 11)
  talonState.players[1].hand = [...talonCards, ...deck.slice(11, 16)]
  talonState.players[2].hand = deck.slice(16, 24)
  const talonSamples = sampleHands(talonState, 'p0', 40, makeRng(777))
  const talonKeys = new Set(talonCards.map(key))
  check(
    'visible talon cards are not over-assigned to another opponent',
    talonSamples.every(
      (s) => s.p2.filter((c) => talonKeys.has(key(c))).length <= 1
    ),
    talonSamples
      .map((s) => s.p2.filter((c) => talonKeys.has(key(c))).length)
      .join(',')
  )
  check(
    'sampleHands keeps sizes with visible talon',
    talonSamples.every((s) => s.p1.length === 8 && s.p2.length === 8)
  )

  // Пустота из завершённой взятки: p1 не пошёл в черви.
  const voidPlayed: Card[] = [card('hearts', '9'), card('clubs', '9'), card('hearts', 'K')]
  const voidPlayedKeys = new Set(voidPlayed.map(key))
  const voidRest = deck.filter((c) => !voidPlayedKeys.has(key(c)))
  const voidState = createGameState('smoke-void', PLAYERS, {})
  voidState.phase = GamePhase.TRICK_PLAYING
  voidState.trumpSuit = 'spades'
  voidState.bidderId = 'p0'
  voidState.bid = 100
  voidState.currentPlayerIndex = 0
  voidState.players[0].hand = [
    card('hearts', 'J'), card('hearts', 'Q'), ...voidRest.filter((c) => c.suit !== 'hearts').slice(0, 5),
  ]
  const voidRestForOpponents = voidRest.filter(
    (c) => !voidState.players[0].hand.some((h) => key(h) === key(c))
  )
  voidState.players[1].hand = voidRestForOpponents.slice(0, 7)
  voidState.players[2].hand = voidRestForOpponents.slice(7, 14)
  voidState.tricks = [{
    cards: [
      { card: voidPlayed[0], playerId: 'p0' },
      { card: voidPlayed[1], playerId: 'p1' },
      { card: voidPlayed[2], playerId: 'p2' },
    ],
    winnerId: 'p2',
    points: 0,
  }]
  const voidSamples = sampleHands(voidState, 'p0', 8, makeRng(99))
  check(
    'sampleHands respects void from completed trick',
    voidSamples.every((s) => !s.p1.some((c) => c.suit === 'hearts')),
    voidSamples.map((s) => s.p1.map(key).join(',')).join(' | ')
  )
  check(
    'sampleHands still fills exact hand sizes with void',
    voidSamples.every((s) => s.p1.length === 7 && s.p2.length === 7)
  )

  // Невыполнимые пустоты (все масти) не должны ломать сэмплирование.
  const trickCards: Array<[Card, Card, Card]> = [
    [card('hearts', '9'), card('spades', 'J'), card('hearts', 'Q')],
    [card('diamonds', '9'), card('hearts', 'J'), card('diamonds', 'Q')],
    [card('clubs', '9'), card('hearts', '10'), card('clubs', 'K')],
    [card('spades', '9'), card('hearts', 'A'), card('spades', 'K')],
  ]
  const impossibleTricks = trickCards.map(([lead, p1Card, p2Card]) => ({
    cards: [
      { card: lead, playerId: 'p0' },
      { card: p1Card, playerId: 'p1' },
      { card: p2Card, playerId: 'p2' },
    ],
    winnerId: 'p0',
    points: 0,
  }))
  const impossiblePlayed = new Set(
    trickCards.flat().map(key)
  )
  const impossibleRest = deck.filter((c) => !impossiblePlayed.has(key(c)))
  const impossibleState = createGameState('smoke-void-impossible', PLAYERS, {})
  impossibleState.phase = GamePhase.TRICK_PLAYING
  impossibleState.trumpSuit = 'spades'
  impossibleState.bidderId = 'p0'
  impossibleState.bid = 100
  impossibleState.currentPlayerIndex = 0
  impossibleState.players[0].hand = impossibleRest.slice(0, 4)
  impossibleState.players[1].hand = impossibleRest.slice(4, 8)
  impossibleState.players[2].hand = impossibleRest.slice(8, 12)
  impossibleState.tricks = impossibleTricks
  let impossibleSamples: Array<Record<string, Card[]>> = []
  let impossibleError = ''
  try {
    impossibleSamples = sampleHands(impossibleState, 'p0', 4, makeRng(7))
  } catch (error) {
    impossibleError = error instanceof Error ? error.message : String(error)
  }
  check('sampleHands falls back on impossible voids without throwing', !impossibleError, impossibleError)
  check(
    'sampleHands fallback keeps sizes and has no duplicates',
    impossibleSamples.length === 4 && impossibleSamples.every((s) => {
      const all = [...s.p1, ...s.p2]
      return s.p1.length === 4 && s.p2.length === 4 &&
        new Set(all.map(key)).size === all.length
    })
  )
}

function testSampleHandsBiddingInference(): void {
  console.log('simulation: bidding hints in sampleHands')
  const suits: Card['suit'][] = ['hearts', 'diamonds', 'clubs', 'spades']
  const ranks: Array<[Card['rank'], number]> = [
    ['9', 0], ['J', 2], ['Q', 3], ['K', 4], ['10', 10], ['A', 11],
  ]
  const deck: Card[] = suits.flatMap((suit) =>
    ranks.map(([rank, value]) => ({ suit, rank, value }))
  )
  const makeRng = (start: number) => {
    let seed = start >>> 0
    return () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 2 ** 32
  }
  const makeState = (id: string, withLogs: boolean): GameState => {
    const state = createGameState(id, PLAYERS, {})
    state.phase = GamePhase.TRICK_PLAYING
    state.trumpSuit = 'spades'
    state.bidderId = 'p1'
    state.bid = 120
    state.currentPlayerIndex = 0
    state.players[0].hand = deck.slice(0, 8)
    state.players[1].hand = deck.slice(8, 16)
    state.players[2].hand = deck.slice(16, 24)
    if (withLogs) {
      state.logs = [
        { timestamp: 0, action: 'DEAL_CARDS', data: {}, description: '' },
        { timestamp: 1, playerId: 'p1', action: 'BID', data: { amount: 120 }, description: '' },
        { timestamp: 2, playerId: 'p2', action: 'PASS', data: {}, description: '' },
      ]
    }
    return state
  }
  const power = (cards: Card[]) =>
    cards.reduce((sum, c) => sum + c.value, 0)
  const average = (list: Card[][]) =>
    list.reduce((sum, hand) => sum + power(hand), 0) / Math.max(1, list.length)

  const hinted = sampleHands(makeState('smoke-bid-hint', true), 'p0', 80, makeRng(777))
  const baseline = sampleHands(makeState('smoke-bid-none', false), 'p0', 80, makeRng(777))
  const hintedActive = average(hinted.map((s) => s.p1))
  const hintedPassive = average(hinted.map((s) => s.p2))
  const baselineActive = average(baseline.map((s) => s.p1))

  check(
    'sampleHands with bid logs keeps correct hand sizes',
    hinted.every((s) => s.p1.length === 8 && s.p2.length === 8)
  )
  check(
    'sampleHands with bid logs has no duplicate cards',
    hinted.every((s) => {
      const all = [...s.p1, ...s.p2]
      return new Set(all.map((c) => `${c.rank}${c.suit}`)).size === all.length
    })
  )
  check(
    'bidding hint makes active bidder hand stronger than passer',
    hintedActive > hintedPassive,
    `active=${hintedActive.toFixed(1)}, passive=${hintedPassive.toFixed(1)}`
  )
  check(
    'bidding hint shifts active bidder hand above baseline',
    hintedActive > baselineActive,
    `hinted=${hintedActive.toFixed(1)}, baseline=${baselineActive.toFixed(1)}`
  )
}

function testDominatedWinnerPruning(): void {
  console.log('strategy: dominated winning card pruning')
  const suits: Card['suit'][] = ['hearts', 'diamonds', 'clubs', 'spades']
  const ranks: Array<[Card['rank'], number]> = [
    ['9', 0], ['J', 2], ['Q', 3], ['K', 4], ['10', 10], ['A', 11],
  ]
  const deck: Card[] = suits.flatMap((suit) =>
    ranks.map(([rank, value]) => ({ suit, rank, value }))
  )
  const card = (suit: Card['suit'], rank: Card['rank']): Card => ({
    suit, rank, value: ranks.find(([r]) => r === rank)?.[1] ?? 0,
  })
  const makeState = (
    id: string,
    hand: Card[],
    currentTrick: GameState['currentTrick'],
    bidderId = 'p1',
    bid = 100
  ): GameState => {
    const state = createGameState(id, PLAYERS, {})
    state.phase = GamePhase.TRICK_PLAYING
    state.trumpSuit = 'spades'
    state.bidderId = bidderId
    state.bid = bid
    state.currentPlayerIndex = 0
    state.currentTrick = currentTrick
    state.players[0].hand = hand
    const known = new Set(
      [...hand, ...currentTrick.map((t) => t.card)].map((c) => `${c.rank}${c.suit}`)
    )
    const rest = deck.filter((c) => !known.has(`${c.rank}${c.suit}`))
    const playedBy = (id: string) => currentTrick.filter((t) => t.playerId === id).length
    state.players[1].hand = rest.slice(0, 8 - playedBy('p1'))
    state.players[2].hand = rest.slice(8 - playedBy('p1'), 16 - playedBy('p1') - playedBy('p2'))
    return state
  }

  // Текущая лучшая — 9♥: A♥, 10♥ и K♥ бьют, выбрать нужно K♥ (слабейшую).
  const lowHeartTrick: GameState['currentTrick'] = [{ card: card('hearts', '9'), playerId: 'p1' }]
  const threeWinners = [
    card('hearts', 'A'), card('hearts', 'K'), card('hearts', '10'),
    card('clubs', '9'), card('clubs', 'J'), card('diamonds', '9'),
    card('diamonds', 'J'), card('diamonds', 'Q'),
  ]
  const pruneState = makeState('smoke-prune-winners', threeWinners, lowHeartTrick)
  const prunePick = chooseCard(pruneState, pruneState.players[0], 16)
  check(
    'chooseCard plays weaker winning card instead of A♥',
    prunePick?.rank === 'K' && prunePick?.suit === 'hearts',
    `${prunePick?.rank}${prunePick?.suit}`
  )
  check(
    'heuristic also keeps the weakest winning card',
    heuristicCard(pruneState, pruneState.players[0])?.rank === 'K',
    String(heuristicCard(pruneState, pruneState.players[0])?.rank)
  )

  // Когда бьёт только A♥ — доминантного отсечения нет, играем A♥.
  const tenHeartTrick: GameState['currentTrick'] = [
    { card: card('hearts', '10'), playerId: 'p1' },
    { card: card('hearts', '9'), playerId: 'p2' },
  ]
  const onlyAceHand = [
    card('hearts', 'A'), card('hearts', 'K'), card('clubs', '9'),
    card('clubs', 'J'), card('diamonds', '9'), card('diamonds', 'J'),
    card('diamonds', 'Q'), card('clubs', 'Q'),
  ]
  const onlyAceState = makeState('smoke-prune-only-ace', onlyAceHand, tenHeartTrick)
  const onlyAcePick = chooseCard(onlyAceState, onlyAceState.players[0], 16)
  check(
    'chooseCard still plays A♥ when it is the only winner',
    onlyAcePick?.rank === 'A' && onlyAcePick?.suit === 'hearts',
    `${onlyAcePick?.rank}${onlyAcePick?.suit}`
  )

  // Заход с пустого стола не подчиняется правилу доминанты.
  const leadState = makeState('smoke-prune-lead', threeWinners, [])
  const leadPick = chooseCard(leadState, leadState.players[0], 8)
  check(
    'dominance pruning is not applied to leading an empty trick',
    leadPick?.rank === 'A' && leadPick?.suit === 'hearts',
    `${leadPick?.rank}${leadPick?.suit}`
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

function testFirstTrickAceLeads(): void {
  console.log('strategy: first-trick ace leads')
  const suits: Card['suit'][] = ['hearts', 'diamonds', 'clubs', 'spades']
  const ranks: Array<[Card['rank'], number]> = [
    ['9', 0], ['J', 2], ['Q', 3], ['K', 4], ['10', 10], ['A', 11],
  ]
  const deck: Card[] = suits.flatMap((suit) => ranks.map(([rank, value]) => ({ suit, rank, value })))
  const card = (suit: Card['suit'], rank: Card['rank']): Card => {
    const value = ranks.find(([r]) => r === rank)?.[1] ?? 0
    return { suit, rank, value }
  }

  const makeState = (
    id: string,
    hand: Card[],
    rules: Partial<GameState['rules']>,
    currentTrick: GameState['currentTrick'] = []
  ): GameState => {
    const state = createGameState(id, PLAYERS, rules)
    state.phase = GamePhase.TRICK_PLAYING
    state.trumpSuit = 'spades'
    state.bidderId = 'p0'
    state.bid = 100
    state.currentPlayerIndex = 0
    state.currentTrick = currentTrick
    state.players[0].hand = hand
    const known = new Set([...hand, ...currentTrick.map((t) => t.card)].map((c) => `${c.rank}${c.suit}`))
    const rest = deck.filter((c) => !known.has(`${c.rank}${c.suit}`))
    state.players[1].hand = rest.slice(0, 7)
    state.players[2].hand = rest.slice(7, 14)
    return state
  }

  // Нет тузового марьяжа (1 туз): на первой взятке ведём туза.
  const oneAce = makeState(
    'smoke-first-ace',
    [
      card('hearts', 'A'), card('hearts', '9'), card('diamonds', 'J'),
      card('diamonds', 'Q'), card('clubs', 'K'), card('clubs', '9'),
      card('spades', '10'),
    ],
    { aceMarriage: 'firstAce200' }
  )
  check(
    'first trick with one ace: heuristic leads ace',
    heuristicCard(oneAce, oneAce.players[0])?.rank === 'A',
    String(heuristicCard(oneAce, oneAce.players[0])?.rank)
  )
  check(
    'first trick with one ace: chooseCard rollouts=0 leads ace',
    chooseCard(oneAce, oneAce.players[0], 0)?.rank === 'A',
    String(chooseCard(oneAce, oneAce.players[0], 0)?.rank)
  )
  check(
    'first trick with one ace: chooseCard rollouts>0 leads ace',
    chooseCard(oneAce, oneAce.players[0], 8)?.rank === 'A',
    String(chooseCard(oneAce, oneAce.players[0], 8)?.rank)
  )

  // 4 туза (тузовый марьяж firstAce200): сначала ведём 10, не туза.
  const fourAcesHand = [
    card('hearts', 'A'), card('diamonds', 'A'), card('clubs', 'A'),
    card('spades', 'A'), card('hearts', '10'), card('hearts', '9'),
    card('diamonds', 'J'),
  ]
  const fourAces = makeState('smoke-first-four-aces', fourAcesHand, { aceMarriage: 'firstAce200' })
  check(
    'first trick with 4 aces: heuristic leads 10',
    heuristicCard(fourAces, fourAces.players[0])?.rank === '10',
    String(heuristicCard(fourAces, fourAces.players[0])?.rank)
  )
  check(
    'first trick with 4 aces: chooseCard rollouts=0 leads 10',
    chooseCard(fourAces, fourAces.players[0], 0)?.rank === '10',
    String(chooseCard(fourAces, fourAces.players[0], 0)?.rank)
  )
  check(
    'first trick with 4 aces: chooseCard rollouts>0 leads 10',
    chooseCard(fourAces, fourAces.players[0], 8)?.rank === '10',
    String(chooseCard(fourAces, fourAces.players[0], 8)?.rank)
  )

  // 4 туза без 10: ведём некозырную не-туза карту, туза оставляем.
  const fourAcesNoTen = makeState(
    'smoke-first-four-aces-no-ten',
    [
      card('hearts', 'A'), card('diamonds', 'A'), card('clubs', 'A'),
      card('spades', 'A'), card('hearts', 'K'), card('hearts', '9'),
      card('diamonds', 'J'),
    ],
    { aceMarriage: 'firstAce200' }
  )
  const noTenLead = chooseCard(fourAcesNoTen, fourAcesNoTen.players[0], 8)
  check(
    'first trick with 4 aces and no 10: leads non-trump non-ace',
    !!noTenLead && noTenLead.rank !== 'A' && noTenLead.suit !== 'spades',
    `${noTenLead?.rank}${noTenLead?.suit}`
  )

  // Правило выключено: 4 туза не мешают вести туза.
  const ruleOff = makeState(
    'smoke-first-four-aces-off',
    fourAcesHand,
    { aceMarriage: 'off' }
  )
  check(
    'first trick with 4 aces and aceMarriage off: chooseCard leads ace',
    chooseCard(ruleOff, ruleOff.players[0], 8)?.rank === 'A',
    String(chooseCard(ruleOff, ruleOff.players[0], 8)?.rank)
  )

  // Середина взятки: обязательство следовать масти не сломано.
  const followSuit = makeState(
    'smoke-mid-trick-follow',
    [
      card('hearts', '9'), card('spades', 'A'), card('diamonds', '10'),
      card('diamonds', '9'), card('clubs', 'J'), card('clubs', '9'),
      card('spades', '9'),
    ],
    { aceMarriage: 'firstAce200' },
    [{ card: card('hearts', 'K'), playerId: 'p1' }]
  )
  const followHeuristic = heuristicCard(followSuit, followSuit.players[0])
  const followMc = chooseCard(followSuit, followSuit.players[0], 8)
  check(
    'mid-trick: heuristic follows suit',
    followHeuristic?.suit === 'hearts' && followHeuristic?.rank === '9',
    `${followHeuristic?.rank}${followHeuristic?.suit}`
  )
  check(
    'mid-trick: chooseCard follows suit',
    followMc?.suit === 'hearts' && followMc?.rank === '9',
    `${followMc?.rank}${followMc?.suit}`
  )
}

function testTrickSafetyRules(): void {
  console.log('strategy: trick safety (no 10/A dump, bidder takes points)')
  const suits: Card['suit'][] = ['hearts', 'diamonds', 'clubs', 'spades']
  const ranks: Array<[Card['rank'], number]> = [
    ['9', 0], ['J', 2], ['Q', 3], ['K', 4], ['10', 10], ['A', 11],
  ]
  const deck: Card[] = suits.flatMap((suit) => ranks.map(([rank, value]) => ({ suit, rank, value })))
  const card = (suit: Card['suit'], rank: Card['rank']): Card => {
    const value = ranks.find(([r]) => r === rank)?.[1] ?? 0
    return { suit, rank, value }
  }
  const makeState = (
    id: string,
    hand: Card[],
    currentTrick: GameState['currentTrick'],
    bidderId = 'p1',
    bid = 100
  ): GameState => {
    const state = createGameState(id, PLAYERS, {})
    state.phase = GamePhase.TRICK_PLAYING
    state.trumpSuit = 'spades'
    state.bidderId = bidderId
    state.bid = bid
    state.currentPlayerIndex = 0
    state.currentTrick = currentTrick
    state.players[0].hand = hand
    const known = new Set([...hand, ...currentTrick.map((t) => t.card)].map((c) => `${c.rank}${c.suit}`))
    const rest = deck.filter((c) => !known.has(`${c.rank}${c.suit}`))
    // В розыгрыше у каждого по 8 карт (с учётом уже сыгранных в текущей взятке).
    const playedBy = (id: string) =>
      currentTrick.filter((t) => t.playerId === id).length
    const p1Count = 8 - playedBy('p1')
    const p2Count = 8 - playedBy('p2')
    state.players[1].hand = rest.slice(0, p1Count)
    state.players[2].hand = rest.slice(p1Count, p1Count + p2Count)
    return state
  }

  // Защитник не сбрасывает 10♦/A♦ в проигранную взятку K♥, если есть младшие.
  const dumpHand = [
    card('diamonds', '10'), card('diamonds', 'A'), card('clubs', '9'),
    card('clubs', 'J'), card('clubs', 'Q'), card('diamonds', 'K'),
    card('diamonds', '9'), card('diamonds', 'J'),
  ]
  const defenderState = makeState(
    'smoke-no-dump-defender',
    dumpHand,
    [{ card: card('hearts', 'K'), playerId: 'p1' }]
  )
  const defenderPick = chooseCard(defenderState, defenderState.players[0], 16)
  check(
    'defender does not dump 10/A into lost trick',
    !!defenderPick && defenderPick.rank !== '10' && defenderPick.rank !== 'A',
    `${defenderPick?.rank}${defenderPick?.suit}`
  )

  // Заказчик (не последний) тоже не сбрасывает 10/A в проигранную взятку.
  const bidderDumpState = makeState(
    'smoke-no-dump-bidder',
    dumpHand,
    [{ card: card('hearts', 'K'), playerId: 'p1' }],
    'p0'
  )
  const bidderDumpPick = chooseCard(bidderDumpState, bidderDumpState.players[0], 16)
  check(
    'bidder does not dump 10/A into lost trick',
    !!bidderDumpPick && bidderDumpPick.rank !== '10' && bidderDumpPick.rank !== 'A',
    `${bidderDumpPick?.rank}${bidderDumpPick?.suit}`
  )

  // Обязанность следовать масти: есть 9♥ и 10♥ — выбираем 9♥, не 10♥.
  const followChoiceState = makeState(
    'smoke-follow-9-over-10',
    [
      card('hearts', '9'), card('hearts', '10'), card('clubs', '9'),
      card('clubs', 'J'), card('clubs', 'Q'), card('diamonds', 'K'),
      card('diamonds', '9'), card('diamonds', 'J'),
    ],
    [{ card: card('hearts', 'A'), playerId: 'p1' }]
  )
  const followChoicePick = chooseCard(followChoiceState, followChoiceState.players[0], 16)
  check(
    'follow suit: prefers 9♥ over losing 10♥',
    followChoicePick?.rank === '9' && followChoicePick?.suit === 'hearts',
    `${followChoicePick?.rank}${followChoicePick?.suit}`
  )

  // Обязанность следовать масти: в масти только 10♥ — вынужденно играем её.
  const forcedTenState = makeState(
    'smoke-follow-forced-10',
    [
      card('hearts', '10'), card('clubs', '9'), card('clubs', 'J'),
      card('clubs', 'Q'), card('diamonds', 'K'), card('diamonds', '9'),
      card('diamonds', 'J'), card('diamonds', 'Q'),
    ],
    [{ card: card('hearts', 'A'), playerId: 'p1' }]
  )
  const forcedTenPick = chooseCard(forcedTenState, forcedTenState.players[0], 16)
  check(
    'follow suit: forced to play only 10♥',
    forcedTenPick?.rank === '10' && forcedTenPick?.suit === 'hearts',
    `${forcedTenPick?.rank}${forcedTenPick?.suit}`
  )

  const heartTenTrick: GameState['currentTrick'] = [
    { card: card('hearts', '10'), playerId: 'p1' },
    { card: card('hearts', '9'), playerId: 'p2' },
  ]
  const aceTenHand = [
    card('hearts', 'A'), card('hearts', 'K'), card('clubs', '9'),
    card('clubs', 'J'), card('clubs', 'Q'), card('diamonds', '9'),
    card('diamonds', 'J'), card('diamonds', 'K'),
  ]

  // Выигрыш тузом разрешён (не-заказчик последним, на столе 10 очков).
  const winAceState = makeState('smoke-win-ace-allowed', aceTenHand, heartTenTrick, 'p1')
  const winAcePick = chooseCard(winAceState, winAceState.players[0], 16)
  check(
    'last player can win trick with A♥',
    winAcePick?.rank === 'A' && winAcePick?.suit === 'hearts',
    `${winAcePick?.rank}${winAcePick?.suit}`
  )

  // Заказчик последним, bid 100, взято 0, на столе 10 очков: обязан взять A♥.
  const bidderLastState = makeState('smoke-bidder-last-take', aceTenHand, heartTenTrick, 'p0', 100)
  const bidderLastPick = chooseCard(bidderLastState, bidderLastState.players[0], 16)
  check(
    'bidder last with points needed takes trick with A♥',
    bidderLastPick?.rank === 'A' && bidderLastPick?.suit === 'hearts',
    `${bidderLastPick?.rank}${bidderLastPick?.suit}`
  )

  // Заказчик последним, но очков уже достаточно: жёсткое правило не срабатывает.
  const bidderEnoughState = makeState('smoke-bidder-last-enough', aceTenHand, heartTenTrick, 'p0', 100)
  bidderEnoughState.tricks = [{ cards: [], winnerId: 'p0', points: 95 }]
  const bidderEnoughPick = chooseCard(bidderEnoughState, bidderEnoughState.players[0], 16)
  check(
    'bidder last with enough points returns legal card',
    !!bidderEnoughPick && bidderEnoughPick.suit === 'hearts',
    `${bidderEnoughPick?.rank}${bidderEnoughPick?.suit}`
  )

  // Не-заказчик последним: выбор остаётся легальным.
  const nonBidderLastState = makeState('smoke-non-bidder-last', aceTenHand, heartTenTrick, 'p1', 100)
  const nonBidderLastPick = chooseCard(nonBidderLastState, nonBidderLastState.players[0], 16)
  check(
    'non-bidder last returns legal card',
    !!nonBidderLastPick && nonBidderLastPick.suit === 'hearts',
    `${nonBidderLastPick?.rank}${nonBidderLastPick?.suit}`
  )
}

function testFinalBidRaise(): void {
  console.log('strategy: final bid after talon and discard')
  const card = (suit: Card['suit'], rank: Card['rank'], value: number): Card =>
    ({ suit, rank, value })

  const makeState = (
    id: string,
    hand: Card[],
    rules: Partial<GameState['rules']>,
    bid = 100
  ): GameState => {
    const state = createGameState(id, PLAYERS, rules)
    state.phase = GamePhase.DECLARE_FINAL_BID
    state.trumpSuit = 'spades'
    state.bidderId = 'p0'
    state.bid = bid
    state.currentPlayerIndex = 0
    state.players[0].hand = hand
    return state
  }

  const fourAcesStrong: Card[] = [
    card('hearts', 'A', 11),
    card('diamonds', 'A', 11),
    card('clubs', 'A', 11),
    card('spades', 'A', 11),
    card('hearts', 'K', 4),
    card('hearts', 'Q', 3),
    card('diamonds', '10', 10),
    card('spades', '10', 10),
  ]
  const strongState = makeState(
    'smoke-final-strong',
    fourAcesStrong,
    { aceMarriage: 'firstAce200', limitBidToMarriages: true },
    100
  )
  const strongBid = chooseFinalBid(strongState, strongState.players[0])
  const strongLimit = 120 + marriagePointsOf(fourAcesStrong) + 200
  check('strong hand raises final bid', strongBid > strongState.bid, String(strongBid))
  check('strong final bid is at least 100', strongBid >= 100, String(strongBid))
  check('strong final bid is a multiple of step', strongBid % 5 === 0, String(strongBid))
  check(
    'strong final bid respects limit',
    strongBid <= strongLimit && strongBid <= 620,
    `${strongBid} > ${strongLimit}`
  )

  const weak: Card[] = [
    card('hearts', '9', 0),
    card('diamonds', '9', 0),
    card('clubs', '9', 0),
    card('spades', '9', 0),
    card('hearts', 'J', 2),
    card('diamonds', 'J', 2),
    card('clubs', 'J', 2),
    card('spades', 'J', 2),
  ]
  const weakState = makeState('smoke-final-weak', weak, {}, 100)
  const weakBid = chooseFinalBid(weakState, weakState.players[0])
  check('weak hand keeps current bid', weakBid === 100, String(weakBid))
  const weakZeroState = makeState('smoke-final-weak-zero', weak, {}, 0)
  const weakZeroBid = chooseFinalBid(weakZeroState, weakZeroState.players[0])
  check('weak hand with bid=0 returns 100', weakZeroBid === 100, String(weakZeroBid))

  // Один брак (бубны, 80) ограничивает заказ сверху: 120 + 80 = 200.
  const oneMarriage: Card[] = [
    card('diamonds', 'K', 4),
    card('diamonds', 'Q', 3),
    card('diamonds', 'A', 11),
    card('diamonds', '10', 10),
    card('spades', 'A', 11),
    card('spades', '10', 10),
    card('hearts', 'A', 11),
    card('hearts', '10', 10),
  ]
  const marriageState = makeState(
    'smoke-final-marriage',
    oneMarriage,
    { limitBidToMarriages: true },
    100
  )
  const marriageBid = chooseFinalBid(marriageState, marriageState.players[0])
  const marriageLimit = 120 + marriagePointsOf(oneMarriage)
  check('one-marriage strong hand raises final bid', marriageBid > 100, String(marriageBid))
  check(
    'one-marriage final bid respects marriage limit',
    marriageBid <= marriageLimit && marriageBid % 5 === 0,
    `${marriageBid} > ${marriageLimit}`
  )

  const noLowerState = makeState('smoke-final-no-lower', weak, {}, 130)
  const noLowerBid = chooseFinalBid(noLowerState, noLowerState.players[0])
  check('bid above limit is not lowered', noLowerBid === 130, String(noLowerBid))

  const finalState = declareFinalBid(strongState, 'p0', strongBid)
  check(
    'declareFinalBid moves to trick_playing',
    finalState.phase === GamePhase.TRICK_PLAYING,
    finalState.phase
  )
  check('declareFinalBid sets new bid', finalState.bid === strongBid, String(finalState.bid))
  const finalLog = finalState.logs.find((entry) => entry.action === 'DECLARE_FINAL_BID')
  const finalData = finalLog?.data as any
  check(
    'DECLARE_FINAL_BID logs raised amount',
    !!finalLog && finalData?.amount === strongBid,
    JSON.stringify(finalData)
  )
}

function testChooseWriteOff(): void {
  console.log('strategy: bot write-off decisions')
  const card = (suit: Card['suit'], rank: Card['rank']): Card => {
    const values: Record<string, number> = {
      '9': 0, 'J': 2, 'Q': 3, 'K': 4, '10': 10, 'A': 11,
    }
    return { suit, rank, value: values[rank] ?? 0 }
  }
  const weak8: Card[] = [
    card('hearts', '9'), card('diamonds', '9'),
    card('clubs', '9'), card('spades', '9'),
    card('hearts', 'J'), card('diamonds', 'J'),
    card('clubs', 'J'), card('spades', 'J'),
  ]
  const weak10: Card[] = [
    ...weak8,
    card('clubs', 'Q'), card('diamonds', 'K'),
  ]
  const strong8: Card[] = [
    card('hearts', 'A'), card('diamonds', 'A'),
    card('clubs', 'A'), card('spades', 'A'),
    card('hearts', 'K'), card('hearts', 'Q'),
    card('diamonds', '10'), card('spades', '10'),
  ]
  const strong10: Card[] = [
    ...strong8,
    card('hearts', '10'), card('clubs', '10'),
  ]

  const makeState = (
    id: string,
    hand: Card[],
    phase: GamePhase,
    rules: Partial<GameState['rules']> = {}
  ): GameState => {
    const state = createGameState(id, PLAYERS, {
      writeOffEnabled: true,
      writeOffLimit: 3,
      ...rules,
    })
    state.phase = phase
    state.trumpSuit = 'spades'
    state.bidderId = 'p0'
    state.bid = 100
    state.currentPlayerIndex = 0
    state.players[0].hand = hand
    return state
  }

  const weakFinal = makeState('smoke-wo-weak', weak8, GamePhase.DECLARE_FINAL_BID)
  check(
    'weak hand -> write off',
    chooseWriteOff(weakFinal, weakFinal.players[0]) === true
  )
  const weakGive = makeState('smoke-wo-weak-give', weak10, GamePhase.GIVE_CARDS)
  check(
    'weak 10-card hand (after discard) -> write off',
    chooseWriteOff(weakGive, weakGive.players[0]) === true
  )

  const strongFinal = makeState(
    'smoke-wo-strong',
    strong8,
    GamePhase.DECLARE_FINAL_BID,
    { aceMarriage: 'firstAce200' }
  )
  check(
    'strong hand -> no write off',
    chooseWriteOff(strongFinal, strongFinal.players[0]) === false
  )
  const strongGive = makeState(
    'smoke-wo-strong-give',
    strong10,
    GamePhase.GIVE_CARDS,
    { aceMarriage: 'firstAce200' }
  )
  check(
    'strong 10-card hand -> no write off',
    chooseWriteOff(strongGive, strongGive.players[0]) === false
  )

  const disabled = makeState('smoke-wo-disabled', weak8, GamePhase.DECLARE_FINAL_BID, {
    writeOffEnabled: false,
  })
  check(
    'writeOffEnabled=false -> no write off',
    chooseWriteOff(disabled, disabled.players[0]) === false
  )
  const notBidder = makeState('smoke-wo-not-bidder', weak8, GamePhase.DECLARE_FINAL_BID)
  notBidder.players[1].hand = weak8
  check(
    'non-bidder -> no write off',
    chooseWriteOff(notBidder, notBidder.players[1]) === false
  )

  const limitUsed = makeState('smoke-wo-limit-used', weak8, GamePhase.DECLARE_FINAL_BID)
  limitUsed.players[0].writeOffs = 3
  check(
    'write-off limit exhausted (3/3) -> false',
    chooseWriteOff(limitUsed, limitUsed.players[0]) === false
  )
  const goldenOver = makeState('smoke-wo-golden-over', weak8, GamePhase.DECLARE_FINAL_BID)
  goldenOver.goldenKon = true
  goldenOver.players[0].writeOffs = 2
  check(
    'golden kon increment 2 exceeds limit (2+2>3) -> false',
    chooseWriteOff(goldenOver, goldenOver.players[0]) === false
  )
  const goldenFit = makeState('smoke-wo-golden-fit', weak8, GamePhase.DECLARE_FINAL_BID)
  goldenFit.goldenKon = true
  goldenFit.players[0].writeOffs = 1
  check(
    'golden kon increment 2 fits limit (1+2<=3) -> true on weak hand',
    chooseWriteOff(goldenFit, goldenFit.players[0]) === true
  )

  const twoBolts = makeState('smoke-wo-bolts', weak8, GamePhase.DECLARE_FINAL_BID)
  twoBolts.players[0].bolts = 2
  check(
    'two bolts on weak hand -> write off',
    chooseWriteOff(twoBolts, twoBolts.players[0]) === true
  )

  const barrel = makeState('smoke-wo-barrel', weak8, GamePhase.DECLARE_FINAL_BID)
  barrel.rules.barrelEnabled = true
  barrel.players[0].isOnBarrel = true
  barrel.players[0].score = 880
  check(
    'on barrel with weak hand -> write off',
    chooseWriteOff(barrel, barrel.players[0]) === true
  )

  // Через runBotTurn: слабая рука — роспись, сильная — обычный снос.
  const botPlayers = [
    { id: 'bot_1', nickname: 'Bot 1' },
    { id: 'p1', nickname: 'Player 1' },
    { id: 'p2', nickname: 'Player 2' },
  ]
  const makeBotState = (
    id: string,
    hand: Card[],
    phase: GamePhase,
    setup?: (state: GameState) => void
  ): GameState => {
    const state = createGameState(id, botPlayers, {
      writeOffEnabled: true,
      writeOffLimit: 3,
    })
    state.phase = phase
    state.trumpSuit = 'spades'
    state.bidderId = 'bot_1'
    state.bid = 100
    state.currentPlayerIndex = 0
    state.players[0].hand = hand
    setup?.(state)
    return state
  }

  const botWeak = makeBotState('smoke-bot-wo-weak', weak10, GamePhase.GIVE_CARDS)
  const botWeakNext = runBotTurn(botWeak)
  const writeOffLog = botWeakNext.logs.find((entry) => entry.action === 'WRITE_OFF')
  check('bot writes off on weak hand (WRITE_OFF logged)', !!writeOffLog)
  check(
    'bot write-off does not discard cards',
    !botWeakNext.logs.some((entry) => entry.action === 'GIVE_CARDS')
  )
  const weakBidder = botWeakNext.players.find((p) => p.id === 'bot_1')!
  const weakOpponents = botWeakNext.players.filter((p) => p.id !== 'bot_1')
  check('write-off bidder pays the bid', weakBidder.score === -100, String(weakBidder.score))
  check('write-off increments writeOffs', weakBidder.writeOffs === 1, String(weakBidder.writeOffs))
  check('write-off gives no bolt', weakBidder.bolts === 0, String(weakBidder.bolts))
  check(
    'write-off opponents get half the bid',
    weakOpponents.every((p) => p.score === 50),
    weakOpponents.map((p) => p.score).join(',')
  )

  const botStrong = makeBotState('smoke-bot-strong-discard', strong10, GamePhase.GIVE_CARDS)
  const botStrongNext = runBotTurn(botStrong)
  const strongBidder = botStrongNext.players.find((p) => p.id === 'bot_1')!
  check(
    'strong hand goes through normal discard',
    botStrongNext.phase === GamePhase.DECLARE_FINAL_BID &&
      botStrongNext.logs.some((entry) => entry.action === 'GIVE_CARDS') &&
      !botStrongNext.logs.some((entry) => entry.action === 'WRITE_OFF'),
    botStrongNext.phase
  )
  check(
    'strong hand bidder has 8 cards after discard',
    strongBidder.hand.length === 8,
    String(strongBidder.hand.length)
  )

  const botBarrel = makeBotState(
    'smoke-bot-wo-barrel',
    weak10,
    GamePhase.GIVE_CARDS,
    (state) => {
      state.rules.barrelEnabled = true
      state.players[0].isOnBarrel = true
      state.players[0].score = 880
      state.players[0].barrelAttempts = 0
    }
  )
  const botBarrelNext = runBotTurn(botBarrel)
  const barrelBidder = botBarrelNext.players.find((p) => p.id === 'bot_1')!
  check(
    'bot on barrel writes off instead of sliding',
    botBarrelNext.logs.some((entry) => entry.action === 'WRITE_OFF') &&
      !botBarrelNext.logs.some((entry) => entry.action === 'BARREL_SLIDE')
  )
  check(
    'write-off on barrel keeps score and consumes attempt',
    barrelBidder.score === 880 &&
      barrelBidder.isOnBarrel &&
      barrelBidder.barrelAttempts === 1,
    `${barrelBidder.score}/${barrelBidder.isOnBarrel}/${barrelBidder.barrelAttempts}`
  )

  const botFinalWeak = makeBotState(
    'smoke-bot-wo-final',
    weak8,
    GamePhase.DECLARE_FINAL_BID
  )
  const botFinalNext = runBotTurn(botFinalWeak)
  check(
    'bot in declare_final_bid writes off on weak hand',
    botFinalNext.logs.some((entry) => entry.action === 'WRITE_OFF') &&
      !botFinalNext.logs.some((entry) => entry.action === 'DECLARE_FINAL_BID')
  )
  const writeOffNotice = buildGameNotice(
    botFinalNext.logs.find((entry) => entry.action === 'WRITE_OFF')!,
    botFinalNext.players,
    'wo-notice',
    botFinalNext.rules
  )
  check(
    'write-off log builds a notice for all players',
    !!writeOffNotice &&
      writeOffNotice.kind === 'writeOff' &&
      writeOffNotice.requesterName === botPlayers[0].nickname &&
      writeOffNotice.bid === 100,
    JSON.stringify(writeOffNotice)
  )
  check(
    'showTalonToAll defaults to true for old and new rules',
    normalizeRules({}).showTalonToAll === true &&
      normalizeRules({ showTalonToAll: false }).showTalonToAll === false,
    JSON.stringify(normalizeRules({ showTalonToAll: false }))
  )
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


function testMultipleMarriagesInRound(): void {
  console.log('marriage: two marriages in one round')
  const ranks: Array<[Card['rank'], number]> = [
    ['9', 0], ['J', 2], ['Q', 3], ['K', 4], ['10', 10], ['A', 11],
  ]
  const card = (suit: Card['suit'], rank: Card['rank']): Card => ({
    suit,
    rank,
    value: ranks.find(([r]) => r === rank)?.[1] ?? 0,
  })

  const state = createGameState('smoke-multi-marriage', PLAYERS, {
    marriageFromFirstTrick: false,
  })
  state.phase = GamePhase.TRICK_PLAYING
  state.trumpSuit = null
  state.bidderId = 'p1'
  state.bid = 100
  state.currentPlayerIndex = 0
  state.tricks = Array.from({ length: 4 }, () => ({
    cards: [],
    winnerId: 'p1',
    points: 0,
  }))
  state.players[0].hand = [
    card('hearts', 'K'), card('hearts', 'Q'),
    card('spades', 'K'), card('spades', 'Q'),
  ]
  state.players[0].tricksWon = 1
  state.players[1].hand = [
    card('hearts', '9'), card('spades', '9'),
    card('clubs', '9'), card('diamonds', '9'),
  ]
  state.players[2].hand = [
    card('hearts', 'J'), card('spades', 'J'),
    card('clubs', 'J'), card('diamonds', 'J'),
  ]

  let wrongSuitThrew = false
  try {
    declareMarriage(state, 'p0', 'clubs')
  } catch {
    wrongSuitThrew = true
  }
  check('declare marriage rejects suit without K+Q', wrongSuitThrew)

  const firstDeclared = declareMarriage(state, 'p0', 'hearts')
  const pendingCheck = canDeclareMarriageInTrick(firstDeclared, 'p0')
  check(
    'cannot declare second marriage while first is pending',
    !pendingCheck.canDeclare && /pending|Previous/i.test(pendingCheck.reason ?? ''),
    JSON.stringify(pendingCheck)
  )
  let secondWhilePendingThrew = false
  try {
    declareMarriage(firstDeclared, 'p0', 'spades')
  } catch {
    secondWhilePendingThrew = true
  }
  check('declareMarriage blocks second marriage while pending', secondWhilePendingThrew)
  check(
    'chooseMarriage returns null while first is pending',
    chooseMarriage(firstDeclared, firstDeclared.players[0]) === null
  )

  let step = playCard(firstDeclared, 'p0', card('hearts', 'K'))
  step = playCard(step, 'p1', card('hearts', '9'))
  const afterFirst = playCard(step, 'p2', card('hearts', 'J'))
  const firstTrick = afterFirst.tricks[4]
  check(
    'first marriage bonus stored on trick',
    firstTrick?.marriageBonusOwnerId === 'p0' && firstTrick?.marriagePoints === 100,
    JSON.stringify(firstTrick)
  )
  check(
    'pending marriage reset after K is played',
    afterFirst.players[0].marriagePoints === 0 &&
      afterFirst.players[0].marriageSuit === undefined,
    `${afterFirst.players[0].marriagePoints}/${afterFirst.players[0].marriageSuit}`
  )
  const firstLogs = afterFirst.logs.filter(
    (entry) => entry.action === 'MARRIAGE_BONUS_EARNED'
  )
  check(
    'first MARRIAGE_BONUS_EARNED logged',
    firstLogs.length === 1 && (firstLogs[0].data as any)?.marriagePoints === 100,
    JSON.stringify(firstLogs.map((entry) => entry.data))
  )

  const secondAvailable = canDeclareMarriageInTrick(afterFirst, 'p0')
  check(
    'second marriage available after first resolved',
    secondAvailable.canDeclare && secondAvailable.suit === 'spades',
    JSON.stringify(secondAvailable)
  )
  check(
    'chooseMarriage chooses second suit after first resolved',
    chooseMarriage(afterFirst, afterFirst.players[0]) === 'spades'
  )
  let sameAgainThrew = false
  try {
    declareMarriage(afterFirst, 'p0', 'hearts')
  } catch {
    sameAgainThrew = true
  }
  check('same marriage cannot be declared twice', sameAgainThrew)

  const secondDeclared = declareMarriage(afterFirst, 'p0', 'spades')
  step = playCard(secondDeclared, 'p0', card('spades', 'K'))
  step = playCard(step, 'p1', card('spades', '9'))
  const afterSecond = playCard(step, 'p2', card('spades', 'J'))
  const secondTrick = afterSecond.tricks[5]
  check(
    'second marriage bonus stored on its trick',
    secondTrick?.marriageBonusOwnerId === 'p0' && secondTrick?.marriagePoints === 40,
    JSON.stringify(secondTrick)
  )
  check(
    'pending marriage reset after second K is played',
    afterSecond.players[0].marriagePoints === 0 &&
      afterSecond.players[0].marriageSuit === undefined
  )
  check(
    'two MARRIAGE_DECLARED and two MARRIAGE_BONUS_EARNED logs',
    afterSecond.logs.filter((entry) => entry.action === 'MARRIAGE_DECLARED').length === 2 &&
      afterSecond.logs.filter((entry) => entry.action === 'MARRIAGE_BONUS_EARNED').length === 2
  )

  // Доигрываем оставшиеся две взятки: раунд завершается и scoreRound считает очки.
  let done = playCard(afterSecond, 'p0', card('hearts', 'Q'))
  done = playCard(done, 'p1', card('clubs', '9'))
  done = playCard(done, 'p2', card('clubs', 'J'))
  done = playCard(done, 'p0', card('spades', 'Q'))
  done = playCard(done, 'p1', card('diamonds', '9'))
  done = playCard(done, 'p2', card('diamonds', 'J'))

  const scoreLog = [...done.logs].reverse().find((entry) => entry.action === 'SCORE_ROUND')
  const scoredPoints = (scoreLog?.data as any)?.playerPoints
  // Взятки p0: 6 + 6 + 5 + 5 = 22 → округление не-заказчика до 20,
  // затем оба брака 100 + 40 = 140 → 160 (каждый бонус ровно один раз).
  check(
    'scoreRound awards both marriages once',
    scoredPoints?.p0 === 160,
    JSON.stringify(scoredPoints)
  )
  check(
    'scoreRound keeps player score in sync with both bonuses',
    done.players[0].score === 160,
    String(done.players[0].score)
  )
  check(
    'no pending marriage left after scoring',
    done.players.every(
      (player) => (player.marriagePoints ?? 0) === 0 && player.marriageSuit === undefined
    )
  )
}

function testBotDeclaresTwoMarriages(): void {
  console.log('marriage: bot declares two marriages in one round')
  const botPlayers = [
    { id: 'bot_0', nickname: 'Bot 0' },
    { id: 'p1', nickname: 'Player 1' },
    { id: 'p2', nickname: 'Player 2' },
  ]
  const ranks: Array<[Card['rank'], number]> = [
    ['9', 0], ['J', 2], ['Q', 3], ['K', 4], ['10', 10], ['A', 11],
  ]
  const card = (suit: Card['suit'], rank: Card['rank']): Card => ({
    suit,
    rank,
    value: ranks.find(([r]) => r === rank)?.[1] ?? 0,
  })

  const state = createGameState('smoke-bot-two-marriages', botPlayers, {
    marriageFromFirstTrick: false,
  })
  state.phase = GamePhase.TRICK_PLAYING
  state.trumpSuit = null
  state.bidderId = 'p1'
  state.bid = 100
  state.currentPlayerIndex = 0
  state.tricks = Array.from({ length: 4 }, () => ({
    cards: [],
    winnerId: 'p1',
    points: 0,
  }))
  state.players[0].hand = [
    card('hearts', 'K'), card('hearts', 'Q'),
    card('spades', 'K'), card('spades', 'Q'),
  ]
  state.players[0].tricksWon = 1
  state.players[1].hand = [
    card('hearts', '9'), card('spades', '9'),
    card('clubs', '9'), card('diamonds', '9'),
  ]
  state.players[2].hand = [
    card('hearts', 'J'), card('spades', 'J'),
    card('clubs', 'J'), card('diamonds', 'J'),
  ]

  let step = runBotTurn(state)
  check(
    'bot declares first marriage and leads K/Q of that suit',
    step.trumpSuit === 'hearts' &&
      step.currentTrick[0]?.card.suit === 'hearts' &&
      (step.currentTrick[0]?.card.rank === 'K' || step.currentTrick[0]?.card.rank === 'Q'),
    JSON.stringify(step.currentTrick)
  )
  step = playCard(step, 'p1', card('hearts', '9'))
  step = playCard(step, 'p2', card('hearts', 'J'))
  check(
    'bot first marriage bonus earned and reset',
    step.tricks[4]?.marriagePoints === 100 &&
      step.players[0].marriagePoints === 0 &&
      step.players[0].marriageSuit === undefined
  )

  step = runBotTurn(step)
  check(
    'bot declares second marriage on next lead',
    step.trumpSuit === 'spades' &&
      step.currentTrick[0]?.card.suit === 'spades' &&
      (step.currentTrick[0]?.card.rank === 'K' || step.currentTrick[0]?.card.rank === 'Q'),
    JSON.stringify(step.currentTrick)
  )
  step = playCard(step, 'p1', card('spades', '9'))
  step = playCard(step, 'p2', card('spades', 'J'))
  check(
    'bot second marriage bonus earned',
    step.tricks[5]?.marriagePoints === 40 &&
      step.players[0].marriagePoints === 0 &&
      step.players[0].marriageSuit === undefined
  )
  check(
    'bot declared and earned both marriages in one round',
    step.logs.filter((entry) => entry.action === 'MARRIAGE_DECLARED').length === 2 &&
      step.logs.filter((entry) => entry.action === 'MARRIAGE_BONUS_EARNED').length === 2,
    `declared=${step.logs.filter((entry) => entry.action === 'MARRIAGE_DECLARED').length}, ` +
      `earned=${step.logs.filter((entry) => entry.action === 'MARRIAGE_BONUS_EARNED').length}`
  )
}

function testBarrelCannotBeSkipped(): void {
  console.log('barrel: cannot skip the barrel to win')

  const baseRules: Partial<GameState['rules']> = {
    barrelEnabled: true,
    barrelAt: 880,
    winScore: 1005,
    barrelCapAtThreshold: true,
    barrelJumpMin: 120,
    boltAfter3Zeros: 'none',
  }
  const makeScoringState = (
    id: string,
    rules: Partial<GameState['rules']>,
    setup: (state: GameState) => void
  ): GameState => {
    const state = createGameState(id, PLAYERS, { ...baseRules, ...rules })
    state.phase = GamePhase.TRICK_PLAYING
    state.bidderId = 'p0'
    state.bid = 100
    setup(state)
    return state
  }
  const hasLog = (state: GameState, action: string): boolean =>
    state.logs.some((entry) => entry.action === action)

  // 1. Заказчик ниже бочки перепрыгивает winScore -> входит на бочку.
  const bidderSkip = scoreRound(
    makeScoringState('smoke-barrel-bidder-skip', {}, (state) => {
      state.players[0].score = 800
      state.bid = 220
      state.tricks = [{ cards: [], winnerId: 'p0', points: 220 }]
    })
  )
  const skipBidder = bidderSkip.players[0]
  check('bidder skipping barrel does not win', bidderSkip.status !== 'finished', bidderSkip.status)
  check('bidder skipping barrel has no GAME_OVER log', !hasLog(bidderSkip, 'GAME_OVER'))
  check(
    'bidder skipping barrel enters barrel capped at threshold',
    skipBidder.isOnBarrel === true && skipBidder.score === 880,
    `${skipBidder.isOnBarrel}/${skipBidder.score}`
  )
  check('bidder skipping barrel logs BARREL', hasLog(bidderSkip, 'BARREL'))
  check('bidder skipping barrel is not logged as BARREL_JUMP', !hasLog(bidderSkip, 'BARREL_JUMP'))

  // 2. Не-заказчик ниже бочки набирает взятками >= winScore -> входит на бочку.
  const nonBidderSkip = scoreRound(
    makeScoringState('smoke-barrel-nonbidder-skip', {}, (state) => {
      state.players[1].score = 800
      state.tricks = [
        { cards: [], winnerId: 'p0', points: 100 },
        { cards: [], winnerId: 'p1', points: 210 },
      ]
    })
  )
  const skipOpponent = nonBidderSkip.players[1]
  check(
    'non-bidder skipping barrel does not win',
    nonBidderSkip.status !== 'finished' && !hasLog(nonBidderSkip, 'GAME_OVER'),
    nonBidderSkip.status
  )
  check(
    'non-bidder skipping barrel enters barrel capped at threshold',
    skipOpponent.isOnBarrel === true && skipOpponent.score === 880,
    `${skipOpponent.isOnBarrel}/${skipOpponent.score}`
  )

  // 3. Легитимный прыжок с бочки остаётся победой.
  const legitJump = scoreRound(
    makeScoringState('smoke-barrel-legit-jump', {}, (state) => {
      state.players[0].score = 880
      state.players[0].isOnBarrel = true
      state.bid = 125
      state.tricks = [{ cards: [], winnerId: 'p0', points: 130 }]
    })
  )
  const jumper = legitJump.players[0]
  check(
    'legitimate barrel jump wins the game',
    legitJump.status === 'finished' && hasLog(legitJump, 'GAME_OVER'),
    legitJump.status
  )
  check('legitimate barrel jump logs BARREL_JUMP', hasLog(legitJump, 'BARREL_JUMP'))
  check(
    'legitimate barrel jump clears barrel and reaches win score',
    jumper.isOnBarrel === false && jumper.score === 1005,
    `${jumper.isOnBarrel}/${jumper.score}`
  )
  check(
    'GAME_OVER winner is the jumper',
    (legitJump.logs.find((entry) => entry.action === 'GAME_OVER')?.data as any)?.winner ===
      'Player 0'
  )

  // 4. barrelCapAtThreshold=false: счёт не обрезается, но игрок на бочке
  // не выигрывает; следующий легитимный прыжок приносит победу.
  const uncappedRules: Partial<GameState['rules']> = { barrelCapAtThreshold: false }
  const uncappedEnter = scoreRound(
    makeScoringState('smoke-barrel-uncapped-enter', uncappedRules, (state) => {
      state.players[0].score = 800
      state.bid = 220
      state.tricks = [{ cards: [], winnerId: 'p0', points: 220 }]
    })
  )
  const uncappedPlayer = uncappedEnter.players[0]
  check(
    'uncapped skip enters barrel without winning',
    uncappedEnter.status !== 'finished' &&
      !hasLog(uncappedEnter, 'GAME_OVER') &&
      uncappedPlayer.isOnBarrel === true &&
      uncappedPlayer.score === 1020,
    `${uncappedEnter.status}/${uncappedPlayer.isOnBarrel}/${uncappedPlayer.score}`
  )
  const uncappedJump = scoreRound(
    makeScoringState('smoke-barrel-uncapped-jump', uncappedRules, (state) => {
      state.players[0].score = 1020
      state.players[0].isOnBarrel = true
      state.bid = 125
      state.tricks = [{ cards: [], winnerId: 'p0', points: 130 }]
    })
  )
  check(
    'uncapped player can win by a legitimate jump next round',
    uncappedJump.status === 'finished' &&
      hasLog(uncappedJump, 'BARREL_JUMP') &&
      hasLog(uncappedJump, 'GAME_OVER') &&
      uncappedJump.players[0].isOnBarrel === false,
    `${uncappedJump.status}/${uncappedJump.players[0].isOnBarrel}`
  )

  // 5. barrelEnabled=false: обычная победа при score >= winScore сохранена.
  const noBarrel = scoreRound(
    makeScoringState(
      'smoke-barrel-disabled',
      { barrelEnabled: false, winScore: 1000 },
      (state) => {
        state.players[0].score = 800
        state.bid = 200
        state.tricks = [{ cards: [], winnerId: 'p0', points: 200 }]
      }
    )
  )
  check(
    'barrel disabled: reaching winScore wins as before',
    noBarrel.status === 'finished' &&
      hasLog(noBarrel, 'GAME_OVER') &&
      noBarrel.players[0].isOnBarrel === false &&
      noBarrel.players[0].score === 1000,
    `${noBarrel.status}/${noBarrel.players[0].score}`
  )

  // 6. Два игрока одновременно перепрыгивают winScore: никто не выигрывает,
  // срабатывает одновременный вход/скатывание.
  const simultaneous = scoreRound(
    makeScoringState('smoke-barrel-simultaneous', {}, (state) => {
      state.players[0].score = 600
      state.players[1].score = 800
      state.players[2].score = 800
      state.bid = 120
      state.tricks = [
        { cards: [], winnerId: 'p0', points: 120 },
        { cards: [], winnerId: 'p1', points: 210 },
        { cards: [], winnerId: 'p2', points: 210 },
      ]
    })
  )
  check(
    'two simultaneous skips do not produce a winner',
    simultaneous.status !== 'finished' && !hasLog(simultaneous, 'GAME_OVER'),
    simultaneous.status
  )
  check(
    'simultaneous skips are logged and nobody stays on barrel',
    hasLog(simultaneous, 'BARREL_SIMULTANEOUS') &&
      simultaneous.players.every((p) => !p.isOnBarrel),
    simultaneous.players.map((p) => `${p.isOnBarrel}/${p.score}`).join(',')
  )

  // 7. Роспись: соперник ниже бочки получает долю и перепрыгивает winScore —
  // входит на бочку, а не выигрывает.
  const writeOffSkip = writeOff(
    makeScoringState('smoke-barrel-writeoff-skip', {}, (state) => {
      state.phase = GamePhase.DECLARE_FINAL_BID
      state.bid = 200
      state.players[0].score = 500
      state.players[1].score = 950
    }),
    'p0'
  )
  const writeOffOpponent = writeOffSkip.players[1]
  check(
    'write-off opponent skipping barrel does not win',
    writeOffSkip.status !== 'finished' && !hasLog(writeOffSkip, 'GAME_OVER'),
    writeOffSkip.status
  )
  check(
    'write-off opponent skipping barrel enters barrel capped at threshold',
    writeOffOpponent.isOnBarrel === true && writeOffOpponent.score === 880,
    `${writeOffOpponent.isOnBarrel}/${writeOffOpponent.score}`
  )
}

function testBidMonteCarloAndStateAwareness(): void {
  console.log('strategy: Monte-Carlo bid, marriage hook, barrel and bolts')
  setBidOptions(16, 0.6)
  setBidMargin(10)

  const ranks: Array<[Card['rank'], number]> = [
    ['9', 0], ['J', 2], ['Q', 3], ['K', 4], ['10', 10], ['A', 11],
  ]
  const card = (suit: Card['suit'], rank: Card['rank']): Card => ({
    suit,
    rank,
    value: ranks.find(([r]) => r === rank)?.[1] ?? 0,
  })
  const makeBiddingState = (
    id: string,
    hand: Card[],
    rules: Partial<GameState['rules']> = {}
  ): GameState => {
    const state = createGameState(id, PLAYERS, rules)
    state.phase = GamePhase.BIDDING
    state.bid = 0
    state.currentPlayerIndex = 0
    state.players[0].hand = hand
    return state
  }
  const beforeCard = (state: GameState, player: PlayerState): GameState => {
    const suit = chooseMarriage(state, player)
    return suit ? declareMarriage(state, player.id, suit) : state
  }

  const heartsMarriage: Card[] = [
    card('hearts', 'K'), card('hearts', 'Q'), card('hearts', 'A'),
    card('spades', 'A'), card('diamonds', '10'), card('clubs', '10'),
    card('spades', '10'),
  ]
  const marginal: Card[] = [
    card('diamonds', 'K'), card('diamonds', 'Q'), card('diamonds', 'A'),
    card('spades', 'A'), card('clubs', '10'), card('hearts', '9'),
    card('clubs', '9'),
  ]
  const weak: Card[] = [
    card('hearts', '9'), card('diamonds', '9'), card('clubs', '9'),
    card('spades', 'J'), card('hearts', 'J'), card('diamonds', 'J'),
    card('clubs', 'Q'),
  ]

  // Без хука браков заказчик их не объявляет; с хуком — объявляет и получает
  // бонус, поэтому шанс выполнения ставки заметно выше.
  const mcState = makeBiddingState('smoke-mc-marriage', heartsMarriage)
  const discard = (hand: Card[]) => chooseDiscard(hand, null, 2)
  const chanceWithoutHook = estimateBidMakeChance(
    mcState,
    mcState.players[0],
    100,
    discard,
    { samples: 24, policy: heuristicCard }
  )
  const chanceWithHook = estimateBidMakeChance(
    mcState,
    mcState.players[0],
    100,
    discard,
    { samples: 24, policy: heuristicCard, beforeCard }
  )
  check(
    'bid simulation with beforeCard hook accounts for marriage',
    chanceWithHook > chanceWithoutHook && chanceWithHook >= 0.75,
    `without=${chanceWithoutHook.toFixed(2)}, with=${chanceWithHook.toFixed(2)}`
  )
  const mcBid = chooseBid(mcState, mcState.players[0])
  check(
    'MC bid with marriage returns a reasonable legal bid',
    typeof mcBid === 'number' && mcBid >= 100 && mcBid <= 200 && mcBid % 5 === 0,
    String(mcBid)
  )

  // Бочка: для победы нужен свой заказ >= 125 (880 + 125 >= 1005).
  const barrelRules: Partial<GameState['rules']> = {
    barrelEnabled: true,
    barrelAt: 880,
    winScore: 1005,
    barrelJumpMin: 120,
    limitBidToMarriages: true,
  }
  const barrelStrong = makeBiddingState(
    'smoke-mc-barrel-strong',
    heartsMarriage,
    barrelRules
  )
  barrelStrong.players[0].score = 880
  barrelStrong.players[0].isOnBarrel = true
  const barrelStrongBid = chooseBid(barrelStrong, barrelStrong.players[0])
  check(
    'on barrel strong hand bids winning target >= 125',
    typeof barrelStrongBid === 'number' &&
      barrelStrongBid >= 125 &&
      barrelStrongBid % 5 === 0 &&
      barrelStrongBid <= 120 + marriagePointsOf(heartsMarriage),
    String(barrelStrongBid)
  )

  const barrelNoMarriageHand: Card[] = [
    card('hearts', 'A'), card('diamonds', 'A'), card('clubs', 'A'),
    card('spades', 'A'), card('hearts', '10'), card('diamonds', '10'),
    card('clubs', '10'),
  ]
  const barrelNoMarriage = makeBiddingState(
    'smoke-mc-barrel-no-marriage',
    barrelNoMarriageHand,
    barrelRules
  )
  barrelNoMarriage.players[0].score = 880
  barrelNoMarriage.players[0].isOnBarrel = true
  check(
    'on barrel hand capped at 120 passes instead of bidding 100',
    chooseBid(barrelNoMarriage, barrelNoMarriage.players[0]) === null,
    String(chooseBid(barrelNoMarriage, barrelNoMarriage.players[0]))
  )

  const barrelWeak = makeBiddingState('smoke-mc-barrel-weak', weak, barrelRules)
  barrelWeak.players[0].score = 880
  barrelWeak.players[0].isOnBarrel = true
  check(
    'on barrel weak hand passes',
    chooseBid(barrelWeak, barrelWeak.players[0]) === null,
    String(chooseBid(barrelWeak, barrelWeak.players[0]))
  )

  // Болты: при двух болтах (или золотом коне с одним) риск третьего болта
  // ужесточает торги на маргинальной руке, сильная рука всё равно ставит.
  const boltsNormal = makeBiddingState('smoke-mc-bolts0', marginal)
  const normalBid = chooseBid(boltsNormal, boltsNormal.players[0])
  check(
    'marginal hand bids with zero bolts',
    normalBid !== null && normalBid >= 100,
    String(normalBid)
  )

  const boltsOne = makeBiddingState('smoke-mc-bolts1', marginal)
  boltsOne.players[0].bolts = 1
  const oneBoltBid = chooseBid(boltsOne, boltsOne.players[0])
  check(
    'one bolt keeps normal bidding (next bolt is second)',
    oneBoltBid !== null && oneBoltBid >= 100,
    String(oneBoltBid)
  )

  const boltsTwo = makeBiddingState('smoke-mc-bolts2', marginal)
  boltsTwo.players[0].bolts = 2
  check(
    'two bolts make marginal hand pass',
    chooseBid(boltsTwo, boltsTwo.players[0]) === null,
    String(chooseBid(boltsTwo, boltsTwo.players[0]))
  )

  const strongBoltsTwo = makeBiddingState('smoke-mc-bolts2-strong', heartsMarriage)
  strongBoltsTwo.players[0].bolts = 2
  const strongBoltBid = chooseBid(strongBoltsTwo, strongBoltsTwo.players[0])
  check(
    'two bolts still bid with a strong hand',
    strongBoltBid !== null && strongBoltBid >= 100,
    String(strongBoltBid)
  )

  const goldenOneBolt = makeBiddingState('smoke-mc-golden-bolts1', marginal)
  goldenOneBolt.goldenKon = true
  goldenOneBolt.players[0].bolts = 1
  check(
    'golden kon: one bolt counts as two, so third-bolt risk tightens bidding',
    chooseBid(goldenOneBolt, goldenOneBolt.players[0]) === null,
    String(chooseBid(goldenOneBolt, goldenOneBolt.players[0]))
  )

  const goldenZeroBolts = makeBiddingState('smoke-mc-golden-bolts0', marginal)
  goldenZeroBolts.goldenKon = true
  goldenZeroBolts.players[0].bolts = 0
  check(
    'golden kon: zero bolts is not yet third-bolt risk',
    chooseBid(goldenZeroBolts, goldenZeroBolts.players[0]) !== null,
    String(chooseBid(goldenZeroBolts, goldenZeroBolts.players[0]))
  )
}

function testGoldenKonBoltsAndWriteOffs(): void {
  console.log('golden kon: bolt remainder and single write-off per cycle')

  const baseRules: Partial<GameState['rules']> = {
    barrelEnabled: false,
    boltAfter3Zeros: 'any',
    boltPenalty: 120,
    goldenKonEnabled: true,
    goldenKonRounds: 3,
    goldenKonMultiplier: 2,
    goldenKonResolution: 'normal',
    writeOffEnabled: true,
    writeOffLimit: 5,
    writeOffThirdPenalty: 120,
  }
  const makeGoldenState = (id: string): GameState => {
    const state = createGameState(id, PLAYERS, baseRules)
    state.goldenKon = true
    state.goldenKonRound = 1
    state.goldenKonCycles = 1
    state.goldenKonSuccess = true
    state.phase = GamePhase.TRICK_PLAYING
    state.bidderId = 'p0'
    state.bid = 100
    return state
  }
  const playZeroRound = (state: GameState): GameState => {
    state.phase = GamePhase.TRICK_PLAYING
    state.status = 'waiting'
    state.bidderId = 'p0'
    state.bid = 100
    state.tricks = [{ cards: [], winnerId: 'p0', points: 100 }]
    return scoreRound(state)
  }

  // Первый ноль на золотом кону — сразу 2 болта, без штрафа.
  const firstBoltRound = playZeroRound(makeGoldenState('smoke-golden-bolts-1'))
  check(
    'golden kon: first zero gives 2 bolts',
    firstBoltRound.players[1].bolts === 2 && firstBoltRound.players[2].bolts === 2,
    firstBoltRound.players.map((p) => p.bolts).join(',')
  )
  check(
    'golden kon: 2 bolts do not trigger penalty yet',
    firstBoltRound.players[1].score === 0 && firstBoltRound.players[2].score === 0,
    firstBoltRound.players.map((p) => p.score).join(',')
  )

  // Второй ноль подряд — 4 болта: штраф за 3 (×2 = −240), 1 болт остаётся.
  const secondBoltRound = playZeroRound(firstBoltRound)
  check(
    'golden kon: second zero in a row leaves 1 bolt after paying for 3',
    secondBoltRound.players[1].bolts === 1 && secondBoltRound.players[2].bolts === 1,
    secondBoltRound.players.map((p) => p.bolts).join(',')
  )
  check(
    'golden kon: third-bolt penalty is doubled and remainder kept',
    secondBoltRound.players[1].score === -240 && secondBoltRound.players[2].score === -240,
    secondBoltRound.players.map((p) => p.score).join(',')
  )

  // В обычных раундах 2 + 1 = 3 болта по-прежнему обнуляют счётчик.
  const normalState = createGameState('smoke-normal-bolts', PLAYERS, baseRules)
  normalState.goldenKon = false
  normalState.goldenKonEnabled = false
  normalState.players[1].bolts = 2
  normalState.players[2].bolts = 2
  const normalResult = playZeroRound(normalState)
  check(
    'normal round: third bolt subtracts exactly 3 and leaves 0',
    normalResult.players[1].bolts === 0 && normalResult.players[2].bolts === 0,
    normalResult.players.map((p) => p.bolts).join(',')
  )
  check(
    'normal round: third-bolt penalty is not doubled',
    normalResult.players[1].score === -120 && normalResult.players[2].score === -120,
    normalResult.players.map((p) => p.score).join(',')
  )

  // Роспись на золотом кону: только одна за цикл, даже при лимите 5.
  const writeOffState = makeGoldenState('smoke-golden-writeoff-once')
  writeOffState.phase = GamePhase.DECLARE_FINAL_BID
  writeOffState.bid = 100
  const afterFirstWriteOff = writeOff(writeOffState, 'p0')
  const goldenBidder = afterFirstWriteOff.players[0]
  check(
    'golden kon: first write-off is allowed and counts as two',
    goldenBidder.writeOffs === 2 && goldenBidder.goldenKonWriteOffs === 1,
    `${goldenBidder.writeOffs}/${goldenBidder.goldenKonWriteOffs}`
  )

  afterFirstWriteOff.status = 'waiting'
  afterFirstWriteOff.phase = GamePhase.DECLARE_FINAL_BID
  afterFirstWriteOff.bidderId = 'p0'
  afterFirstWriteOff.bid = 100
  let secondWriteOffBlocked = false
  try {
    writeOff(afterFirstWriteOff, 'p0')
  } catch {
    secondWriteOffBlocked = true
  }
  check(
    'golden kon: second write-off in the same cycle is blocked',
    secondWriteOffBlocked
  )

  const weakHand: Card[] = (['hearts', 'diamonds', 'clubs', 'spades'] as Card['suit'][])
    .flatMap((suit) => [
      { suit, rank: '9' as const, value: 0 },
      { suit, rank: 'J' as const, value: 2 },
    ])
  const botWriteOffState = makeGoldenState('smoke-golden-bot-writeoff-once')
  botWriteOffState.phase = GamePhase.DECLARE_FINAL_BID
  botWriteOffState.bid = 100
  botWriteOffState.players[0].hand = weakHand
  botWriteOffState.players[0].goldenKonWriteOffs = 1
  check(
    'golden kon bot: second write-off is not chosen',
    chooseWriteOff(botWriteOffState, botWriteOffState.players[0]) === false
  )
}

function testSpecialScoreResets(): void {
  console.log('special scores: 555 / -555 reset in scoring and write-off')
  const rules: Partial<GameState['rules']> = {
    resetAt555: true,
    resetAtMinus555: true,
    barrelEnabled: false,
    boltAfter3Zeros: 'none',
  }
  const hasLog = (state: GameState, action: string): boolean =>
    state.logs.some((entry) => entry.action === action)

  // Подсчёт раунда: соперник добирает 50 до 555 -> 0.
  const scored = createGameState('smoke-reset-555-score', PLAYERS, rules)
  scored.phase = GamePhase.TRICK_PLAYING
  scored.bidderId = 'p0'
  scored.bid = 100
  scored.players[0].score = 500
  scored.players[1].score = 505
  scored.tricks = [
    { cards: [], winnerId: 'p0', points: 100 },
    { cards: [], winnerId: 'p1', points: 50 },
  ]
  const scoredNext = scoreRound(scored)
  check(
    'scoreRound resets 555 to 0',
    scoredNext.players[1].score === 0 && hasLog(scoredNext, 'RESET_555'),
    `${scoredNext.players[1].score}/${hasLog(scoredNext, 'RESET_555')}`
  )

  // Подсчёт раунда: заказчик не добрал заказ и попадает на -555 -> 0.
  const scoredMinus = createGameState('smoke-reset-minus555-score', PLAYERS, rules)
  scoredMinus.phase = GamePhase.TRICK_PLAYING
  scoredMinus.bidderId = 'p0'
  scoredMinus.bid = 100
  scoredMinus.players[0].score = -455
  scoredMinus.tricks = [{ cards: [], winnerId: 'p1', points: 100 }]
  const scoredMinusNext = scoreRound(scoredMinus)
  check(
    'scoreRound resets -555 to 0',
    scoredMinusNext.players[0].score === 0 && hasLog(scoredMinusNext, 'RESET_MINUS_555'),
    `${scoredMinusNext.players[0].score}/${hasLog(scoredMinusNext, 'RESET_MINUS_555')}`
  )

  // Роспись: соперник получает долю 50 и попадает на 555 -> 0.
  const writeOff555 = createGameState('smoke-reset-555-writeoff', PLAYERS, rules)
  writeOff555.phase = GamePhase.DECLARE_FINAL_BID
  writeOff555.bidderId = 'p0'
  writeOff555.bid = 100
  writeOff555.players[0].score = 300
  writeOff555.players[1].score = 505
  const writeOffNext = writeOff(writeOff555, 'p0')
  check(
    'writeOff resets 555 to 0',
    writeOffNext.players[1].score === 0 && hasLog(writeOffNext, 'RESET_555'),
    `${writeOffNext.players[1].score}/${hasLog(writeOffNext, 'RESET_555')}`
  )

  // Роспись: заказчик платит заказ и попадает на -555 -> 0.
  const writeOffMinus = createGameState('smoke-reset-minus555-writeoff', PLAYERS, rules)
  writeOffMinus.phase = GamePhase.DECLARE_FINAL_BID
  writeOffMinus.bidderId = 'p0'
  writeOffMinus.bid = 100
  writeOffMinus.players[0].score = -455
  const writeOffMinusNext = writeOff(writeOffMinus, 'p0')
  check(
    'writeOff resets -555 to 0',
    writeOffMinusNext.players[0].score === 0 && hasLog(writeOffMinusNext, 'RESET_MINUS_555'),
    `${writeOffMinusNext.players[0].score}/${hasLog(writeOffMinusNext, 'RESET_MINUS_555')}`
  )
}

function testPreviousRoundLastTrick(): void {
  console.log('last trick: saved after round change and shown in next round')
  const card = (rank: Card['rank'], suit: Card['suit'], value: number): Card => ({ rank, suit, value })
  const lastTrick: Trick = {
    cards: [
      { card: card('A', 'spades', 11), playerId: 'p1' },
      { card: card('10', 'spades', 10), playerId: 'p2' },
      { card: card('9', 'spades', 0), playerId: 'p0' },
    ],
    winnerId: 'p1',
    points: 21,
    marriageBonusOwnerId: 'p1',
    marriagePoints: 40,
  }
  const state = createGameState('smoke-prev-trick', PLAYERS, {})
  state.phase = GamePhase.TRICK_PLAYING
  state.bidderId = 'p0'
  state.bid = 100
  state.tricks = [
    ...Array.from({ length: 6 }, () => ({ cards: [], winnerId: 'p0', points: 20 })),
    { cards: [], winnerId: 'p1', points: 20 },
    lastTrick,
  ]

  const next = scoreRound(state)
  check(
    'last trick of finished round is stored after new deal',
    next.roundNumber === 2 &&
      next.tricks.length === 0 &&
      next.previousRoundLastTrick?.roundNumber === 1 &&
      next.previousRoundLastTrick?.trickNumber === 8 &&
      next.previousRoundLastTrick?.trick.points === 21 &&
      next.previousRoundLastTrick?.trick.cards[0].card.rank === 'A',
    JSON.stringify(next.previousRoundLastTrick)
  )

  const latest = getLatestTrick(next)
  check(
    'latest trick falls back to previous round when current has none',
    latest?.isPreviousRound === true &&
      latest.roundNumber === 1 &&
      latest.trickNumber === 8 &&
      latest.trick.winnerId === 'p1',
    JSON.stringify(latest)
  )
  const withCurrent: GameState = {
    ...next,
    tricks: [{ cards: [], winnerId: 'p0', points: 5 }],
  }
  const latestWithCurrent = getLatestTrick(withCurrent)
  check(
    'first trick of new round replaces previous round last trick as latest',
    latestWithCurrent?.isPreviousRound === false &&
      latestWithCurrent.roundNumber === 2 &&
      latestWithCurrent.trickNumber === 1,
    JSON.stringify(latestWithCurrent)
  )

  // Роспись без взяток не должна затирать последнюю взятку прошлого раунда.
  const writeOffState = createGameState('smoke-prev-trick-writeoff', PLAYERS, {})
  writeOffState.phase = GamePhase.DECLARE_FINAL_BID
  writeOffState.bidderId = 'p0'
  writeOffState.bid = 100
  writeOffState.previousRoundLastTrick = {
    roundNumber: 1,
    trickNumber: 8,
    trick: lastTrick,
  }
  const afterWriteOff = writeOff(writeOffState, 'p0')
  check(
    'write-off keeps the last played trick from earlier round',
    afterWriteOff.previousRoundLastTrick?.roundNumber === 1 &&
      afterWriteOff.previousRoundLastTrick?.trick.points === 21,
    JSON.stringify(afterWriteOff.previousRoundLastTrick)
  )
}

function testDiscardStructure(): void {
  console.log('strategy: discard keeps long strong suit and marriages')
  const card = (suit: Card['suit'], rank: Card['rank'], value: number): Card =>
    ({ suit, rank, value })
  const hand: Card[] = [
    card('hearts', 'A', 11),
    card('hearts', '10', 10),
    card('hearts', 'K', 4),
    card('hearts', 'Q', 3),
    card('hearts', '9', 0),
    card('diamonds', '9', 0),
    card('diamonds', 'J', 2),
    card('clubs', '9', 0),
    card('clubs', 'J', 2),
    card('spades', '9', 0),
  ]
  const discard = chooseDiscard(hand, null, 2)
  const keys = discard.map((c) => `${c.rank}-${c.suit}`)
  check(
    'discard does not break hearts marriage',
    !keys.includes('K-hearts') && !keys.includes('Q-hearts'),
    keys.join(',')
  )
  check(
    'discard does not shorten long strong hearts suit',
    !keys.some((k) => k.endsWith('-hearts')),
    keys.join(',')
  )

  // Финальный заказ с двумя браками не должен завышаться до невыполнимого.
  const fullDeck: Card[] = (['hearts', 'diamonds', 'clubs', 'spades'] as Card['suit'][])
    .flatMap((suit) => [
      card(suit, '9', 0), card(suit, 'J', 2), card(suit, 'Q', 3),
      card(suit, 'K', 4), card(suit, '10', 10), card(suit, 'A', 11),
    ])
  const keyOf = (c: Card) => `${c.rank}-${c.suit}`
  const p0Hand = [
    card('hearts', 'K', 4), card('hearts', 'Q', 3),
    card('diamonds', 'K', 4), card('diamonds', 'Q', 3),
    card('spades', '9', 0), card('spades', 'J', 2),
    card('clubs', '9', 0), card('clubs', 'J', 2),
  ]
  const p1Hand = [
    card('hearts', 'A', 11), card('hearts', '10', 10),
    card('diamonds', 'A', 11), card('diamonds', '10', 10),
    card('spades', 'A', 11), card('spades', '10', 10),
    card('clubs', 'A', 11), card('clubs', '10', 10),
  ]
  const used = new Set([...p0Hand, ...p1Hand].map(keyOf))
  const p2Hand = fullDeck.filter((c) => !used.has(keyOf(c))).slice(0, 8)
  const twoMarriageState = createGameState('smoke-final-two-marriages', PLAYERS, {
    limitBidToMarriages: true,
    showTalonToAll: true,
  })
  twoMarriageState.phase = GamePhase.DECLARE_FINAL_BID
  twoMarriageState.bidderId = 'p0'
  twoMarriageState.bid = 100
  twoMarriageState.currentPlayerIndex = 0
  twoMarriageState.players[0].hand = p0Hand
  twoMarriageState.players[1].hand = p1Hand
  twoMarriageState.players[2].hand = p2Hand
  const twoMarriageBid = chooseFinalBid(twoMarriageState, twoMarriageState.players[0])
  check(
    'two-marriage final bid is not overestimated statically',
    twoMarriageBid <= 120,
    String(twoMarriageBid)
  )
}

function main(): void {
  try {
    testPreviousRoundLastTrick()
    testDeal()
    testAllPassForcesDealer()
    testSimulationPointsLastTrick()
    testSampleHandsKnownInfo()
    testSampleHandsBiddingInference()
    testDominatedWinnerPruning()
    testBidSimulationAndDarkBid()
    testFirstTrickAceLeads()
    testTrickSafetyRules()
    testFinalBidRaise()
    testChooseWriteOff()
    testMultipleMarriagesInRound()
    testBotDeclaresTwoMarriages()
    testBidMonteCarloAndStateAwareness()
    testBarrelCannotBeSkipped()
    testDiscardStructure()
    testGoldenKonBoltsAndWriteOffs()
    testSpecialScoreResets()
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
