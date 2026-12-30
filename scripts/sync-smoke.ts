/**
 * Локальный smoke-тест синхронизации: клиентский outbox + Worker API + D1.
 *
 * Перед запуском поднимите локальный Worker и примените локальные миграции:
 *   npx wrangler d1 migrations apply card1000_history --local -c worker/wrangler.toml
 *   npx wrangler dev -c worker/wrangler.toml --port 8787
 *   npm run smoke:sync
 *
 * URL API можно переопределить через SYNC_API_URL.
 */
import { setRollouts } from '../src/engine/strategy'
import { createLocalGame } from '../src/local/createGame'
import { runBotTurn } from '../src/local/botTurn'
import type { GameLogEntry, GameState } from '../src/engine/types'
import { DEFAULT_GAME_RULES } from '../src/types/gameRules'
import { buildHistoryEntry } from '../src/local/roundHistory'
import {
  SYNC_ACTIVE_KEY,
  computeLogKey,
  enqueueSnapshot,
  flushOutbox,
  getOrCreatePlayerId,
  getOutboxSummary,
  resetSyncBackoff,
  startOrResumeGame,
} from '../src/local/cloudSync'
import { reconstructFromD1 } from '../src/local/restoreFromHistory'

const API_URL = (process.env.SYNC_API_URL ?? 'http://127.0.0.1:8787').replace(/\/+$/, '')
const MAX_STEPS = Number(process.env.MAX_STEPS ?? 120000)

class MemoryStorage {
  private data = new Map<string, string>()

  get length(): number {
    return this.data.size
  }

  clear(): void {
    this.data.clear()
  }

  getItem(key: string): string | null {
    return this.data.has(key) ? (this.data.get(key) as string) : null
  }

  key(index: number): string | null {
    return Array.from(this.data.keys())[index] ?? null
  }

  removeItem(key: string): void {
    this.data.delete(key)
  }

  setItem(key: string, value: string): void {
    this.data.set(key, String(value))
  }
}

const memoryStorage = new MemoryStorage()
;(globalThis as unknown as { localStorage: MemoryStorage }).localStorage = memoryStorage

let failures = 0

function check(name: string, condition: boolean, detail?: unknown): void {
  if (condition) {
    console.log(`  ok  ${name}`)
  } else {
    failures++
    console.error(`  FAIL ${name}${detail !== undefined ? ` — ${String(detail)}` : ''}`)
  }
}

function uuid(): string {
  return crypto.randomUUID()
}

async function api(
  path: string,
  init?: RequestInit
): Promise<{ status: number; headers: Headers; json: any }> {
  const response = await fetch(`${API_URL}${path}`, init)
  let json: unknown = null
  try {
    json = await response.json()
  } catch {
    json = null
  }
  return { status: response.status, headers: response.headers, json }
}

function syncBody(
  gameId: string,
  playerId: string,
  state: GameState,
  overrides: {
    logs?: unknown[]
    rounds?: unknown[]
    game?: Record<string, unknown>
    player?: Record<string, unknown>
  } = {}
): Record<string, unknown> {
  const entry = buildHistoryEntry(state)
  return {
    player: { id: playerId, nickname: 'SyncSmoke', ...overrides.player },
    game: {
      playerId,
      nickname: 'SyncSmoke',
      rules: state.rules,
      status: state.status,
      startedAt: state.createdAt,
      finishedAt: null,
      updatedAt: Date.now(),
      roundCount: state.roundNumber,
      finalScores: null,
      winnerNickname: null,
      clientVersion: '1.0.0',
      ...overrides.game,
    },
    rounds: overrides.rounds ?? [
      {
        roundNumber: entry.roundNumber,
        scores: entry.scores,
        marks: entry.marks,
        writeOffLimit: entry.writeOffLimit,
        recordedAt: Date.now(),
      },
    ],
    logs: overrides.logs ?? [],
  }
}

