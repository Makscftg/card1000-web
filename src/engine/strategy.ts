/**
 * Стратегия игры «Тысяча» — общая для ботов на бэкенде и автопилота.
 *
 * Все функции чистые и возвращают только легальные действия
 * (карты проверяются через getValidCards, ставки — через правила торга).
 */
import { Card, CardInTrick, GamePhase, GameState, PlayerState, Suit } from './types';
import { declareMarriage } from './game-engine';
import { getValidCards, getMarriagePoints } from './trick';
import {
  sampleHands, evaluateCardWithSamples, unseenCards, BeforeCardHook,
} from './simulation';

/**
 * Политика прокрутки: перед каждым ходом объявляем брак, если это легально,
 * итем же ходом после объявления (иначе бонус не начислится).
 */
const rolloutBeforeCard: BeforeCardHook = (state, player) => {
  const suit = chooseMarriage(state, player);
  if (!suit) return state;
  return declareMarriage(state, player.id, suit);
};
import {
  estimateBidMakeChance,
  estimateFinalBidMakeChanceWithSamples,
  simulatePostTalonBidderPoints,
} from './bid-simulation';
import { env, envNumber } from './env';

/** Сколько прокруток Monte-Carlo делать на ход (0 — только эвристика). */
let defaultRollouts = envNumber('STRATEGY_ROLLOUTS', 48);
let opponentWeight = envNumber('STRATEGY_OPP_WEIGHT', 0.5);
export function setOpponentWeight(w: number): void {
  opponentWeight = w;
}

// Monte-Carlo торговля: сколько прокруток на проверку ставки
// (0 — старая эвристика оценки руки).
let bidSamples = envNumber('STRATEGY_BID_SAMPLES', 16);
// Насколько уверенно нужно выполнять ставку, чтобы её объявить.
let bidConfidence = envNumber('STRATEGY_BID_CONFIDENCE', 0.6);
// Запас прочности при торговле: не ставим, если до предела силы руки
// остаётся меньше этого значения (снижает риск провала заказа).
let bidMargin = envNumber('STRATEGY_BID_MARGIN', 10);
// При риске третьего болта торговля строже: выше запас и требуемая уверенность.
const BOLT_RISK_MARGIN = 10;
const BOLT_RISK_CONFIDENCE = 0.15;
export function setBidMargin(m: number): void {
  bidMargin = m;
}
export function setBidOptions(samples: number, confidence: number): void {
  bidSamples = samples;
  bidConfidence = confidence;
}
export function setRollouts(n: number): void {
  defaultRollouts = n;
}
export function getRollouts(): number {
  return defaultRollouts;
}

// Счёт карт по мастям: какие старшие карты ещё могут быть у соперников.
// Проверено A/B на одинаковых раздачах (741 → 798 очков), включено по умолчанию.
// Отключить: STRATEGY_CARD_COUNTING=0.
let cardCounting = env.STRATEGY_CARD_COUNTING !== '0';
export function setCardCounting(enabled: boolean): void {
  cardCounting = enabled;
}
export function getCardCounting(): boolean {
  return cardCounting;
}
/** Бонус за выполненный заказ в оценке MC (0 = выключить). */
let bidBonus = envNumber('STRATEGY_BID_BONUS', 60);
export function setBidBonus(v: number): void {
  bidBonus = v;
}
/** Сколько сэмплов и кандидатов сноса оценивать Монте-Карло. */
let discardSamples = envNumber('STRATEGY_DISCARD_SAMPLES', 8);
let discardCandidates = envNumber('STRATEGY_DISCARD_CANDIDATES', 8);
export function setDiscardOptions(samples: number, candidates: number): void {
  discardSamples = samples;
  discardCandidates = candidates;
}

const SUITS: Suit[] = ['hearts', 'diamonds', 'clubs', 'spades'];

// Старшинство внутри масти: 9 < J < Q < K < 10 < A
const RANK_ORDER: Record<string, number> = {
  '9': 0,
  'J': 1,
  'Q': 2,
  'K': 3,
  '10': 4,
  'A': 5,
};

/** Невиданные карты, разложенные по мастям (счёт карт). */
function unseenBySuit(state: GameState, viewerId: string): Record<Suit, Card[]> {
  const result: Record<Suit, Card[]> = {
    hearts: [], diamonds: [], clubs: [], spades: [],
  };
  for (const card of unseenCards(state, viewerId)) {
    result[card.suit].push(card);
  }
  return result;
}

/** Может ли невиданная карта побить给定的 карту (с учётом козыря). */
function canBeBeaten(
  card: Card,
  unseen: Record<Suit, Card[]>,
  trumpSuit: Suit | null
): boolean {
  if (trumpSuit && card.suit !== trumpSuit && unseen[trumpSuit].length > 0) {
    return true; // любой козырь старше некозырной карты
  }
  return unseen[card.suit].some((c) => rankOrder(c) > rankOrder(card));
}

/** Карта, которую уже никто не перебьёт. */
function isSureWinner(
  card: Card,
  unseen: Record<Suit, Card[]>,
  trumpSuit: Suit | null
): boolean {
  return !canBeBeaten(card, unseen, trumpSuit);
}

