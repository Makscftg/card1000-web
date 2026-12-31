/**
 * Monte-Carlo симуляция розыгрыша для стратегии.
 *
 * Идея: не зная карт соперников, раздаём их случайно (из невиданных карт),
 * доигрываем раунд простой эвристикой и смотрим, сколько очков получим
 * с каждым из возможных ходов. Выбираем ход с лучшим средним результатом.
 *
 * Никакие данные о реальных руках соперников не используются:
 * невиданные карты = полная колода минус моя рука и сыгранные карты.
 */
import { Trick, Card, CardInTrick, GameState, PlayerState, Suit } from './types';
import { playCard, clearReplayEvents } from './game-engine';

export type CardPolicy = (state: GameState, player: PlayerState) => Card | null;

/** Действие перед ходом (например, объявление брака). Возвращает новое состояние. */
export type BeforeCardHook = (state: GameState, player: PlayerState) => GameState;

/** Пустой хук по умолчанию. */
export const NO_BEFORE_CARD: BeforeCardHook = (state) => state;

export interface SimOptions {
  rollouts?: number;
  policy: CardPolicy;
  rng?: () => number;
  /** Насколько учитывать очки соперников (0 — только свои). */
  opponentWeight?: number;
  /** Бонус за выполненный заказ / штраф за провал (для заказчика). */
  bidBonus?: number;
  /** Действие перед ходом (объявление брака). */
  beforeCard?: BeforeCardHook;
}

let simCounter = 0;

// Отдельный быстрый ГПСЧ для выборки карт симуляции.
// Важно: не трогаем Math.random — иначе симуляция «съедает»
// случайность раздачи и партии становятся невоспроизводимыми.
let simSeed = 0x9e3779b9 >>> 0;
function simRandom(): number {
  simSeed ^= simSeed << 13;
  simSeed ^= simSeed >>> 17;
  simSeed ^= simSeed << 5;
  return (simSeed >>> 0) / 4294967296;
}

const FULL_DECK: Card[] = (() => {
  const suits: Suit[] = ['hearts', 'diamonds', 'clubs', 'spades'];
  const ranks: Array<[Card['rank'], number]> = [
    ['9', 0], ['J', 2], ['Q', 3], ['K', 4], ['10', 10], ['A', 11],
  ];
  const deck: Card[] = [];
  for (const suit of suits) {
    for (const [rank, value] of ranks) {
      deck.push({ suit, rank, value });
    }
  }
  return deck;
})();

function cardKey(card: Card): string {
  return `${card.rank}${card.suit}`;
}

/** Карты, которые игрок ещё не видел (колода минус своя рука и сыгранное). */
export function unseenCards(state: GameState, viewerId: string): Card[] {
  const known = new Set<string>();
  const viewer = state.players.find((p) => p.id === viewerId);
  viewer?.hand.forEach((c) => known.add(cardKey(c)));
  state.currentTrick.forEach((t) => known.add(cardKey(t.card)));
  for (const trick of state.tricks) {
    trick.cards.forEach((t) => known.add(cardKey(t.card)));
  }
  return FULL_DECK.filter((c) => !known.has(cardKey(c)));
}

