/**
 * Monte-Carlo оценка ставки: сколько очков реально можно собрать этой рукой.
 *
 * Прикуп неизвестен — он тоже входит в случайную выборку (мы его забираем).
 * Для каждой ставки разыгрываем раунд эвристикой и считаем долю удачных.
 */
import { Card, GameState, PlayerState } from './types';
import { playCard, clearReplayEvents } from './game-engine';
import {
  simulationPoints, unseenCards, CardPolicy, BeforeCardHook, NO_BEFORE_CARD,
} from './simulation';

export interface BidSimOptions {
  samples?: number;
  policy: CardPolicy;
  rng?: () => number;
  /** Действие перед ходом (например, объявление брака). */
  beforeCard?: BeforeCardHook;
}

let bidSeed = 0x2545f491 >>> 0;
function bidRandom(): number {
  bidSeed ^= bidSeed << 13;
  bidSeed ^= bidSeed >>> 17;
  bidSeed ^= bidSeed << 5;
  return (bidSeed >>> 0) / 4294967296;
}

function shuffle<T>(list: T[], rng: () => number): T[] {
  const arr = list.slice();
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

/**
 * Разыгрываем раунд так, будто мы выиграли торг за `bid`:
 * берём случайный прикуп, сносим две слабые карты, играем эвристикой.
 * Возвращает собранные очки (карты и бонусы браков, объявленных через beforeCard).
 */
function playAsBidder(
  state: GameState,
  me: PlayerState,
  bid: number,
  discard: (hand: Card[]) => Card[],
  policy: CardPolicy,
  beforeCard: BeforeCardHook,
  rng: () => number,
  sample: number
): number {
  const pool = shuffle(unseenCards(state, me.id), rng);
  const talon = pool.slice(0, 3);
  const rest = pool.slice(3);

  // Соперникам — по 7 карт.
  const opponents = state.players.filter((p) => p.id !== me.id);
  const sampled: Record<string, Card[]> = {};
  let offset = 0;
  for (const opp of opponents) {
    sampled[opp.id] = rest.slice(offset, offset + 7).map((c) => ({ ...c }));
    offset += 7;
  }

  // Берём прикуп, выбираем снос и раздаём эти две карты соперникам —
  // как в реальном движке (иначе в прокрутке не хватает карт на 8 взяток).
  let fullHand = [...me.hand.map((c) => ({ ...c })), ...talon.map((c) => ({ ...c }))];
  const toDiscard = discard(fullHand);
  fullHand = fullHand.filter(
    (c) => !toDiscard.some((d) => d.rank === c.rank && d.suit === c.suit)
  );
  const hand = fullHand;
  toDiscard.forEach((card, i) => {
    const opp = opponents[i % opponents.length];
    if (opp) sampled[opp.id].push({ ...card });
  });

  const base: GameState = {
    ...state,
    id: `bid_sim_${sample}`,
    phase: 'trick_playing' as any,
    players: state.players.map((p) =>
      p.id === me.id
        ? { ...p, hand: hand.map((c) => ({ ...c })), tricksWon: 0, marriagePoints: 0, marriageSuit: undefined, aceMarriagePoints: 0, aceMarriageAwarded: false }
        : { ...p, hand: (sampled[p.id] ?? []).map((c) => ({ ...c })), tricksWon: 0, marriagePoints: 0, marriageSuit: undefined, aceMarriagePoints: 0, aceMarriageAwarded: false }
    ),
    bid,
    bidderId: me.id,
    trumpSuit: null,
    tricks: [],
    currentTrick: [],
    talon: [],
    logs: [],
    currentPlayerIndex: state.players.findIndex((p) => p.id === me.id),
  };

  let current = base;
  let guard = 0;
  while (current.phase === 'trick_playing' && guard++ < 40) {
    const player = current.players[current.currentPlayerIndex];
    // Политика может объявить брак перед ходом (ход от этого не заканчивается).
    current = beforeCard(current, player);
    const acting = current.players[current.currentPlayerIndex] ?? player;
    const card = policy(current, acting);
    if (!card) break;
    current = playCard(current, acting.id, card);
  }
  clearReplayEvents(current.id);
  return simulationPoints([], current.logs, me.id);
}

/**
 * Доля раундов, в которых ставка `bid` выполняется.
 */
export function estimateBidMakeChance(
  state: GameState,
  me: PlayerState,
  bid: number,
  discard: (hand: Card[]) => Card[],
  options: BidSimOptions
): number {
  const samples = Math.max(1, options.samples ?? 24);
  const rng = options.rng ?? bidRandom;
  const beforeCard = options.beforeCard ?? NO_BEFORE_CARD;
  const realRandom = Math.random;
  let made = 0;
  try {
    // Прокрутки синхронные: изолируем автоматическое перемешивание
    // следующей раздачи от реального потока случайных чисел партии.
    let seed = 1;
    Math.random = () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 2 ** 32;
    for (let i = 0; i < samples; i++) {
      const points = playAsBidder(state, me, bid, discard, options.policy, beforeCard, rng, i);
      if (points >= bid) made++;
    }
  } finally {
    Math.random = realRandom;
  }
  return made / samples;
}

/**
 * Прокрутка раунда после прикупа, когда рука заказчика уже известна
 * (8 карт после сноса), а руки соперников заданы сэмплом.
 */
let postSimCounter = 0;

export function simulatePostTalonBidderPoints(
  state: GameState,
  me: PlayerState,
  bid: number,
  hand8: Card[],
  opponentHands: Record<string, Card[]>,
  policy: CardPolicy,
  beforeCard: BeforeCardHook
): number {
  const base: GameState = {
    ...state,
    id: `post_sim_${++postSimCounter}`,
    phase: 'trick_playing' as any,
    players: state.players.map((p) =>
      p.id === me.id
        ? {
            ...p,
            hand: hand8.map((c) => ({ ...c })),
            tricksWon: 0,
            marriagePoints: 0,
            marriageSuit: undefined,
            aceMarriagePoints: 0,
            aceMarriageAwarded: false,
          }
        : {
            ...p,
            hand: (opponentHands[p.id] ?? p.hand).map((c) => ({ ...c })),
            tricksWon: 0,
            marriagePoints: 0,
            marriageSuit: undefined,
            aceMarriagePoints: 0,
            aceMarriageAwarded: false,
          }
    ),
    bid,
    bidderId: me.id,
    trumpSuit: null,
    tricks: [],
    currentTrick: [],
    talon: [],
    talonCards: undefined,
    discard: [],
    logs: [],
    currentPlayerIndex: state.players.findIndex((p) => p.id === me.id),
  };

  let current = base;
  let guard = 0;
  while (current.phase === 'trick_playing' && guard++ < 40) {
    const player = current.players[current.currentPlayerIndex];
    current = beforeCard(current, player);
    const acting = current.players[current.currentPlayerIndex] ?? player;
    const card = policy(current, acting);
    if (!card) break;
    current = playCard(current, acting.id, card);
  }
  clearReplayEvents(current.id);
  return simulationPoints([], current.logs, me.id);
}

/** Доля раундов, где заказ `bid` выполняется известной рукой после прикупа. */
export function estimateFinalBidMakeChanceWithSamples(
  state: GameState,
  me: PlayerState,
  bid: number,
  samples: Array<Record<string, Card[]>>,
  options: { policy: CardPolicy; beforeCard?: BeforeCardHook }
): number {
  if (!samples.length) return 0;
  const beforeCard = options.beforeCard ?? NO_BEFORE_CARD;
  let made = 0;
  for (const sampled of samples) {
    const points = simulatePostTalonBidderPoints(
      state,
      me,
      bid,
      me.hand,
      sampled,
      options.policy,
      beforeCard
    );
    if (points >= bid) made++;
  }
  return made / samples.length;
}