// «Сила» карты для оценки руки и выбора сброса.
const CARD_POWER: Record<string, number> = {
  '9': 0.5,
  'J': 2,
  'Q': 3,
  'K': 5,
  '10': 9,
  'A': 11,
};

export function cardPower(card: Card, trumpSuit: Suit | null): number {
  const base = CARD_POWER[card.rank] ?? 0;
  const trumpBonus = trumpSuit && card.suit === trumpSuit ? 4 : 0;
  return base + trumpBonus;
}

/** Браки (K+Q одной масти) в руке. */
export function marriagesInHand(hand: Card[]): Suit[] {
  return SUITS.filter((suit) => {
    const cards = hand.filter((c) => c.suit === suit);
    return cards.some((c) => c.rank === 'K') && cards.some((c) => c.rank === 'Q');
  });
}

/** Сумма очков за все браки в руке. */
export function marriagePointsOf(hand: Card[]): number {
  return marriagesInHand(hand).reduce((sum, suit) => sum + getMarriagePoints(suit), 0);
}

/**
 * Оценка «потенциала» руки в очках: сила карт + ожидаемые браки + прикуп.
 * Используется для решения, торговаться ли дальше.
 */
export function estimateHandPower(
  hand: Card[],
  trumpSuit: Suit | null,
  aceMarriage: string = 'off'
): number {
  const own = hand.reduce((sum, card) => sum + cardPower(card, trumpSuit), 0);
  const marriages = marriagePointsOf(hand) * 0.8;
  // Четыре туза дают 200 по правилу тузового марьяжа.
  const aces = hand.filter((c) => c.rank === 'A').length;
  const aceBonus = aceMarriage !== 'off' && aces === 4 ? 200 : 0;
  const talonGain = 12; // прикуп: +3 карты и снос двух слабых
  return own + marriages + aceBonus + talonGain;
}

/**
 * Сколько ставить. null = пас.
 * Ставим только если потенциал руки покрывает следующую ставку
 * и она не выходит за предел 120 + браки.
 */
export function chooseBid(
  state: GameState,
  player: PlayerState,
  samples: number = bidSamples
): number | null {
  const step = state.rules.biddingStep || 5;
  const aceBonus = state.rules.aceMarriage !== 'off' &&
    player.hand.filter((c) => c.rank === 'A').length === 4
    ? 200
    : 0;
  const maxByMarriage = state.rules.limitBidToMarriages
    ? 120 + marriagePointsOf(player.hand) + aceBonus
    : 200;

  // При счёте −120 и ниже движок разрешает только тёмную ставку ровно 100
  // и только когда ставка ещё не сделана. Пасовать сразу — ошибка: игрок
  // навсегда застревает в пасе и не может выбраться из минуса.
  if (player.score <= -120) {
    if (state.bid !== 0) return null;
    const darkPower = estimateHandPower(
      player.hand, state.trumpSuit, state.rules.aceMarriage
    );
    return darkPower >= 100 - bidMargin ? 100 : null;
  }

  // Учитываем риск третьего болта: следующий «нулевой» раунд (или провал
  // заказа с нулём очков) даст третий болт и штраф. На золотом кону болт
  // считается за два.
  const rules = state.rules ?? {};
  const onBarrel = rules.barrelEnabled === true && player.isOnBarrel === true;
  const boltIncrement = state.goldenKon ? 2 : 1;
  const thirdBoltRisk =
    (rules.boltAfter3Zeros ?? 'any') !== 'none' &&
    (player.bolts ?? 0) + boltIncrement >= 3;
  const effectiveMargin =
    (onBarrel ? 0 : bidMargin) + (thirdBoltRisk ? BOLT_RISK_MARGIN : 0);
  // На бочке пас всё равно ведёт к скату через три раунда, поэтому
  // рискуем: заметно снижаем требуемую уверенность.
  const effectiveConfidence = onBarrel
    ? Math.max(0.25, bidConfidence - 0.3)
    : Math.min(
        0.95,
        bidConfidence + (thirdBoltRisk ? BOLT_RISK_CONFIDENCE : 0)
      );

  const next = state.bid === 0 ? 100 : state.bid + step;
  if (next > maxByMarriage) return null;

  // На бочке для победы нужен свой заказ, дающий score + bid >= winScore
  // (и не меньше barrelJumpMin). Ставки ниже цели только впустую тратят
  // попытку, поэтому либо целимся в победный заказ, либо пасуем.
  let minBid = next;
  if (onBarrel) {
    const winScore = rules.winScore ?? 1000;
    const jumpMin = rules.barrelJumpMin ?? 120;
    const targetBid = Math.max(
      100,
      Math.ceil((winScore - player.score) / step) * step,
      Math.ceil(jumpMin / step) * step
    );
    minBid = Math.max(next, targetBid);
  }
  if (minBid > maxByMarriage) return null;

  // Верхняя оценка силы руки — быстрый отсев совсем слабых рук.
  const power = estimateHandPower(
    player.hand, state.trumpSuit, state.rules?.aceMarriage
  );
  if (!onBarrel && minBid > power - effectiveMargin) return null;

  if (samples > 0) {
    // Проверяем ставки от максимальной к минимальной: берём самую
    // высокую, которую рука реально выполняет с нужной вероятностью.
    const candidates: number[] = [];
    for (let b = minBid; b <= maxByMarriage; b += step) candidates.push(b);

    const discard = (hand: Card[]) => chooseDiscard(hand, null, 2);

    for (let i = candidates.length - 1; i >= 0; i--) {
      const bid = candidates[i];
      if (!onBarrel && bid > power - effectiveMargin) continue;
      const chance = estimateBidMakeChance(state, player, bid, discard, {
        samples,
        policy: heuristicCard,
        beforeCard: rolloutBeforeCard,
      });
      if (chance >= effectiveConfidence) return bid;
    }
    return null;
  }

  // Эвристический запасной путь (без симуляции).
  if (!onBarrel && minBid > power) return null;
  let raiseTo = minBid;
  if (onBarrel) return minBid;
  while (raiseTo + step <= power - effectiveMargin && raiseTo + step <= maxByMarriage) {
    raiseTo += step;
  }
  return raiseTo;
}