async function main(): Promise<void> {
  setRollouts(0)

  console.log('health и CORS')
  const health = await api('/api/health', {
    headers: { Origin: 'https://makscftg.github.io' },
  })
  check('GET /api/health → 200', health.status === 200 && health.json?.ok === true)
  check(
    'CORS для GitHub Pages',
    health.headers.get('access-control-allow-origin') === 'https://makscftg.github.io'
  )
  const preflight = await api('/api/games/' + uuid() + '/sync', {
    method: 'OPTIONS',
    headers: {
      Origin: 'http://localhost:3100',
      'Access-Control-Request-Method': 'POST',
    },
  })
  check('OPTIONS preflight → 204', preflight.status === 204)
  check(
    'CORS localhost:3100',
    preflight.headers.get('access-control-allow-origin') === 'http://localhost:3100'
  )
  const badOrigin = await api('/api/health', {
    headers: { Origin: 'https://evil.example' },
  })
  check('чужой Origin → 403', badOrigin.status === 403)

  console.log('идентификаторы')
  const playerId = getOrCreatePlayerId()
  check('playerId — UUID', /^[0-9a-f-]{36}$/i.test(playerId))
  check('playerId стабилен', getOrCreatePlayerId() === playerId)
  const idA = startOrResumeGame(false)
  check('новый gameId — UUID', /^[0-9a-f-]{36}$/i.test(idA))
  check('resume сохраняет gameId', startOrResumeGame(true) === idA)
  const idB = startOrResumeGame(false)
  check('новая партия получает новый gameId', idA !== idB)

  console.log('старт партии')
  const gameId = startOrResumeGame(false)
  const state0 = createLocalGame(
    { nickname: 'SyncSmoke', rules: { ...DEFAULT_GAME_RULES } },
    { allBots: true }
  )
  const meId = 'bot_0'
  let seenLogCount = 0

  const enqueueState = (state: GameState, extra?: { scoreHistory?: any[] }): void => {
    const logs = state.logs
    let logSlice: GameLogEntry[]
    if (seenLogCount === 0) {
      logSlice = logs.slice(-200)
    } else if (logs.length > seenLogCount) {
      logSlice = logs.slice(Math.max(0, seenLogCount - 20))
    } else if (logs.length < seenLogCount) {
      logSlice = logs.slice(-200)
    } else {
      logSlice = []
    }
    seenLogCount = logs.length
    enqueueSnapshot({
      gameId,
      state,
      meId,
      nickname: 'SyncSmoke',
      scoreHistory: extra?.scoreHistory,
      logEntries: logSlice,
    })
  }

  enqueueState(state0)
  const initialFlush = await flushOutbox(API_URL)
  check('первый flush успешен', initialFlush.ok && initialFlush.sentGames >= 1, initialFlush)
  check('outbox пуст после flush', getOutboxSummary().pendingGames === 0, getOutboxSummary())

  const game1 = await api(`/api/games/${gameId}?playerId=${playerId}`)
  check('GET /api/games/:id → 200', game1.status === 200 && game1.json?.ok === true)
  check('старт: статус сохранён', game1.json?.game?.status === state0.status, game1.json?.game?.status)
  check('старт: roundCount = 1', game1.json?.game?.roundCount === 1, game1.json?.game?.roundCount)
  check('старт: есть раунд 1', game1.json?.rounds?.length >= 1, game1.json?.rounds?.length)
  check('старт: есть логи', game1.json?.logsTotal > 0, game1.json?.logsTotal)
  check(
    'старт: снапшот сохранён в D1',
    game1.json?.snapshot?.state?.roundNumber === state0.roundNumber &&
      game1.json?.snapshot?.config?.nickname === 'SyncSmoke' &&
      game1.json?.snapshot?.state?.players?.length === 3,
    game1.json?.snapshot?.state?.phase
  )
  check(
    'старт: в снапшоте есть карты рук',
    Array.isArray(game1.json?.snapshot?.state?.players?.[0]?.hand) &&
      game1.json?.snapshot?.state?.players?.[0]?.hand?.length === 7,
    game1.json?.snapshot?.state?.players?.[0]?.hand?.length
  )

  console.log('идемпотентность логов и раундов')
  const synthetic: GameLogEntry = {
    timestamp: Date.now(),
    playerId: 'you',
    action: 'SMOKE_IDEMPOTENCY',
    description: 'idempotency check',
    data: { n: 1 },
  }
  const syntheticLog = {
    logKey: computeLogKey(synthetic),
    ts: synthetic.timestamp,
    playerId: synthetic.playerId,
    action: synthetic.action,
    description: synthetic.description,
    data: synthetic.data,
  }
  const idemBody = syncBody(gameId, playerId, state0, { logs: [syntheticLog] })
  const firstSync = await api(`/api/games/${gameId}/sync`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(idemBody),
  })
  check('первая вставка лога: savedLogs=1', firstSync.status === 200 && firstSync.json?.savedLogs === 1, firstSync.json)
  const secondSync = await api(`/api/games/${gameId}/sync`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(idemBody),
  })
  check(
    'повторный sync: savedLogs=0, savedRounds>0',
    secondSync.status === 200 &&
      secondSync.json?.savedLogs === 0 &&
      secondSync.json?.savedRounds === 1,
    secondSync.json
  )
  check('log_key детерминирован', computeLogKey(synthetic) === computeLogKey(synthetic))
  check(
    'log_key различается для разных записей',
    computeLogKey(synthetic) !== computeLogKey({ ...synthetic, action: 'OTHER' })
  )

  console.log('несколько раундов')
  let state = state0
  let steps = 0
  let flushes = 0
  while (state.roundNumber < 3 && state.status !== 'finished' && steps < MAX_STEPS) {
    const next = runBotTurn(state)
    if (next === state) throw new Error(`Игра застряла: ${state.phase}`)
    const roundChanged = next.roundNumber !== state.roundNumber
    state = next
    steps++
    enqueueState(state)
    if (roundChanged || state.status === 'finished') {
      const result = await flushOutbox(API_URL)
      if (!result.ok || result.remaining > 0) {
        throw new Error(`Flush после раунда не удался: ${JSON.stringify(result)}`)
      }
      flushes++
    }
  }
  check('сыграно несколько раундов', state.roundNumber >= 3, state.roundNumber)
  check('flush на смене раунда был', flushes >= 2, flushes)
  const game2 = await api(`/api/games/${gameId}?playerId=${playerId}`)
  check(
    'раунды синхронизированы все',
    game2.json?.rounds?.length >= state.roundNumber,
    `${game2.json?.rounds?.length} vs ${state.roundNumber}`
  )
  check(
    'логи приросли',
    game2.json?.logsTotal > game1.json?.logsTotal,
    `${game2.json?.logsTotal} vs ${game1.json?.logsTotal}`
  )
  check(
    'снапшот обновляется вместе с партией',
    game2.json?.snapshot?.state?.roundNumber === state.roundNumber &&
      game2.json?.snapshot?.state?.phase === state.phase,
    `${game2.json?.snapshot?.state?.roundNumber}/${state.roundNumber}`
  )
  const restoredPayload = game2.json as any
  if (restoredPayload?.snapshot?.state?.players) {
    // В smoke человек играет как bot_0; для проверки точного восстановления
    // через SavedGame v3 подменяем id на стандартный HUMAN_ID.
    restoredPayload.snapshot.state.players = restoredPayload.snapshot.state.players.map(
      (player: any) => (player.id === 'bot_0' ? { ...player, id: 'you' } : player)
    )
  }
  const restoredFromCloud = reconstructFromD1(restoredPayload)
  check(
    'снапшот из D1 восстанавливает точное состояние (фаза, руки, счёт)',
    restoredFromCloud.mode === 'snapshot' &&
      restoredFromCloud.savedGame.state.phase === state.phase &&
      restoredFromCloud.savedGame.state.roundNumber === state.roundNumber &&
      JSON.stringify(restoredFromCloud.savedGame.state.players.map((p) => p.hand)) ===
        JSON.stringify(state.players.map((p) => p.hand)) &&
      JSON.stringify(restoredFromCloud.savedGame.state.players.map((p) => p.score)) ===
        JSON.stringify(state.players.map((p) => p.score)),
    restoredFromCloud.mode
  )

  console.log('офлайн-очередь и backoff')
  const logsBeforeOffline = game2.json?.logsTotal ?? 0
  let offlineFetchCalls = 0
  const failingFetch = (async () => {
    offlineFetchCalls++
    throw new Error('offline')
  }) as unknown as typeof fetch

  for (let i = 0; i < 3 && state.status !== 'finished'; i++) {
    const next = runBotTurn(state)
    if (next === state) break
    state = next
    steps++
    enqueueState(state)
  }
  const offlineSummary = getOutboxSummary()
  check(
    'офлайн: в outbox есть неотправленные логи',
    offlineSummary.logs > 0 || offlineSummary.rounds > 0,
    offlineSummary
  )
  check(
    'офлайн: в outbox есть неотправленный снапшот',
    offlineSummary.snapshots > 0,
    offlineSummary
  )
  const offlineResult = await flushOutbox(API_URL, { fetchImpl: failingFetch })
  check('офлайн: flush вернул ошибку без исключения', offlineResult.ok === false, offlineResult)
  check('офлайн: остались pending', offlineResult.remaining > 0, offlineResult)
  check(
    'офлайн: назначен backoff',
    offlineResult.retryAt !== null && offlineResult.retryAt > Date.now() - 1000,
    offlineResult.retryAt
  )
  check('офлайн: был один вызов fetch', offlineFetchCalls === 1, offlineFetchCalls)

  const callsBeforeBackoff = offlineFetchCalls
  const backoffResult = await flushOutbox(API_URL, { fetchImpl: failingFetch })
  check('backoff: повторный вызов не ходит в сеть', offlineFetchCalls === callsBeforeBackoff)
  check('backoff: retryAt возвращён', backoffResult.retryAt !== null && backoffResult.remaining > 0)

  resetSyncBackoff()
  const onlineResult = await flushOutbox(API_URL)
  check('online: очередь успешно отправлена', onlineResult.ok && onlineResult.remaining === 0, onlineResult)
  const game3 = await api(`/api/games/${gameId}?playerId=${playerId}`)
  check(
    'online: логи дошли после офлайна',
    game3.json?.logsTotal > logsBeforeOffline,
    `${game3.json?.logsTotal} vs ${logsBeforeOffline}`
  )
  check('online: outbox пуст', getOutboxSummary().pendingGames === 0, getOutboxSummary())

  console.log('завершение партии')
  while (state.status !== 'finished' && steps < MAX_STEPS) {
    const next = runBotTurn(state)
    if (next === state) throw new Error(`Игра застряла: ${state.phase}`)
    const roundChanged = next.roundNumber !== state.roundNumber
    state = next
    steps++
    enqueueState(state)
    if (roundChanged || state.status === 'finished') {
      const result = await flushOutbox(API_URL)
      if (!result.ok || result.remaining > 0) {
        throw new Error(`Flush при завершении не удался: ${JSON.stringify(result)}`)
      }
    }
  }
  check('партия завершена', state.status === 'finished', `${state.status} за ${steps} шагов`)
  check('активная партия очищена после финала', memoryStorage.getItem(SYNC_ACTIVE_KEY) === null)
  check('outbox очищен после финала', getOutboxSummary().games === 0, getOutboxSummary())

  const finalGame = await api(`/api/games/${gameId}?playerId=${playerId}&logLimit=2`)
  const finalMeta = finalGame.json?.game
  const top = [...state.players].sort((a, b) => b.score - a.score)[0]
  check('финал: status=finished', finalMeta?.status === 'finished', finalMeta?.status)
  check('финал: finishedAt заполнен', typeof finalMeta?.finishedAt === 'number', finalMeta?.finishedAt)
  check(
    'финал: finalScores сохранены',
    finalMeta?.finalScores &&
      Object.keys(finalMeta.finalScores).length === state.players.length,
    finalMeta?.finalScores
  )
  check('финал: winnerNickname совпадает', finalMeta?.winnerNickname === top?.nickname, finalMeta?.winnerNickname)
  check(
    'финал: финальная строка истории в раундах',
    finalGame.json?.rounds?.some((r: any) => r.roundNumber === state.roundNumber + 1),
    finalGame.json?.rounds?.map((r: any) => r.roundNumber)
  )
  check(
    'GET game: пагинация логов работает',
    finalGame.json?.logs?.length <= 2 && finalGame.json?.logsTotal >= finalGame.json?.logs?.length,
    `${finalGame.json?.logs?.length}/${finalGame.json?.logsTotal}`
  )
  check(
    'финал: снапшот сохранён',
    finalGame.json?.snapshot?.state?.status === 'finished',
    finalGame.json?.snapshot?.state?.status
  )

  console.log('история')
  const history = await api(`/api/history?playerId=${playerId}&limit=10`)
  check('GET /api/history → 200', history.status === 200 && history.json?.ok === true)
  check(
    'история содержит партию',
    history.json?.games?.some((g: any) => g.id === gameId),
    history.json?.games?.map((g: any) => g.id)
  )
  check(
    'история: финальный статус и победитель',
    history.json?.games?.find((g: any) => g.id === gameId)?.winnerNickname === top?.nickname
  )
  const historyLimit1 = await api(`/api/history?playerId=${playerId}&limit=1`)
  check('limit=1 ограничивает выдачу', historyLimit1.json?.games?.length <= 1)

  console.log('валидация и ошибки')
  const badJson = await api(`/api/games/${uuid()}/sync`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: '{not json',
  })
  check('битый JSON → 400', badJson.status === 400, badJson.status)
  const badId = await api('/api/games/not-a-uuid/sync', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: '{}',
  })
  check('неверный gameId → 400', badId.status === 400, badId.status)
  const tooLarge = await api(`/api/games/${uuid()}/sync`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ padding: 'x'.repeat(300 * 1024) }),
  })
  check('тело > 256 КБ → 413', tooLarge.status === 413, tooLarge.status)
  const tooManyLogs = await api(`/api/games/${uuid()}/sync`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(
      syncBody(uuid(), playerId, state0, {
        logs: Array.from({ length: 1001 }, (_, i) => ({
          logKey: `k${i}`,
          ts: Date.now(),
          playerId: 'you',
          action: 'X',
          description: 'x',
          data: null,
        })),
      })
    ),
  })
  check('> 1000 логов в батче → 400', tooManyLogs.status === 400, tooManyLogs.json)
  const mismatch = await api(`/api/games/${uuid()}/sync`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(syncBody(uuid(), playerId, state0, { player: { id: uuid() } })),
  })
  check('player.id != game.playerId → 400', mismatch.status === 400, mismatch.json)
  const wrongOwnerBody = syncBody(gameId, uuid(), state0)
  const wrongOwner = await api(`/api/games/${gameId}/sync`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(wrongOwnerBody),
  })
  check('чужой владелец при sync → 409', wrongOwner.status === 409, wrongOwner.status)

  const snapshotBody = (_id: string, pid: string) =>
    JSON.stringify({
      player: { id: pid, nickname: 'SyncSmoke' },
      snapshot: {
        savedAt: Date.now(),
        config: { nickname: 'SyncSmoke', rules: DEFAULT_GAME_RULES },
        state: {
          players: [
            { id: 'you', hand: [] },
            { id: 'bot_1', hand: [] },
            { id: 'bot_2', hand: [] },
          ],
          roundNumber: 1,
          phase: 'bidding',
          rules: {},
        },
        scoreHistory: [],
      },
    })
  const wrongOwnerSnapshot = await api(`/api/games/${gameId}/snapshot`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: snapshotBody(gameId, uuid()),
  })
  check('чужой владелец снапшота → 409', wrongOwnerSnapshot.status === 409, wrongOwnerSnapshot.status)
  const missingSnapshot = await api(`/api/games/${uuid()}/snapshot`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: snapshotBody(uuid(), playerId),
  })
  check('снапшот для несуществующей партии → 404', missingSnapshot.status === 404, missingSnapshot.status)
  const invalidSnapshot = await api(`/api/games/${gameId}/snapshot`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ player: { id: playerId, nickname: 'SyncSmoke' }, snapshot: { state: { players: [] } } }),
  })
  check('битый снапшот → 400', invalidSnapshot.status === 400, invalidSnapshot.status)
  const gameNoPlayer = await api(`/api/games/${gameId}`)
  check('GET game без playerId → 400', gameNoPlayer.status === 400, gameNoPlayer.status)
  const gameWrongPlayer = await api(`/api/games/${gameId}?playerId=${uuid()}`)
  check('GET game чужому игроку → 404', gameWrongPlayer.status === 404, gameWrongPlayer.status)
  const historyBad = await api('/api/history?playerId=nope')
  check('history с плохим playerId → 400', historyBad.status === 400, historyBad.status)
  const historyBadLimit = await api(`/api/history?playerId=${playerId}&limit=0`)
  check('history с limit=0 → 400', historyBadLimit.status === 400, historyBadLimit.status)
  const methodNotAllowed = await api('/api/health', { method: 'POST' })
  check('POST /api/health → 405', methodNotAllowed.status === 405, methodNotAllowed.status)

  console.log('выключенная синхронизация')
  let disabledFetchCalls = 0
  const disabledFetch = (async () => {
    disabledFetchCalls++
    throw new Error('must not be called')
  }) as unknown as typeof fetch
  const disabledResult = await flushOutbox(null, { fetchImpl: disabledFetch })
  check(
    'flushOutbox(null) — no-op без сети',
    disabledResult.ok && disabledResult.sentGames === 0 && disabledFetchCalls === 0
  )

  console.log('')
  console.log(
    `Партия: ${state.roundNumber} раундов, ${steps} шагов, логов в БД: ${finalGame.json?.logsTotal}`
  )
  if (failures > 0) {
    console.error(`Провалено проверок: ${failures}`)
    process.exit(1)
  }
  console.log('Все проверки синхронизации пройдены.')
}

main().catch((error) => {
  console.error('Smoke-тест синхронизации упал:', error)
  process.exit(1)
})
