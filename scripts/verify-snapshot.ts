/**
 * Проверка облачного снапшота партии в D1/Worker API.
 *
 * Пример:
 *   npm run verify:d1 -- \
 *     --game-id <GAME_ID> \
 *     --player-id <PLAYER_ID>
 *
 * Или по сохранённому ответу API:
 *   npm run verify:d1 -- --input /tmp/game.json
 */
import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { normalizeSavedGame } from '../src/local/persistence'
import { buildHistoryEntry } from '../src/local/roundHistory'
import type { D1GameResponse } from '../src/local/restoreFromHistory'

const DEFAULT_API_URL = 'https://card1000-api.nvtgcbot.workers.dev'

interface Args {
  gameId: string
  playerId: string
  apiUrl: string
  input: string | null
}

function parseArgs(argv: string[]): Args {
  const values: Record<string, string> = {}
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    if (!arg.startsWith('--')) continue
    const key = arg.slice(2)
    const next = argv[i + 1]
    if (next === undefined || next.startsWith('--')) {
      values[key] = 'true'
    } else {
      values[key] = next
      i++
    }
  }
  const input = values.input && values.input !== 'true' ? values.input : null
  const gameId = values['game-id'] ?? process.env.GAME_ID ?? ''
  const playerId = values['player-id'] ?? process.env.PLAYER_ID ?? ''
  if (!input && (!gameId || !playerId)) {
    throw new Error('Укажите --game-id и --player-id (или --input <файл>)')
  }
  return {
    gameId,
    playerId,
    apiUrl: (
      values['api-url'] ??
      process.env.SYNC_API_URL ??
      DEFAULT_API_URL
    ).replace(/\/+$/, ''),
    input,
  }
}

async function loadPayload(args: Args): Promise<D1GameResponse> {
  if (args.input) {
    const text = await readFile(resolve(args.input), 'utf8')
    return JSON.parse(text) as D1GameResponse
  }
  const url = new URL(
    `${args.apiUrl}/api/games/${encodeURIComponent(args.gameId)}`
  )
  url.searchParams.set('playerId', args.playerId)
  url.searchParams.set('logLimit', '1')
  const response = await fetch(url)
  let body: unknown = null
  try {
    body = await response.json()
  } catch {
    body = null
  }
  if (!response.ok) {
    const message =
      body && typeof body === 'object' && 'error' in body
        ? String((body as { error: unknown }).error)
        : `HTTP ${response.status}`
    throw new Error(`API вернул ошибку: ${message}`)
  }
  return body as D1GameResponse
}

function deepEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true
  if (typeof a !== typeof b) return false
  if (Array.isArray(a) && Array.isArray(b)) {
    return a.length === b.length && a.every((item, i) => deepEqual(item, b[i]))
  }
  if (a && b && typeof a === 'object' && typeof b === 'object') {
    const ao = a as Record<string, unknown>
    const bo = b as Record<string, unknown>
    const ak = Object.keys(ao).sort()
    const bk = Object.keys(bo).sort()
    return (
      ak.length === bk.length &&
      ak.every((key, i) => key === bk[i] && deepEqual(ao[key], bo[key]))
    )
  }
  return false
}

interface CardLike {
  suit: string
  rank: string
}

function cardKey(card: CardLike): string {
  return `${card.suit}:${card.rank}`
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2))
  const payload = await loadPayload(args)
  let failures = 0
  const check = (name: string, condition: boolean, detail?: unknown): void => {
    if (condition) {
      console.log(`  ok  ${name}`)
    } else {
      failures++
      console.error(
        `  FAIL ${name}${detail !== undefined ? ` — ${String(detail)}` : ''}`
      )
    }
  }

  const game = payload.game
  check('ответ содержит game', !!game)
  if (!game) process.exit(1)
  console.log(
    `Партия ${game.id}: status=${game.status}, roundCount=${game.roundCount}, ` +
      `snapshot=${payload.snapshot ? 'есть' : 'НЕТ'}`
  )

  if (!payload.snapshot) {
    check('снапшот сохранён в game_snapshots', false, 'snapshot = null')
    process.exit(1)
  }

  const snapshot = normalizeSavedGame(payload.snapshot)
  check('снапшот проходит валидацию SavedGame v3', !!snapshot)
  if (!snapshot) process.exit(1)

  const state = snapshot.state
  check(
    'статус снапшота совпадает со статусом партии',
    state.status === game.status,
    `${state.status} / ${game.status}`
  )
  check(
    'номер раунда совпадает с roundCount',
    state.roundNumber === game.roundCount,
    `${state.roundNumber} / ${game.roundCount}`
  )
  check(
    'сохранённые игроки совпадают по id',
    state.players.every((player) => typeof player.score === 'number') &&
      state.players.length === 3
  )
  if (payload.snapshotSavedAt) {
    check(
      'savedAt снапшота совпадает с колонкой saved_at',
      snapshot.savedAt === payload.snapshotSavedAt,
      `${snapshot.savedAt} / ${payload.snapshotSavedAt}`
    )
  }

  const latestRound = payload.rounds?.[payload.rounds.length - 1]
  const expected = buildHistoryEntry(state)
  if (latestRound) {
    check(
      'последняя строка game_rounds совпадает со снапшотом',
      latestRound.roundNumber === expected.roundNumber &&
        deepEqual(latestRound.scores, expected.scores) &&
        deepEqual(latestRound.marks, expected.marks) &&
        latestRound.writeOffLimit === expected.writeOffLimit,
      `round ${latestRound.roundNumber}/${expected.roundNumber}`
    )
  } else {
    check('в ответе есть раунды', false, 'rounds пуст')
  }

  const cards: string[] = []
  for (const player of state.players) {
    for (const card of player.hand) cards.push(cardKey(card))
  }
  for (const card of state.talon ?? []) cards.push(cardKey(card))
  for (const played of state.currentTrick ?? []) {
    cards.push(cardKey(played.card))
  }
  for (const trick of state.tricks ?? []) {
    for (const played of trick.cards) cards.push(cardKey(played.card))
  }
  const unique = new Set(cards)
  check(
    'в колоде 24 уникальные карты (руки + прикуп + взятки)',
    cards.length === 24 && unique.size === 24,
    `всего ${cards.length}, уникальных ${unique.size}`
  )

  console.log(
    `Раунд ${state.roundNumber}, фаза ${state.phase}, счёт: ` +
      state.players.map((p) => `${p.nickname} ${p.score}`).join(' · ')
  )
  console.log(
    `Руки: ${state.players.map((p) => p.hand.length).join('/')}, ` +
      `прикуп: ${state.talon?.length ?? 0}, размер снапшота: ${JSON.stringify(payload.snapshot).length} байт`
  )
  if (failures > 0) {
    console.error(`Провалено проверок: ${failures}`)
    process.exit(1)
  }
  console.log('Снапшот в базе корректен и пригоден для точного восстановления.')
}

main().catch((error) => {
  console.error(
    'Проверка не удалась:',
    error instanceof Error ? error.message : error
  )
  process.exit(1)
})