/**
 * Финальный заказ после прикупа и сноса: держим ставку аукциона как минимум,
 * а при сильной руке поднимаем в пределах лимита торгов.
 */
export function chooseFinalBid(state: GameState, player: PlayerState): number {
  const base = Math.max(state.bid, 100);
  const step = state.rules.biddingStep || 5;
  const aceBonus = state.rules.aceMarriage !== 'off' &&
    player.hand.filter((c) => c.rank === 'A').length === 4
    ? 200
    : 0;
  const maxByLimit = Math.min(
    state.rules.limitBidToMarriages
      ? 120 + marriagePointsOf(player.hand) + aceBonus
      : 200,
    620
  );
  // Ставка уже выше лимита по руке — не понижаем.
  if (base >= maxByLimit) return base;

  // Синтетические состояния движка (например, в юнит-тестах без раздачи)
  // не содержат рук соперников — там оставляем старую статическую оценку.
  const hasOpponentHands = state.players.every(
    (p) => p.id === player.id || p.hand.length > 0
  );
  if (!hasOpponentHands) {
    const power =
      estimateHandPower(player.hand, state.trumpSuit, state.rules?.aceMarriage) - 12;
    let raiseTo = base;
    while (raiseTo + step <= maxByLimit && raiseTo + step <= power - bidMargin) {
      raiseTo += step;
    }
    return raiseTo;
  }

  // После прикупа рука уже известна (8 карт). В отличие от старой
  // статической оценки, Монте-Карло реально разыгрывает раунд и видит,
  // что второй брак может не разыграться после потери захода.
  const samples = sampleHands(state, player.id, bidSamples);
  const candidates: number[] = [];
  for (let candidate = base + step; candidate <= maxByLimit; candidate += step) {
    candidates.push(candidate);
  }
  if (!candidates.length || !samples.length) return base;

  let lo = 0;
  let hi = candidates.length - 1;
  let best = base;
  while (lo <= hi) {
    const mid = Math.floor((lo + hi) / 2);
    const candidate = candidates[mid];
    const chance = estimateFinalBidMakeChanceWithSamples(
      state,
      player,
      candidate,
      samples,
      { policy: heuristicCard, beforeCard: rolloutBeforeCard }
    );
    if (chance >= bidConfidence) {
      best = candidate;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  return best;
}

/**
 * Пора ли заказчику расписаться (write-off) вместо игры заказа.
 *
 * Доступность повторяет движок: роспись включена правилом, игрок — заказчик,
 * фаза GIVE_CARDS или DECLARE_FINAL_BID, лимит росписей не превышен
 * (на золотом кону одна роспись идёт в счёт как две и доступна только один
 * раз за цикл).
 *
 * Сила руки оценивается без прикупа: в GIVE_CARDS из 10 карт сначала
 * убираются две карты предполагаемого сноса chooseDiscard, в
 * DECLARE_FINAL_BID рука уже 8 карт. Роспись берём только на явно
 * безнадёжных руках (сила меньше 80% заказа), а при риске третьего болта
 * или на бочке — уже когда рука не покрывает заказ. Штрафную (лимитную)
 * роспись берём только на совсем безнадёжной руке либо при риске болта,
 * чтобы не тратить росписи на средние руки.
 */
export function chooseWriteOff(state: GameState, player: PlayerState): boolean {
  const rules = state?.rules;
  if (!rules || rules.writeOffEnabled !== true) return false;
  if (state.phase !== GamePhase.GIVE_CARDS && state.phase !== GamePhase.DECLARE_FINAL_BID) {
    return false;
  }
  if (!player || player.id !== state.bidderId) return false;

  const limit = rules.writeOffLimit ?? 0;
  const used = player.writeOffs ?? 0;
  const increment = state.goldenKon ? 2 : 1;
  if (limit > 0 && used + increment > limit) return false;
  if (state.goldenKon && (player.goldenKonWriteOffs ?? 0) >= 1) return false;

  const hand = player.hand ?? [];
  let hand8 = hand;
  if (state.phase === GamePhase.GIVE_CARDS) {
    const discard = chooseDiscard(hand, state.trumpSuit ?? null, 2);
    hand8 = hand.filter((card) => !discard.includes(card));
  }

  // Прикуп уже получен — не добавляем talonGain (+12) из estimateHandPower.
  const power =
    estimateHandPower(hand8, state.trumpSuit ?? null, rules.aceMarriage ?? 'off') - 12;
  const bid = Math.max(0, state.bid ?? 0);
  if (bid <= 0) return false;

  // Явно не по силам / совсем безнадёжно.
  const hopeless = power < bid * 0.8;
  const utterlyHopeless = power < bid * 0.6;

  const multiplier = state.goldenKon ? (rules.goldenKonMultiplier ?? 2) : 1;
  const finalWriteOff = limit > 0 && used + increment >= limit;
  const penalty = finalWriteOff ? (rules.writeOffThirdPenalty ?? 0) * multiplier : 0;

  const boltIncrement = state.goldenKon ? 2 : 1;
  const thirdBoltRisk =
    (rules.boltAfter3Zeros ?? 'any') !== 'none' &&
    (player.bolts ?? 0) + boltIncrement >= 3;
  const onBarrel = rules.barrelEnabled === true && player.isOnBarrel === true;

  if (onBarrel) {
    // Провал на бочке сразу скатывает; роспись без штрафа сохраняет попытку.
    // Штрафная роспись тоже скатывает, но не даёт болт.
    if (penalty > 0) return utterlyHopeless || (thirdBoltRisk && power < bid);
    return hopeless || (thirdBoltRisk && power < bid);
  }

  if (penalty > 0) {
    if (rules.writeOffBidderPays === false) {
      return hopeless || (thirdBoltRisk && power < bid);
    }
    if (thirdBoltRisk) return power < bid;
    return utterlyHopeless;
  }

  if (thirdBoltRisk) return power < bid;
  return hopeless;
}

/** Оценка оставшейся руки после сноса: карты, браки, длина сильных мастей. */
function discardHandScore(
  remaining: Card[],
  trumpSuit: Suit | null
): number {
  let score = 0;
  for (const card of remaining) score += cardPower(card, trumpSuit);

  for (const suit of marriagesInHand(remaining)) {
    score += getMarriagePoints(suit) * 0.9;
  }

  const aces = remaining.filter((c) => c.rank === 'A').length;
  if (aces === 4) score += 180;

  // Сохраняем длину и верхушки сильных мастей: сносить младшую карту из
  // длинной масти с тузом/десяткой/браком часто хуже, чем из короткой слабой.
  for (const suit of SUITS) {
    const cards = remaining.filter((c) => c.suit === suit);
    if (!cards.length) continue;
    const hasTop = cards.some((c) => c.rank === 'A' || c.rank === '10');
    const hasMarriage =
      cards.some((c) => c.rank === 'K') && cards.some((c) => c.rank === 'Q');
    if ((hasTop || hasMarriage) && cards.length > 1) {
      const anchorWeight = cards.reduce(
        (max, c) => Math.max(max, cardPower(c, trumpSuit)),
        0
      );
      score += (cards.length - 1) * Math.min(3, anchorWeight * 0.25);
    } else if (cards.length >= 3) {
      score += (cards.length - 3) * 0.5;
    }
  }

  return score;
}

/** Какие две карты снести: перебираем пары и сохраняем структуру руки. */
export function chooseDiscard(
  hand: Card[],
  trumpSuit: Suit | null,
  count = 2
): Card[] {
  if (count <= 0) return [];
  if (count === 1) {
    let best = [hand[0]];
    let bestScore = -Infinity;
    for (let i = 0; i < hand.length; i++) {
      const remaining = hand.filter((_, index) => index !== i);
      const score = discardHandScore(remaining, trumpSuit);
      if (score > bestScore) {
        bestScore = score;
        best = [hand[i]];
      }
    }
    return best;
  }
  if (count === 2 && hand.length >= 2) {
    let best: Card[] = [hand[0], hand[1]];
    let bestScore = -Infinity;
    for (let i = 0; i < hand.length; i++) {
      for (let j = i + 1; j < hand.length; j++) {
        const discarded = new Set([hand[i], hand[j]]);
        const remaining = hand.filter((c) => !discarded.has(c));
        const score = discardHandScore(remaining, trumpSuit);
        if (score > bestScore) {
          bestScore = score;
          best = [hand[i], hand[j]];
        }
      }
    }
    return best;
  }

  // Запасной путь для нестандартного количества карт.
  const marriages = marriagesInHand(hand);
  const aceCount = hand.filter((c) => c.rank === 'A').length;
  const scored = hand.map((card) => {
    const isMarriagePiece =
      marriages.includes(card.suit) && (card.rank === 'K' || card.rank === 'Q');
    const isAce = card.rank === 'A' && aceCount >= 4;
    const isTen = card.rank === '10';
    const priority =
      (trumpSuit && card.suit === trumpSuit ? 100 : 0) +
      (isMarriagePiece ? 80 : 0) +
      (isAce ? 70 : 0) +
      (isTen ? 30 : 0) +
      cardPower(card, trumpSuit);
    return { card, priority };
  });
  scored.sort((a, b) => a.priority - b.priority);
  return scored.slice(0, Math.min(count, scored.length)).map((x) => x.card);
}

/**
 * Снос бота в реальной партии: сначала отбираем лучшие по эвристике пары,
 * затем оцениваем их Монте-Карло прокруткой раунда с учётом известной
 * информации (свои карты, прикуп, пустоты, торговля).
 */
export function chooseDiscardForBot(state: GameState, player: PlayerState): Card[] {
  const hand = player.hand;
  if (hand.length <= 2) return hand.slice();
  const totalPairs = (hand.length * (hand.length - 1)) / 2;
  const keepCandidates = Math.max(
    1,
    Math.min(totalPairs, Math.floor(discardCandidates))
  );

  const heuristic: Array<{ cards: Card[]; score: number }> = [];
  for (let i = 0; i < hand.length; i++) {
    for (let j = i + 1; j < hand.length; j++) {
      const discarded = new Set([hand[i], hand[j]]);
      const remaining = hand.filter((c) => !discarded.has(c));
      heuristic.push({
        cards: [hand[i], hand[j]],
        score: discardHandScore(remaining, state.trumpSuit ?? null),
      });
    }
  }
  heuristic.sort((a, b) => b.score - a.score);
  const candidates = heuristic.slice(0, keepCandidates);

  const samples = sampleHands(state, player.id, discardSamples);
  if (!samples.length) return candidates[0].cards;

  const opponents = state.players
    .filter((p) => p.id !== player.id)
    .map((p) => p.id);
  let best = candidates[0].cards;
  let bestValue = -Infinity;

  for (const candidate of candidates) {
    const discarded = new Set(candidate.cards);
    const hand8 = hand.filter((c) => !discarded.has(c));
    let total = 0;
    for (const sampled of samples) {
      const opponentHands: Record<string, Card[]> = {};
      for (const id of opponents) {
        opponentHands[id] = (sampled[id] ?? []).map((c) => ({ ...c }));
      }
      candidate.cards.forEach((card, index) => {
        const target = opponents[index % opponents.length];
        if (target) opponentHands[target].push({ ...card });
      });
      const points = simulatePostTalonBidderPoints(
        state,
        player,
        state.bid,
        hand8,
        opponentHands,
        heuristicCard,
        rolloutBeforeCard
      );
      const contractBonus =
        state.bid > 0 && state.bidderId === player.id
          ? points >= state.bid
            ? bidBonus
            : -bidBonus
          : 0;
      total += points + contractBonus;
    }
    const value = total / samples.length;
    if (value > bestValue) {
      bestValue = value;
      best = candidate.cards;
    }
  }
  return best;
}

/**
 * Объявлять ли брак: только когда ведём взятку, есть право объявления
 * и нет уже объявленного, но ещё не разыгранного брака.
 */
export function chooseMarriage(state: GameState, player: PlayerState): Suit | null {
  if (state.phase !== 'trick_playing') return null;
  if (state.currentTrick.length > 0) return null;
  if (!state.rules.marriageFromFirstTrick && (player.tricksWon ?? 0) === 0) return null;
  if ((player.marriagePoints ?? 0) > 0) return null;

  const suits = marriagesInHand(player.hand);
  if (!suits.length) return null;

  const unseen = cardCounting ? unseenBySuit(state, player.id) : null;

  const threat = (suit: Suit): number => {
    if (!unseen) return 0;
    // Старшие карты этой масти или чужой козырь могут помешать забрать
    // бонус за марьяж — такой брак разыгрываем в первую очередь.
    const beating = unseen[suit].filter((c) => rankOrder(c) > rankOrder({ rank: 'K', suit, value: 4 }));
    const otherTrump = state.trumpSuit && state.trumpSuit !== suit && unseen[state.trumpSuit].length > 0;
    return beating.length + (otherTrump ? 1 : 0);
  };

  suits.sort((a, b) => threat(b) - threat(a) || getMarriagePoints(b) - getMarriagePoints(a));
  return suits[0];
}

function rankOrder(card: Card): number {
  return RANK_ORDER[card.rank] ?? 0;
}

/** Бьёт ли карта текущую лучшую в взятке. */
export function beats(
  candidate: Card,
  current: Card,
  leadSuit: Suit,
  trumpSuit: Suit | null
): boolean {
  const candTrump = !!trumpSuit && candidate.suit === trumpSuit;
  const curTrump = !!trumpSuit && current.suit === trumpSuit;

  if (candTrump !== curTrump) return candTrump;
  if (candTrump && curTrump) return rankOrder(candidate) > rankOrder(current);

  const candLead = candidate.suit === leadSuit;
  const curLead = current.suit === leadSuit;
  if (candLead !== curLead) return candLead;
  if (!candLead) return false;
  return rankOrder(candidate) > rankOrder(current);
}

function bestCardInTrick(trick: CardInTrick[], leadSuit: Suit, trumpSuit: Suit | null): Card {
  let best = trick[0].card;
  for (const entry of trick.slice(1)) {
    if (beats(entry.card, best, leadSuit, trumpSuit)) best = entry.card;
  }
  return best;
}

/**
 * Отсекаем доминируемые выигрывающие карты. Если карта бьёт текущую взятку
 * и в той же масти есть более слабая карта, которая тоже её бьёт, то играть
 * сильную сейчас невыгодно: результат взятки тот же, а сильная карта
 * тратится зря. Работаем только внутри одной масти (без «туз vs козырь»),
 * чтобы не ломать общую стратегию.
 */
function pruneDominatedWinners(
  candidates: Card[],
  trick: CardInTrick[],
  trumpSuit: Suit | null
): Card[] {
  if (!trick.length) return candidates;
  const leadSuit = trick[0].card.suit;
  const best = bestCardInTrick(trick, leadSuit, trumpSuit);
  const winners = candidates.filter((card) => beats(card, best, leadSuit, trumpSuit));
  if (winners.length < 2) return candidates;

  const dominated = winners.filter((card) =>
    winners.some(
      (other) =>
        other !== card &&
        other.suit === card.suit &&
        rankOrder(other) < rankOrder(card)
    )
  );
  if (!dominated.length) return candidates;

  const rest = candidates.filter((card) => !dominated.includes(card));
  return rest.length ? rest : candidates;
}

/** Крупная карта, которую не стоит сбрасывать в проигранную взятку. */
function isBigDumpCard(card: Card): boolean {
  return card.rank === '10' || card.rank === 'A';
}

/** Сколько тузов игрок уже сыграл в этом раунде. */
function acesPlayed(state: GameState, playerId: string): number {
  const all = [...state.tricks.flatMap((t) => t.cards), ...state.currentTrick];
  return all.filter((t: any) => t.playerId === playerId && t.card?.rank === 'A').length;
}

/** На руке тузовый марьяж, который ещё не разыгран. */
function hasAceMarriageInHand(state: GameState, player: PlayerState): boolean {
  const rule = state.rules?.aceMarriage;
  if (!rule || rule === 'off' || player.aceMarriageAwarded) return false;
  return player.hand.filter((c) => c.rank === 'A').length === 4;
}

/** Пора ли разыгрывать тузовый марьяж (не на первой взятке раунда). */
function aceMarriageReady(state: GameState, player: PlayerState): boolean {
  const rule = state.rules?.aceMarriage;
  if (!rule || rule === 'off' || player.aceMarriageAwarded) return false;
  if (!state.rules?.marriageFromFirstTrick && (player.tricksWon ?? 0) === 0) return false;

  const acesInHand = player.hand.filter((c) => c.rank === 'A').length;
  if (rule === 'firstAce200') {
    return acesInHand === 4 && acesPlayed(state, player.id) === 0;
  }
  // fourthAceTrump200: после трёх тузов играем четвёртый.
  return acesInHand > 0 && acesPlayed(state, player.id) >= 3;
}

/**
 * Заход: уверенный забиратор очков.
 * Со счётом карт выбираем карту, которую уже никто не перебьёт;
 * без счёта — туз, затем десятка, затем старшая длинной масти.
 */
function chooseLead(
  state: GameState,
  player: PlayerState,
  valid: Card[],
  trumpSuit: Suit | null
): Card {
  const unseen = cardCounting ? unseenBySuit(state, player.id) : null;

  // Объявленный брак: бонус берём его K/Q, а не другой картой.
  const pending = player.marriagePoints && player.marriageSuit
    ? valid.filter(
        (c) => c.suit === player.marriageSuit && (c.rank === 'K' || c.rank === 'Q')
      )
    : [];
  if (pending.length) {
    return pending.sort((a, b) => (a.rank === 'K' ? 0 : 1) - (b.rank === 'K' ? 0 : 1))[0];
  }

  // Тузовый марьяж — только после первой взятки и когда он реально даст очки.
  if (aceMarriageReady(state, player)) {
    const aces = valid.filter((c) => c.rank === 'A');
    if (aces.length) {
      const trumpAce = aces.find((c) => trumpSuit && c.suit === trumpSuit);
      return trumpAce || aces[0];
    }
  }

  // Первая взятка раунда — особый розыгрыш тузов.
  const isFirstTrickOfRound = state.tricks.length === 0 && state.currentTrick.length === 0;
  if (isFirstTrickOfRound && state.rules?.aceMarriage && state.rules.aceMarriage !== 'off' && !player.aceMarriageAwarded) {
    if (hasAceMarriageInHand(state, player)) {
      // Тузовый марьяж на руке: сначала ведём 10, туза оставляем на потом.
      const tens = valid.filter((c) => c.rank === '10');
      if (tens.length) {
        const nonTrumpTens = tens.filter((c) => !(trumpSuit && c.suit === trumpSuit));
        return (nonTrumpTens.length ? nonTrumpTens : tens)[0];
      }
      const nonAces = valid.filter((c) => c.rank !== 'A');
      if (nonAces.length) {
        const nonTrumpNonAces = nonAces.filter((c) => !(trumpSuit && c.suit === trumpSuit));
        return (nonTrumpNonAces.length ? nonTrumpNonAces : nonAces)[0];
      }
    } else {
      // В обычном случае туз в приоритете над остальной эвристикой.
      const aces = valid.filter((c) => c.rank === 'A');
      if (aces.length) {
        const trumpAce = aces.find((c) => trumpSuit && c.suit === trumpSuit);
        return trumpAce || aces[0];
      }
    }
  }

  const score = (card: Card): number => {
    let value = cardPower(card, trumpSuit);
    if (unseen) {
      if (isSureWinner(card, unseen, trumpSuit)) value += 100;
      else value -= 30;
    }
    return value;
  };

  const best = valid.slice().sort((a, b) => score(b) - score(a))[0];
  return best;
}

/**
 * Какую карту сыграть. Учитывает: заход, необходимость бить взятку,
 * ценность взятки и сохранение козырей.
 */
export function heuristicCard(state: GameState, player: PlayerState): Card | null {
  const trumpSuit = state.trumpSuit;
  const trick = state.currentTrick;
  const valid = getValidCards(player.hand, trick, trumpSuit);
  if (!valid.length) return null;

  // Объявлен брак, но бонус ещё не забран: ведём K или Q этой масти.
  if (!trick.length && (player.marriagePoints ?? 0) > 0 && player.marriageSuit) {
    const bonus = valid
      .filter((c) => c.suit === player.marriageSuit && (c.rank === 'K' || c.rank === 'Q'))
      .sort((a, b) => (a.rank === 'K' ? 0 : 1) - (b.rank === 'K' ? 0 : 1));
    if (bonus.length) return bonus[0];
  }

  if (!trick.length) return chooseLead(state, player, valid, trumpSuit);

  const unseen = cardCounting ? unseenBySuit(state, player.id) : null;

  const leadSuit = trick[0].card.suit;
  const trickPoints = trick.reduce((sum, entry) => sum + entry.card.value, 0);
  const best = bestCardInTrick(trick, leadSuit, trumpSuit);
  const iAmLast = state.players.length - trick.length === 1;

  const winning = valid.filter((card) => beats(card, best, leadSuit, trumpSuit));
  if (winning.length) {
    const cheapest = winning.sort(
      (a, b) =>
        cardPower(a, trumpSuit) - cardPower(b, trumpSuit) ||
        (unseen && isSureWinner(a, unseen, trumpSuit) === isSureWinner(b, unseen, trumpSuit)
          ? 0
          : unseen && isSureWinner(b, unseen, trumpSuit)
            ? 1
            : -1)
    )[0];

    const isTrumpWinner =
      !!trumpSuit && cheapest.suit === trumpSuit && best.suit !== trumpSuit;

    // Брак в руке, но ещё не объявлен: взять взятку нужно, чтобы получить
    // заход (а при первом розыгрыше — ещё и право объявлять брак).
    // Это важнее экономии карты: брак даёт 40–100 очков и меняет козырь.
    const hasUndeclaredMarriage =
      marriagesInHand(player.hand).length > 0 && (player.marriagePoints ?? 0) === 0;
    if (hasUndeclaredMarriage) return cheapest;

    // Я заказчик — очки нужны для выполнения заказа, берём почти всегда.
    const myRoundPoints = state.tricks
      .filter((t) => t.winnerId === player.id)
      .reduce((sum, t) => sum + t.points, 0);
    const isBidder = player.id === state.bidderId;
    const bidNeedsPoints = isBidder && myRoundPoints + trickPoints < state.bid;
    if (bidNeedsPoints && !isTrumpWinner) return cheapest;

    // Взятка с очками или мы замыкаем — берём.
    if (trickPoints >= 10 || iAmLast) return cheapest;

    // Дешёвый перехват (9/J/Q, без траты козыря) — берём, получаем заход.
    const cheapWinner = cardPower(cheapest, trumpSuit) <= 3.2;
    if (!isTrumpWinner && cheapWinner) return cheapest;
  }

  // Не бьёмся: сбрасываем самую слабую некозырную карту,
  // но не рвём брак (K/Q масти, где есть вторая половина).
  const marriageSuits = marriagesInHand(player.hand);
  const isMarriagePiece = (c: Card) =>
    marriageSuits.includes(c.suit) && (c.rank === 'K' || c.rank === 'Q');

  const nonTrump = valid.filter((c) => !(trumpSuit && c.suit === trumpSuit));
  const pool = nonTrump.length ? nonTrump : valid;
  const safe = pool.filter(
    (c) => !isMarriagePiece(c) && !isBigDumpCard(c)
  );
  const dumpPool = safe.length ? safe : pool;
  return dumpPool.sort((a, b) => cardPower(a, trumpSuit) - cardPower(b, trumpSuit))[0];
}

/**
 * Выбор карты: Monte-Carlo по легальным ходам.
 * Для каждого хода прокручиваем раунд (карты соперников раздаём случайно)
 * и берём ход с лучшим средним приростом счёта. При rollouts = 0 —
 * чистая эвристика (быстро, для стенда).
 */
export function chooseCard(
  state: GameState,
  player: PlayerState,
  rollouts: number = defaultRollouts
): Card | null {
  const valid = getValidCards(player.hand, state.currentTrick, state.trumpSuit);
  if (!valid.length) return null;

  if (rollouts <= 0) return heuristicCard(state, player);

  // Бонус брака забираем всегда: симуляция не объявляет браки,
  // поэтому иначе ход K/Q после брака может «не выбраться».
  if (!state.currentTrick.length && (player.marriagePoints ?? 0) > 0 && player.marriageSuit) {
    const bonus = valid.filter(
      (c) => c.suit === player.marriageSuit && (c.rank === 'K' || c.rank === 'Q')
    );
    if (bonus.length) return bonus[0];
  }

  // Первая взятка раунда: если на руке есть туз, решение о розыгрыше тузов
  // (туз или 10 при тузовом марьяже) детерминированное, без MC-шума.
  if (
    state.tricks.length === 0 && state.currentTrick.length === 0 &&
    player.hand.some((c) => c.rank === 'A')
  ) {
    return heuristicCard(state, player);
  }

  const trick = state.currentTrick;

  // Заказчик последним в взятке с очками: если ему ещё нужны очки для
  // заказа, обязан взять взятку минимально сильной выигрывающей картой.
  if (
    player.id === state.bidderId &&
    trick.length > 0 &&
    trick.length === state.players.length - 1
  ) {
    const leadSuit = trick[0].card.suit;
    const trickPoints = trick.reduce((sum, entry) => sum + entry.card.value, 0);
    const myRoundPoints = state.tricks
      .filter((t) => t.winnerId === player.id)
      .reduce((sum, t) => sum + t.points, 0);
    if (trickPoints > 0 && myRoundPoints + trickPoints < state.bid) {
      const bestOnTable = bestCardInTrick(trick, leadSuit, state.trumpSuit);
      const winning = valid
        .filter((card) => beats(card, bestOnTable, leadSuit, state.trumpSuit))
        .sort(
          (a, b) =>
            cardPower(a, state.trumpSuit) - cardPower(b, state.trumpSuit) ||
            rankOrder(a) - rankOrder(b)
        );
      if (winning.length) return winning[0];
    }
  }

  // Не сбрасываем 10/туза в уже проигранную взятку, если есть легальная
  // младшая альтернатива, которая тоже не бьёт (MC-шум иначе выбирает сброс).
  let candidates = valid;
  if (trick.length > 0) {
    const leadSuit = trick[0].card.suit;
    const bestOnTable = bestCardInTrick(trick, leadSuit, state.trumpSuit);
    const isLosing = (card: Card) =>
      !beats(card, bestOnTable, leadSuit, state.trumpSuit);
    const hasSafeLosing = valid.some(
      (card) => isLosing(card) && !isBigDumpCard(card)
    );
    if (hasSafeLosing) {
      candidates = valid.filter((card) => !(isLosing(card) && isBigDumpCard(card)));
    }
  }
  if (!candidates.length) return heuristicCard(state, player);

  // Доминируемые выигрывающие карты не рассматриваем в MC: слабая
  // выигрывающая карта той же масти даёт тот же результат дешевле.
  if (trick.length > 0) {
    candidates = pruneDominatedWinners(candidates, trick, state.trumpSuit);
    if (!candidates.length) return heuristicCard(state, player);
  }

  // Один и тот же набор случайных рук соперников для всех кандидатов:
  // так сравниваем именно ходы, а не везение раздачи.
  const samples = sampleHands(state, player.id, rollouts);

  let best: Card | null = null;
  let bestScore = -Infinity;

  for (const card of candidates) {
    // Заказчику важнее всего выполнить свой заказ — очки соперников
    // вторичны; не-заказчику наоборот важно ещё и мешать заказчику.
    const isBidder = player.id === state.bidderId;
    const weight = isBidder ? 0 : opponentWeight;
    const expected = evaluateCardWithSamples(
      state, player.id, card, samples, heuristicCard, weight, bidBonus,
      rolloutBeforeCard
    );
    // При равной оценке предпочитаем сбросить младшую карту.
    const tieBreak = -cardPower(card, state.trumpSuit) * 0.001;
    if (expected + tieBreak > bestScore) {
      bestScore = expected + tieBreak;
      best = card;
    }
  }

  return best ?? heuristicCard(state, player);
}

/** Удобная обёртка: решение для текущего игрока по фазе. */
export function recommendAction(state: GameState, player: PlayerState): {
  type: 'bid' | 'pass' | 'discard' | 'final_bid' | 'marriage' | 'card' | 'none';
  bid?: number;
  cards?: Card[];
  suit?: Suit;
  card?: Card;
} {
  switch (state.phase) {
    case 'bidding': {
      const bid = chooseBid(state, player);
      return bid === null ? { type: 'pass' } : { type: 'bid', bid };
    }
    case 'give_cards':
      return { type: 'discard', cards: chooseDiscard(player.hand, state.trumpSuit, 2) };
    case 'declare_final_bid':
      return { type: 'final_bid', bid: chooseFinalBid(state, player) };
    case 'trick_playing': {
      const suit = chooseMarriage(state, player);
      if (suit) return { type: 'marriage', suit };
      const card = chooseCard(state, player);
      return card ? { type: 'card', card } : { type: 'none' };
    }
    default:
      return { type: 'none' };
  }
}