function shuffle<T>(list: T[], rng: () => number): T[] {
  const arr = list.slice();
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

/** Известная информация текущего раунда, которую можно использовать при раздаче. */
interface KnownInfo {
  /** Карты, отданные заказчиком конкретным соперникам (GIVE_CARDS). */
  fixed: Map<string, Card[]>;
  /** Масти, в которых соперник уже показал пустоту. */
  voids: Map<string, Set<Suit>>;
  /** Мягкий намёк из торговли текущего раунда. */
  bidHints: Map<string, 'bid' | 'pass'>;
  /** Показанные всем карты прикупа, которые ещё не сыграны и не в моей руке. */
  talonKnown: Card[];
}

/** Сколько попыток раздачи делать, чтобы удовлетворить пустоты. */
const VOID_DEAL_ATTEMPTS = 4;
/** Сколько кандидатов раздачи оценивать с учётом торговли. */
const BID_SAMPLE_ATTEMPTS = 3;

/** Начало текущего раунда в журнале: после последней раздачи. */
function currentRoundLogStart(state: GameState): number {
  for (let i = state.logs.length - 1; i >= 0; i--) {
    if (state.logs[i].action === 'DEAL_CARDS') return i + 1;
  }
  return 0;
}

/** Собираем известные сбросы, пустоты и торговые подсказки текущего раунда. */
function collectKnownInfo(
  state: GameState,
  viewerId: string,
  unseenKeys: Set<string>
): KnownInfo {
  const fixed = new Map<string, Card[]>();
  const voids = new Map<string, Set<Suit>>();
  const bids = new Map<string, number>();
  const passed = new Set<string>();
  const talonKnown: Card[] = [];

  const opponentIds = new Set(
    state.players.filter((p) => p.id !== viewerId).map((p) => p.id)
  );

  const markVoid = (cards: CardInTrick[]): void => {
    if (cards.length < 2) return;
    const leadSuit = cards[0].card.suit;
    for (const entry of cards.slice(1)) {
      if (entry.card.suit === leadSuit) continue;
      if (!opponentIds.has(entry.playerId)) continue;
      const set = voids.get(entry.playerId) ?? new Set<Suit>();
      set.add(leadSuit);
      voids.set(entry.playerId, set);
    }
  };
  state.tricks.forEach((trick) => markVoid(trick.cards));
  markVoid(state.currentTrick);

  const start = currentRoundLogStart(state);
  for (let i = start; i < state.logs.length; i++) {
    const entry = state.logs[i];
    if (entry.action === 'GIVE_CARDS') {
      // Снос закрытый: карты и адресаты известны только тому, кто сносил.
      if (entry.playerId !== viewerId) continue;
      const data = entry.data as { cards?: Card[]; targetPlayerIds?: string[] };
      const cards = data?.cards ?? [];
      const targets = data?.targetPlayerIds ?? [];
      cards.forEach((card, index) => {
        const targetId = targets[index];
        if (!targetId || !opponentIds.has(targetId)) return;
        // Сыгранные/уже известные карты в пул невиданных не входят.
        if (!unseenKeys.has(cardKey(card))) return;
        const list = fixed.get(targetId) ?? [];
        if (!list.some((c) => cardKey(c) === cardKey(card))) {
          list.push({ ...card });
          fixed.set(targetId, list);
        }
      });
    } else if (entry.action === 'BID') {
      const data = entry.data as { amount?: number; implicit?: boolean };
      // Неявная ставка раздающего (dealerOpensAt100) не говорит о силе руки.
      if (data?.implicit) continue;
      if (entry.playerId && opponentIds.has(entry.playerId)) {
        bids.set(
          entry.playerId,
          Math.max(bids.get(entry.playerId) ?? 0, data?.amount ?? 0)
        );
      }
    } else if (entry.action === 'PASS' && entry.playerId && opponentIds.has(entry.playerId)) {
      passed.add(entry.playerId);
    }
  }

  const bidHints = new Map<string, 'bid' | 'pass'>();
  for (const id of bids.keys()) bidHints.set(id, 'bid');
  for (const id of passed) {
    if (!bidHints.has(id)) bidHints.set(id, 'pass');
  }

  // Если прикуп открыт всем, не-заказчик помнит три карты прикупа, но не
  // знает, какие из них заказчик оставил, а какие сбросил соперникам.
  const showTalonToAll = state.rules?.showTalonToAll !== false;
  if (
    showTalonToAll &&
    state.bidderId &&
    state.bidderId !== viewerId
  ) {
    const shown =
      state.phase === 'talon_open'
        ? state.talon
        : state.talonCards;
    for (const card of shown ?? []) {
      if (unseenKeys.has(cardKey(card))) talonKnown.push({ ...card });
    }
  }

  return { fixed, voids, bidHints, talonKnown };
}

// Грубая сила карты для торговой эвристики (без козыря).
const HINT_CARD_POWER: Record<string, number> = {
  '9': 0.5,
  J: 2,
  Q: 3,
  K: 5,
  '10': 9,
  A: 11,
};

function hintHandPower(hand: Card[]): number {
  return hand.reduce((sum, card) => sum + (HINT_CARD_POWER[card.rank] ?? 0), 0);
}

/**
 * Мягкая оценка соответствия раздачи торговле: активный заказчик обычно
 * сильнее среднего, пасовавший — слабее. Возвращает штраф (0 — идеально),
 * поэтому ограничение никогда не делает сэмпл «невалидным».
 */
function biddingPenalty(
  hands: Record<string, Card[]>,
  hints: Map<string, 'bid' | 'pass'>
): number {
  if (!hints.size) return 0;
  let totalPower = 0;
  let totalCards = 0;
  for (const cards of Object.values(hands)) {
    totalPower += hintHandPower(cards);
    totalCards += cards.length;
  }
  if (!totalCards) return 0;
  const averagePerCard = totalPower / totalCards;
  // Небольшой зазор, чтобы предпочтение было заметным, но не жёстким.
  const margin = 3;

  let penalty = 0;
  for (const [id, cards] of Object.entries(hands)) {
    const hint = hints.get(id);
    if (!hint) continue;
    const deviation = hintHandPower(cards) - averagePerCard * cards.length;
    if (hint === 'bid') penalty += Math.max(0, margin - deviation);
    else penalty += Math.max(0, deviation + margin);
  }
  return penalty;
}

/**
 * Раздаём пул по рукам соперников. Известные карты (fixed) размещаются
 * фиксированно, остальные — случайно; при respectVoids не даём игроку
 * карты масти, в которой он уже показал пустоту. null — не удалось.
 */
function dealHands(
  state: GameState,
  viewerId: string,
  pool: Card[],
  fixed: Map<string, Card[]>,
  voids: Map<string, Set<Suit>>,
  rng: () => number,
  respectVoids: boolean,
  talonKnown: Card[] = []
): Record<string, Card[]> | null {
  const opponents = state.players.filter((p) => p.id !== viewerId);
  const hands: Record<string, Card[]> = {};
  const need: Record<string, number> = {};
  const preassigned = new Set<string>();

  for (const player of opponents) {
    const known = fixed.get(player.id) ?? [];
    hands[player.id] = known.map((c) => ({ ...c }));
    need[player.id] = Math.max(0, player.hand.length - known.length);
  }

  // Карты показанного прикупа не могут оказаться у произвольного игрока:
  // заказчик мог оставить их у себя либо сбросить кому-то из соперников.
  // Для наблюдателя-не заказчика фиксируем их за заказчиком, но разрешаем
  // до одной карты прикупа уйти другому сопернику (снос — по одной карте).
  const bidderId = state.bidderId;
  const bidder = bidderId ? opponents.find((p) => p.id === bidderId) : undefined;
  if (bidderId && bidderId !== viewerId && bidder) {
    const poolKeys = new Set(pool.map(cardKey));
    const knownTalon = shuffle(
      talonKnown.filter((c) => poolKeys.has(cardKey(c))),
      rng
    );
    if (knownTalon.length) {
      const otherOpponents = opponents.filter((p) => p.id !== bidderId);
      let remainingTalon = knownTalon;
      // Другому сопернику может достаться максимум одна карта сноса.
      for (const other of otherOpponents) {
        if (!remainingTalon.length || need[other.id] <= 0) continue;
        if (rng() < 0.35) {
          const voidSet = respectVoids ? voids.get(other.id) : undefined;
          const index = remainingTalon.findIndex(
            (c) => !voidSet?.has(c.suit)
          );
          if (index === -1) continue;
          const [card] = remainingTalon.splice(index, 1);
          hands[other.id].push({ ...card });
          need[other.id]--;
          preassigned.add(cardKey(card));
        }
      }
      for (const card of remainingTalon) {
        if (need[bidder.id] > 0) {
          hands[bidder.id].push({ ...card });
          need[bidder.id]--;
          preassigned.add(cardKey(card));
        } else {
          // Нет места у заказчика — кладём свободному сопернику.
          const other = otherOpponents.find((p) => need[p.id] > 0);
          if (!other) return null;
          hands[other.id].push({ ...card });
          need[other.id]--;
          preassigned.add(cardKey(card));
        }
      }
    }
  }

  const remaining = shuffle(
    pool.filter((c) => !preassigned.has(cardKey(c))),
    rng
  );
  const consumed = new Array<boolean>(remaining.length).fill(false);

  // Сначала заполняем самых «ограниченных» игроков (много пустот / большая рука).
  const order = opponents.slice().sort((a, b) => {
    const voidsA = respectVoids ? (voids.get(a.id)?.size ?? 0) : 0;
    const voidsB = respectVoids ? (voids.get(b.id)?.size ?? 0) : 0;
    return voidsB - voidsA || need[b.id] - need[a.id];
  });

  for (const player of order) {
    const voidSet = respectVoids ? voids.get(player.id) : undefined;
    let want = need[player.id];
    for (let i = 0; i < remaining.length && want > 0; i++) {
      if (consumed[i]) continue;
      if (voidSet?.has(remaining[i].suit)) continue;
      hands[player.id].push({ ...remaining[i] });
      consumed[i] = true;
      want--;
    }
    if (want > 0) return null;
  }

  return hands;
}

/** Безопасный fallback: обычная случайная раздача без ограничений. */
function dealRandomHands(
  state: GameState,
  viewerId: string,
  pool: Card[],
  fixed: Map<string, Card[]>,
  rng: () => number,
  talonKnown: Card[] = []
): Record<string, Card[]> {
  const hands = dealHands(state, viewerId, pool, fixed, new Map(), rng, false, talonKnown);
  if (hands) return hands;

  // Совсем несовместимое состояние — старая семантика без фиксации.
  const all = shuffle([
    ...pool,
    ...[...fixed.values()].flat(),
  ], rng);
  const result: Record<string, Card[]> = {};
  let offset = 0;
  for (const player of state.players) {
    if (player.id === viewerId) continue;
    const need = player.hand.length;
    result[player.id] = all.slice(offset, offset + need).map((c) => ({ ...c }));
    offset += need;
  }
  return result;
}

/**
 * Сэмплируем N вариантов рук соперников из невиданных карт.
 * Все варианты потом используются для ВСЕХ карт-кандидатов —
 * это снижает шум сравнения (common random numbers).
 *
 * Использует известную информацию текущего раунда, не выходя за пределы
 * «того, что наблюдатель мог видеть»:
 *  - свой снос (GIVE_CARDS), если наблюдатель — заказчик;
 *  - показанный всем прикуп (showTalonToAll) с неопределённым местоположением;
 *  - пустоты, показанные в завершённых и текущей взятках;
 *  - мягкое предпочтение из торговли (BID/PASS), никогда не ломающее сэмпл.
 */
export function sampleHands(
  state: GameState,
  viewerId: string,
  count: number,
  rng: () => number = simRandom
): Array<Record<string, Card[]>> {
  const unseen = unseenCards(state, viewerId);
  const unseenKeys = new Set(unseen.map(cardKey));
  const info = collectKnownInfo(state, viewerId, unseenKeys);

  const fixedKeys = new Set(
    [...info.fixed.values()].flat().map(cardKey)
  );
  const pool = unseen.filter((c) => !fixedKeys.has(cardKey(c)));

  const samples: Array<Record<string, Card[]>> = [];
  for (let n = 0; n < count; n++) {
    const attempts = info.bidHints.size ? BID_SAMPLE_ATTEMPTS : 1;
    let best: Record<string, Card[]> | null = null;
    let bestPenalty = Infinity;

    for (let attempt = 0; attempt < attempts; attempt++) {
      let hands: Record<string, Card[]> | null = null;
      for (let retry = 0; retry < VOID_DEAL_ATTEMPTS && !hands; retry++) {
        hands = dealHands(state, viewerId, pool, info.fixed, info.voids, rng, true, info.talonKnown);
      }
      // Ограничения несовместимы — ослабляем пустоты, сохраняя сбросы.
      if (!hands) {
        hands = dealRandomHands(state, viewerId, pool, info.fixed, rng, info.talonKnown);
      }

      const penalty = biddingPenalty(hands, info.bidHints);
      if (penalty < bestPenalty) {
        bestPenalty = penalty;
        best = hands;
      }
      if (penalty === 0) break;
    }

    samples.push(best ?? dealRandomHands(state, viewerId, pool, info.fixed, rng, info.talonKnown));
  }
  return samples;
}

/** Собираем копию состояния под конкретный сэмпл рук соперников. */
export function buildSimState(
  state: GameState,
  sampled: Record<string, Card[]>
): GameState {
  return {
    ...state,
    id: `sim_${++simCounter}`,
    players: state.players.map((p) => ({
      ...p,
      hand: (sampled[p.id] ?? p.hand).map((c) => ({ ...c })),
      aceMarriagePoints: 0,
      aceMarriageAwarded: false,
    })),
    // Важно: массивы копируем, иначе playCard/finishTrick.push
    // мутирует реальное состояние партии.
    tricks: [...state.tricks],
    currentTrick: state.currentTrick.map((t) => ({ ...t })),
    logs: [],
  };
}

// buildSimState и playAsBidder начинают с пустого журнала.
// После смены раздачи в нём остаётся и последняя взятка.
export function simulationPoints(initial: Trick[], logs: GameState['logs'], id: string): number {
  const points = (t: Trick) => (t.winnerId === id ? t.points : 0)
    + (t.marriageBonusOwnerId === id ? t.marriagePoints || 0 : 0);
  let total = initial.reduce((sum, t) => sum + points(t), 0);
  for (const entry of logs) {
    if (entry.action === 'FINISH_TRICK') total += points((entry.data as { trick: Trick }).trick);
  }
  return total;
}

function playOutRound(
  sim: GameState,
  policy: CardPolicy,
  initial: Trick[],
  viewerId: string,
  beforeCard: BeforeCardHook
): { state: GameState; myPoints: number } {
  let current = sim;
  let guard = 0;
  while (current.phase === 'trick_playing' && guard++ < 32) {
    const player = current.players[current.currentPlayerIndex];
    // Политика может объявить брак перед ходом (ход от этого не заканчивается).
    current = beforeCard(current, player);
    const card = policy(current, player);
    if (!card) break;
    current = playCard(current, player.id, card);
  }
  return { state: current, myPoints: simulationPoints(initial, current.logs, viewerId) };
}

/**
 * Ожидаемый прирост счёта при ходе указанной картой по готовым сэмплам.
 */
export function evaluateCardWithSamples(
  state: GameState,
  viewerId: string,
  card: Card,
  samples: Array<Record<string, Card[]>>,
  policy: CardPolicy,
  opponentWeight: number = 0.5,
  bidBonus: number = 60,
  beforeCard: BeforeCardHook = NO_BEFORE_CARD
): number {
  if (!samples.length) return 0;
  let total = 0;

  for (const sampled of samples) {
      const sim = buildSimState(state, sampled);
      const me = sim.players.find((p) => p.id === viewerId)!;
      const before = me.score;
      const opponentsBefore = new Map(
        sim.players.filter((p) => p.id !== viewerId).map((p) => [p.id, p.score])
      );
      try {
        let next = playCard(sim, viewerId, card);
        const played = playOutRound(next, policy, state.tricks, viewerId, beforeCard);
        next = played.state;
        const mineAfter = next.players.find((p) => p.id === viewerId)?.score ?? before;
        let opponentDelta = 0;
        for (const p of next.players) {
          if (p.id === viewerId) continue;
          opponentDelta += p.score - (opponentsBefore.get(p.id) ?? 0);
        }
        // Игра идёт до 1000: мешать соперникам так же важно, как набирать самому.
        let value = (mineAfter - before) - opponentWeight * opponentDelta;

        // Заказчику важен не «максимум очков», а выполнение заказа.
        // Считаем очки, собранные во взятках за весь раунд (включая уже
        // сыгранные и только что разыгранную).
        if (bidBonus > 0 && state.bidderId === viewerId && state.bid > 0) {
          // played.myPoints уже включает взятки, сыгранные до хода,
          // и все взятки прокрутки — не прибавляем их второй раз.
          const totalRound = played.myPoints;
          value += totalRound >= state.bid ? bidBonus : -bidBonus;
        }

        total += value;
      } catch {
        // Некорректная прокрутка — не учитываем (не должно случаться).
      } finally {
        clearReplayEvents(sim.id);
      }
  }

  return total / samples.length;
}

/**
 * Ожидаемый прирост счёта при ходе указанной картой.
 * Возвращает среднюю дельту по N прокруткам.
 */
export function expectedScoreForCard(
  state: GameState,
  viewerId: string,
  card: Card,
  options: SimOptions
): number {
  const rollouts = Math.max(1, options.rollouts ?? 16);
  const rng = options.rng ?? simRandom;
  const samples = sampleHands(state, viewerId, rollouts, rng);
  return evaluateCardWithSamples(
    state, viewerId, card, samples,
    options.policy,
    options.opponentWeight ?? 0.5,
    options.bidBonus ?? 60,
    options.beforeCard ?? NO_BEFORE_CARD
  );
}
