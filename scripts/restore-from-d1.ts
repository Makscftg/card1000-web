/**
 * Восстановление партии из облачной истории D1 / Worker API.
 *
 * Пример:
 *   npm run restore:d1 -- \
 *     --game-id 9f231648-fa72-4a2a-87b5-68c635ad4676 \
 *     --player-id b7f542e0-f4f6-4f7b-8f01-97a41523eb0b \
 *     --out /tmp/card1000-restore.json
 *
 * Полученный файл импортируется на экране настроек игры кнопкой
 * «Импортировать партию из файла».
 *
 * URL API можно задать через --api-url или SYNC_API_URL; по умолчанию
 * используется задеплоенный Worker card1000-api.
 */
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import { reconstructFromD1, type D1GameResponse } from '../src/local/restoreFromHistory'
import { buildRestoreBundle } from '../src/local/restoreImport'

const DEFAULT_API_URL = 'https://card1000-api.nvtgcbot.workers.dev'

interface Args {
  gameId: string
  playerId: string
  apiUrl: string
  input: string | null
  out: string | null
  logLimit: number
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

  const gameId = values['game-id'] ?? process.env.GAME_ID ?? ''
  const playerId = values['player-id'] ?? process.env.PLAYER_ID ?? ''
  const apiUrl = (
    values['api-url'] ??
    process.env.SYNC_API_URL ??
    DEFAULT_API_URL
  ).replace(/\/+$/, '')
  const input = values.input && values.input !== 'true' ? values.input : null
  const out = values.out && values.out !== 'true' ? values.out : null
  const logLimit = Number(values['log-limit'] ?? 10000)

  if (!input) {
    if (!gameId) throw new Error('Укажите --game-id (или GAME_ID)')
    if (!playerId) throw new Error('Укажите --player-id (или PLAYER_ID)')
  }
  if (!Number.isInteger(logLimit) || logLimit < 1) {
    throw new Error('--log-limit должен быть положительным целым числом')
  }

  return { gameId, playerId, apiUrl, input, out, logLimit }
}

async function loadPayload(args: Args): Promise<D1GameResponse> {
  if (args.input) {
    const text = await readFile(resolve(args.input), 'utf8')
    try {
      return JSON.parse(text) as D1GameResponse
    } catch {
      throw new Error('Файл --input не является корректным JSON')
    }
  }

  const url = new URL(
    `${args.apiUrl}/api/games/${encodeURIComponent(args.gameId)}`
  )
  url.searchParams.set('playerId', args.playerId)
  url.searchParams.set('logLimit', String(Math.min(args.logLimit, 10000)))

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

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2))
  const payload = await loadPayload(args)
  const gameId = args.gameId || payload.game?.id || ''
  const playerId = args.playerId || payload.game?.playerId || ''
  if (!gameId || !playerId) {
    throw new Error('В ответе нет game.id/game.playerId — укажите --game-id и --player-id')
  }
  const result = reconstructFromD1(payload)
  const bundle = buildRestoreBundle(
    result.savedGame,
    { playerId, gameId },
    result.warnings
  )
  const json = JSON.stringify(bundle, null, 2)

  const log = args.out ? console.log : console.error
  log(
    `Восстановление: режим=${result.mode}, раунд=${result.savedGame.state.roundNumber}, ` +
      `игрок=${result.savedGame.config.nickname}`
  )
  const scores = result.savedGame.state.players
    .map((player) => `${player.nickname}: ${player.score}`)
    .join(' · ')
  log(`Счёт: ${scores}`)
  for (const warning of result.warnings) log(`Предупреждение: ${warning}`)

  if (args.out) {
    const outPath = resolve(args.out)
    await mkdir(dirname(outPath), { recursive: true })
    await writeFile(outPath, json, 'utf8')
    console.log(`Файл восстановления сохранён: ${outPath}`)
    console.log(
      'Откройте игру → «Импортировать партию из файла» → выберите этот файл → «Продолжить».'
    )
  } else {
    process.stdout.write(json)
  }
}

main().catch((error) => {
  console.error('Не удалось восстановить партию:', error instanceof Error ? error.message : error)
  process.exit(1)
})
