import type { D1PreparedStatement, Env } from './types'

const ALLOWED_ORIGINS = new Set([
  'https://makscftg.github.io',
  'http://localhost:3100',
])

const MAX_BODY_BYTES = 256 * 1024
const MAX_ROUNDS_PER_SYNC = 500
const MAX_LOGS_PER_SYNC = 1000
const DB_BATCH_SIZE = 50

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

class HttpError extends Error {
  status: number

  constructor(status: number, message: string) {
    super(message)
    this.status = status
  }
}

type CorsHeaders = Record<string, string>

function makeCorsHeaders(origin: string | null): CorsHeaders {
  const headers: CorsHeaders = {
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
    'Access-Control-Max-Age': '86400',
    Vary: 'Origin',
  }
  if (origin && ALLOWED_ORIGINS.has(origin)) {
    headers['Access-Control-Allow-Origin'] = origin
  }
  return headers
}

function jsonResponse(
  data: unknown,
  status: number,
  cors: CorsHeaders,
  extraHeaders?: Record<string, string>
): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      ...cors,
      ...extraHeaders,
    },
  })
}

function fail(status: number, message: string): never {
  throw new HttpError(status, message)
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function requireRecord(value: unknown, name: string): Record<string, unknown> {
  if (!isRecord(value)) fail(400, `${name} must be an object`)
  return value
}

function requireString(
  value: unknown,
  name: string,
  maxLength: number,
  options: { allowEmpty?: boolean } = {}
): string {
  if (typeof value !== 'string') fail(400, `${name} must be a string`)
  const trimmed = value.trim()
  if (!options.allowEmpty && trimmed.length === 0) {
    fail(400, `${name} must not be empty`)
  }
  if (value.length > maxLength) {
    fail(400, `${name} is too long (max ${maxLength})`)
  }
  return value
}

function optionalString(value: unknown, name: string, maxLength: number): string | null {
  if (value === undefined || value === null || value === '') return null
  return requireString(value, name, maxLength)
}

function requireNumber(
  value: unknown,
  name: string,
  options: { min?: number; max?: number; integer?: boolean } = {}
): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    fail(400, `${name} must be a finite number`)
  }
  if (options.integer && !Number.isInteger(value)) {
    fail(400, `${name} must be an integer`)
  }
  if (options.min !== undefined && value < options.min) {
    fail(400, `${name} must be >= ${options.min}`)
  }
  if (options.max !== undefined && value > options.max) {
    fail(400, `${name} must be <= ${options.max}`)
  }
  return value
}

function optionalNumber(
  value: unknown,
  name: string,
  fallback: number,
  options: { min?: number; max?: number; integer?: boolean } = {}
): number {
  if (value === undefined || value === null) return fallback
  return requireNumber(value, name, options)
}

function requireUuid(value: unknown, name: string): string {
  if (typeof value !== 'string' || !UUID_RE.test(value)) {
    fail(400, `${name} must be a UUID`)
  }
  return value
}

function parseJsonColumn(value: unknown, fallback: unknown): unknown {
  if (typeof value !== 'string') return fallback
  try {
    return JSON.parse(value)
  } catch {
    return fallback
  }
}

async function parseJsonBody(request: Request): Promise<unknown> {
  const contentLength = request.headers.get('Content-Length')
  if (contentLength) {
    const size = Number(contentLength)
    if (Number.isFinite(size) && size > MAX_BODY_BYTES) {
      fail(413, `Request body is too large (max ${MAX_BODY_BYTES} bytes)`)
    }
  }

  const text = await request.text()
  const bytes = new TextEncoder().encode(text).byteLength
  if (bytes > MAX_BODY_BYTES) {
    fail(413, `Request body is too large (max ${MAX_BODY_BYTES} bytes)`)
  }
  if (!text.trim()) fail(400, 'Request body is empty')

  try {
    return JSON.parse(text) as unknown
  } catch {
    fail(400, 'Request body must be valid JSON')
  }
}

interface SyncPlayer {
  id: string
  nickname: string
}

interface SyncGame {
  playerId: string
  nickname: string
  rules: Record<string, unknown>
  status: string
  startedAt: number
  finishedAt: number | null
  updatedAt: number
  roundCount: number
  finalScores: unknown
  winnerNickname: string | null
  clientVersion: string
}

interface SyncRound {
  roundNumber: number
  scores: Record<string, unknown>
  marks: Record<string, unknown>
  writeOffLimit: number
  recordedAt: number
}

interface SyncLog {
  logKey: string
  ts: number
  playerId: string | null
  action: string
  description: string
  data: unknown
}

interface SyncPayload {
  player: SyncPlayer
  game: SyncGame
  rounds: SyncRound[]
  logs: SyncLog[]
}

function parseSyncPayload(body: unknown, serverTime: number): SyncPayload {
  const root = requireRecord(body, 'body')
  const playerRaw = requireRecord(root.player, 'player')
  const gameRaw = requireRecord(root.game, 'game')

  const player: SyncPlayer = {
    id: requireUuid(playerRaw.id, 'player.id'),
    nickname: requireString(playerRaw.nickname, 'player.nickname', 100),
  }
  const gamePlayerId = requireUuid(gameRaw.playerId, 'game.playerId')
  if (gamePlayerId !== player.id) {
    fail(400, 'game.playerId must match player.id')
  }

  if (!Array.isArray(gameRaw.rules) && !isRecord(gameRaw.rules)) {
    fail(400, 'game.rules must be an object')
  }
  const finalScoresRaw = gameRaw.finalScores
  if (
    finalScoresRaw !== undefined &&
    finalScoresRaw !== null &&
    !isRecord(finalScoresRaw) &&
    !Array.isArray(finalScoresRaw)
  ) {
    fail(400, 'game.finalScores must be an object, array or null')
  }

  const finalScores = finalScoresRaw === undefined ? null : finalScoresRaw

  const game: SyncGame = {
    playerId: gamePlayerId,
    nickname: requireString(gameRaw.nickname, 'game.nickname', 100),
    rules: gameRaw.rules as Record<string, unknown>,
    status: requireString(gameRaw.status, 'game.status', 32),
    startedAt: requireNumber(gameRaw.startedAt, 'game.startedAt', { min: 0 }),
    finishedAt:
      gameRaw.finishedAt === undefined || gameRaw.finishedAt === null
        ? null
        : requireNumber(gameRaw.finishedAt, 'game.finishedAt', { min: 0 }),
    updatedAt: requireNumber(gameRaw.updatedAt, 'game.updatedAt', { min: 0 }),
    roundCount: requireNumber(gameRaw.roundCount, 'game.roundCount', {
      integer: true,
      min: 0,
    }),
    finalScores,
    winnerNickname: optionalString(gameRaw.winnerNickname, 'game.winnerNickname', 100),
    clientVersion:
      gameRaw.clientVersion === undefined || gameRaw.clientVersion === null
        ? ''
        : requireString(gameRaw.clientVersion, 'game.clientVersion', 64, {
            allowEmpty: true,
          }),
  }

  const roundsRaw = root.rounds === undefined ? [] : root.rounds
  if (!Array.isArray(roundsRaw)) fail(400, 'rounds must be an array')
  if (roundsRaw.length > MAX_ROUNDS_PER_SYNC) {
    fail(400, `Too many rounds in one sync (max ${MAX_ROUNDS_PER_SYNC})`)
  }
  const rounds: SyncRound[] = roundsRaw.map((item, index) => {
    const round = requireRecord(item, `rounds[${index}]`)
    const scores = requireRecord(round.scores, `rounds[${index}].scores`)
    const marks = requireRecord(round.marks, `rounds[${index}].marks`)
    return {
      roundNumber: requireNumber(round.roundNumber, `rounds[${index}].roundNumber`, {
        integer: true,
        min: 0,
      }),
      scores,
      marks,
      writeOffLimit: optionalNumber(
        round.writeOffLimit,
        `rounds[${index}].writeOffLimit`,
        0,
        { integer: true, min: 0 }
      ),
      recordedAt: optionalNumber(round.recordedAt, `rounds[${index}].recordedAt`, serverTime, {
        min: 0,
      }),
    }
  })

  const logsRaw = root.logs === undefined ? [] : root.logs
  if (!Array.isArray(logsRaw)) fail(400, 'logs must be an array')
  if (logsRaw.length > MAX_LOGS_PER_SYNC) {
    fail(400, `Too many logs in one sync (max ${MAX_LOGS_PER_SYNC})`)
  }
  const logs: SyncLog[] = logsRaw.map((item, index) => {
    const log = requireRecord(item, `logs[${index}]`)
    return {
      logKey: requireString(log.logKey, `logs[${index}].logKey`, 128),
      ts: requireNumber(log.ts, `logs[${index}].ts`, { min: 0 }),
      playerId: optionalString(log.playerId, `logs[${index}].playerId`, 100),
      action: requireString(log.action, `logs[${index}].action`, 100),
      description: requireString(log.description, `logs[${index}].description`, 5000, {
        allowEmpty: true,
      }),
      data: log.data === undefined ? null : log.data,
    }
  })

  return { player, game, rounds, logs }
}

async function handleSync(
  request: Request,
  env: Env,
  gameId: string,
  cors: CorsHeaders
): Promise<Response> {
  const serverTime = Date.now()
  const body = await parseJsonBody(request)
  const payload = parseSyncPayload(body, serverTime)
  const { player, game, rounds, logs } = payload

  const existing = await env.DB.prepare(
    'SELECT player_id FROM games WHERE id = ?'
  )
    .bind(gameId)
    .first<{ player_id: string | null }>()

  if (existing && existing.player_id !== player.id) {
    fail(409, 'Game belongs to another player')
  }

  const metaStatements: D1PreparedStatement[] = [
    env.DB.prepare(
      `INSERT INTO players (id, nickname, created_at, last_seen_at)
       VALUES (?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET
         nickname = excluded.nickname,
         last_seen_at = excluded.last_seen_at`
    ).bind(player.id, player.nickname, serverTime, serverTime),
    env.DB.prepare(
      `INSERT INTO games (
         id, player_id, nickname, rules_json, status, started_at, finished_at,
         updated_at, round_count, final_scores_json, winner_nickname, client_version
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET
         nickname = excluded.nickname,
         rules_json = excluded.rules_json,
         status = CASE
           WHEN games.status = 'finished' THEN 'finished'
           ELSE excluded.status
         END,
         started_at = COALESCE(games.started_at, excluded.started_at),
         finished_at = COALESCE(games.finished_at, excluded.finished_at),
         updated_at = MAX(games.updated_at, excluded.updated_at),
         round_count = MAX(COALESCE(games.round_count, 0), excluded.round_count),
         final_scores_json = CASE
           WHEN games.status = 'finished'
             THEN COALESCE(games.final_scores_json, excluded.final_scores_json)
           ELSE excluded.final_scores_json
         END,
         winner_nickname = CASE
           WHEN games.status = 'finished'
             THEN COALESCE(games.winner_nickname, excluded.winner_nickname)
           ELSE excluded.winner_nickname
         END,
         client_version = excluded.client_version`
    ).bind(
      gameId,
      player.id,
      game.nickname,
      JSON.stringify(game.rules),
      game.status,
      game.startedAt,
      game.finishedAt,
      game.updatedAt,
      game.roundCount,
      game.finalScores === null ? null : JSON.stringify(game.finalScores),
      game.winnerNickname,
      game.clientVersion
    ),
  ]

  const roundStatements = rounds.map((round) =>
    env.DB.prepare(
      `INSERT INTO game_rounds (
         game_id, round_number, scores_json, marks_json, write_off_limit, recorded_at
       ) VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT(game_id, round_number) DO UPDATE SET
         scores_json = excluded.scores_json,
         marks_json = excluded.marks_json,
         write_off_limit = excluded.write_off_limit,
         recorded_at = excluded.recorded_at`
    ).bind(
      gameId,
      round.roundNumber,
      JSON.stringify(round.scores),
      JSON.stringify(round.marks),
      round.writeOffLimit,
      round.recordedAt
    )
  )

  const allMetaAndRounds = [...metaStatements, ...roundStatements]
  for (let i = 0; i < allMetaAndRounds.length; i += DB_BATCH_SIZE) {
    const chunk = allMetaAndRounds.slice(i, i + DB_BATCH_SIZE)
    await env.DB.batch(chunk)
  }

  let savedLogs = 0
  const logStatements = logs.map((log) =>
    env.DB.prepare(
      `INSERT OR IGNORE INTO game_logs (
         game_id, log_key, ts, player_id, action, description, data_json, created_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
    ).bind(
      gameId,
      log.logKey,
      log.ts,
      log.playerId,
      log.action,
      log.description,
      JSON.stringify(log.data ?? null),
      serverTime
    )
  )

  for (let i = 0; i < logStatements.length; i += DB_BATCH_SIZE) {
    const chunk = logStatements.slice(i, i + DB_BATCH_SIZE)
    const results = await env.DB.batch(chunk)
    for (const result of results) {
      savedLogs += Number(result.meta?.changes ?? 0)
    }
  }

  return jsonResponse(
    {
      ok: true,
      savedLogs,
      savedRounds: rounds.length,
      serverTime,
    },
    200,
    cors
  )
}

interface GameRow {
  id: string
  player_id: string | null
  nickname: string | null
  rules_json: string | null
  status: string | null
  started_at: number | null
  finished_at: number | null
  updated_at: number | null
  round_count: number | null
  final_scores_json: string | null
  winner_nickname: string | null
  client_version: string | null
}

function mapGameRow(row: GameRow) {
  return {
    id: row.id,
    playerId: row.player_id,
    nickname: row.nickname,
    rules: parseJsonColumn(row.rules_json, null),
    status: row.status,
    startedAt: row.started_at,
    finishedAt: row.finished_at,
    updatedAt: row.updated_at,
    roundCount: row.round_count,
    finalScores: parseJsonColumn(row.final_scores_json, null),
    winnerNickname: row.winner_nickname,
    clientVersion: row.client_version,
  }
}

interface SnapshotPayload {
  player: SyncPlayer
  snapshot: Record<string, unknown>
}

function parseSnapshotPayload(body: unknown): SnapshotPayload {
  const root = requireRecord(body, 'body')
  const playerRaw = requireRecord(root.player, 'player')
  const player: SyncPlayer = {
    id: requireUuid(playerRaw.id, 'player.id'),
    nickname: requireString(playerRaw.nickname, 'player.nickname', 100),
  }

  const snapshot = requireRecord(root.snapshot, 'snapshot')
  const state = requireRecord(snapshot.state, 'snapshot.state')
  const players = state.players
  if (!Array.isArray(players) || players.length !== 3) {
    fail(400, 'snapshot.state.players must be an array of 3 players')
  }
  for (let i = 0; i < players.length; i++) {
    const playerState = requireRecord(players[i], `snapshot.state.players[${i}]`)
    if (typeof playerState.id !== 'string' || !Array.isArray(playerState.hand)) {
      fail(400, `snapshot.state.players[${i}] is invalid`)
    }
  }
  const config = requireRecord(snapshot.config, 'snapshot.config')
  if (typeof config.nickname !== 'string' || !isRecord(config.rules)) {
    fail(400, 'snapshot.config is invalid')
  }
  if (!Array.isArray(snapshot.scoreHistory)) {
    fail(400, 'snapshot.scoreHistory must be an array')
  }
  const savedAt = optionalNumber(snapshot.savedAt, 'snapshot.savedAt', Date.now(), {
    min: 0,
  })
  const scoreHistory = snapshot.scoreHistory
  const normalized = {
    version: 3,
    savedAt,
    config,
    state,
    scoreHistory,
  }

  // JSON.stringify уже проверяет сериализуемость; итоговый размер ограничен
  // общим лимитом тела запроса (256 КБ) в parseJsonBody.
  return { player, snapshot: normalized }
}

async function handleSaveSnapshot(
  request: Request,
  env: Env,
  gameId: string,
  cors: CorsHeaders
): Promise<Response> {
  const serverTime = Date.now()
  const body = await parseJsonBody(request)
  const { player, snapshot } = parseSnapshotPayload(body)

  const existing = await env.DB.prepare(
    'SELECT player_id FROM games WHERE id = ?'
  )
    .bind(gameId)
    .first<{ player_id: string | null }>()

  if (!existing) fail(404, 'Game not found')
  if (existing.player_id !== player.id) {
    fail(409, 'Game belongs to another player')
  }

  const savedAt =
    typeof snapshot.savedAt === 'number' && Number.isFinite(snapshot.savedAt)
      ? snapshot.savedAt
      : serverTime

  await env.DB.prepare(
    `INSERT INTO game_snapshots (
       game_id, player_id, saved_at, updated_at, save_json, client_version
     ) VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT(game_id) DO UPDATE SET
       player_id = excluded.player_id,
       saved_at = excluded.saved_at,
       updated_at = excluded.updated_at,
       save_json = excluded.save_json,
       client_version = excluded.client_version`
  )
    .bind(
      gameId,
      player.id,
      savedAt,
      serverTime,
      JSON.stringify(snapshot),
      ''
    )
    .run()

  return jsonResponse(
    { ok: true, savedAt, serverTime },
    200,
    cors
  )
}

async function handleHistory(
  url: URL,
  env: Env,
  cors: CorsHeaders
): Promise<Response> {
  const playerId = requireUuid(url.searchParams.get('playerId'), 'playerId')
  const limitParam = url.searchParams.get('limit')
  let limit = 20
  if (limitParam !== null && limitParam !== '') {
    const parsed = Number(limitParam)
    if (!Number.isInteger(parsed) || parsed < 1) {
      fail(400, 'limit must be a positive integer')
    }
    limit = Math.min(parsed, 100)
  }

  const result = await env.DB.prepare(
    `SELECT id, player_id, nickname, rules_json, status, started_at, finished_at,
            updated_at, round_count, final_scores_json, winner_nickname, client_version
     FROM games
     WHERE player_id = ?
     ORDER BY updated_at DESC
     LIMIT ?`
  )
    .bind(playerId, limit)
    .all<GameRow>()

  const games = (result.results ?? []).map(mapGameRow)
  return jsonResponse(
    { ok: true, playerId, games, serverTime: Date.now() },
    200,
    cors
  )
}

interface RoundRow {
  round_number: number
  scores_json: string | null
  marks_json: string | null
  write_off_limit: number | null
  recorded_at: number | null
}

interface LogRow {
  id: number
  log_key: string | null
  ts: number | null
  player_id: string | null
  action: string | null
  description: string | null
  data_json: string | null
  created_at: number | null
}

async function handleGetGame(
  url: URL,
  env: Env,
  gameId: string,
  cors: CorsHeaders
): Promise<Response> {
  const playerId = requireUuid(url.searchParams.get('playerId'), 'playerId')

  const logLimitParam = url.searchParams.get('logLimit')
  let logLimit = 2000
  if (logLimitParam !== null && logLimitParam !== '') {
    const parsed = Number(logLimitParam)
    if (!Number.isInteger(parsed) || parsed < 1) {
      fail(400, 'logLimit must be a positive integer')
    }
    logLimit = Math.min(parsed, 10000)
  }
  const logOffsetParam = url.searchParams.get('logOffset')
  let logOffset = 0
  if (logOffsetParam !== null && logOffsetParam !== '') {
    const parsed = Number(logOffsetParam)
    if (!Number.isInteger(parsed) || parsed < 0) {
      fail(400, 'logOffset must be a non-negative integer')
    }
    logOffset = parsed
  }

  const gameRow = await env.DB.prepare(
    `SELECT id, player_id, nickname, rules_json, status, started_at, finished_at,
            updated_at, round_count, final_scores_json, winner_nickname, client_version
     FROM games
     WHERE id = ? AND player_id = ?`
  )
    .bind(gameId, playerId)
    .first<GameRow>()

  if (!gameRow) fail(404, 'Game not found')

  const roundsResult = await env.DB.prepare(
    `SELECT round_number, scores_json, marks_json, write_off_limit, recorded_at
     FROM game_rounds
     WHERE game_id = ?
     ORDER BY round_number ASC`
  )
    .bind(gameId)
    .all<RoundRow>()

  const countRow = await env.DB.prepare(
    'SELECT COUNT(*) AS total FROM game_logs WHERE game_id = ?'
  )
    .bind(gameId)
    .first<{ total: number }>()

  const logsResult = await env.DB.prepare(
    `SELECT id, log_key, ts, player_id, action, description, data_json, created_at
     FROM game_logs
     WHERE game_id = ?
     ORDER BY ts ASC, id ASC
     LIMIT ? OFFSET ?`
  )
    .bind(gameId, logLimit, logOffset)
    .all<LogRow>()

  const rounds = (roundsResult.results ?? []).map((row) => ({
    roundNumber: row.round_number,
    scores: parseJsonColumn(row.scores_json, {}),
    marks: parseJsonColumn(row.marks_json, {}),
    writeOffLimit: row.write_off_limit ?? 0,
    recordedAt: row.recorded_at,
  }))

  const logs = (logsResult.results ?? []).map((row) => ({
    id: row.id,
    logKey: row.log_key,
    ts: row.ts,
    playerId: row.player_id,
    action: row.action,
    description: row.description,
    data: parseJsonColumn(row.data_json, null),
    createdAt: row.created_at,
  }))

  const snapshotRow = await env.DB.prepare(
    `SELECT saved_at, updated_at, save_json
     FROM game_snapshots
     WHERE game_id = ? AND player_id = ?`
  )
    .bind(gameId, playerId)
    .first<{ saved_at: number | null; updated_at: number | null; save_json: string | null }>()

  const snapshot = snapshotRow
    ? parseJsonColumn(snapshotRow.save_json, null)
    : null

  return jsonResponse(
    {
      ok: true,
      game: mapGameRow(gameRow),
      rounds,
      logs,
      logsTotal: countRow?.total ?? 0,
      logOffset,
      logLimit,
      snapshot,
      snapshotSavedAt: snapshotRow?.saved_at ?? null,
      snapshotUpdatedAt: snapshotRow?.updated_at ?? null,
      serverTime: Date.now(),
    },
    200,
    cors
  )
}

async function handleRequest(request: Request, env: Env): Promise<Response> {
  const origin = request.headers.get('Origin')
  if (origin && !ALLOWED_ORIGINS.has(origin)) {
    return jsonResponse({ ok: false, error: 'Origin not allowed' }, 403, {
      Vary: 'Origin',
    })
  }
  const cors = makeCorsHeaders(origin)

  if (request.method === 'OPTIONS') {
    return new Response(null, { status: 204, headers: cors })
  }

  const url = new URL(request.url)
  const path = url.pathname.replace(/\/+$/, '') || '/'
  const method = request.method

  try {
    if (path === '/api/health') {
      if (method !== 'GET') {
        return jsonResponse({ ok: false, error: 'Method not allowed' }, 405, cors, {
          Allow: 'GET, OPTIONS',
        })
      }
      await env.DB.prepare('SELECT 1 AS ok').first()
      return jsonResponse(
        { ok: true, serverTime: Date.now(), db: 'ok' },
        200,
        cors
      )
    }

    if (path === '/api/history') {
      if (method !== 'GET') {
        return jsonResponse({ ok: false, error: 'Method not allowed' }, 405, cors, {
          Allow: 'GET, OPTIONS',
        })
      }
      return await handleHistory(url, env, cors)
    }

    const syncMatch = /^\/api\/games\/([^/]+)\/sync$/.exec(path)
    if (syncMatch) {
      if (method !== 'POST') {
        return jsonResponse({ ok: false, error: 'Method not allowed' }, 405, cors, {
          Allow: 'POST, OPTIONS',
        })
      }
      const gameId = requireUuid(decodePathPart(syncMatch[1]), 'gameId')
      return await handleSync(request, env, gameId, cors)
    }

    const snapshotMatch = /^\/api\/games\/([^/]+)\/snapshot$/.exec(path)
    if (snapshotMatch) {
      if (method !== 'POST') {
        return jsonResponse({ ok: false, error: 'Method not allowed' }, 405, cors, {
          Allow: 'POST, OPTIONS',
        })
      }
      const gameId = requireUuid(decodePathPart(snapshotMatch[1]), 'gameId')
      return await handleSaveSnapshot(request, env, gameId, cors)
    }

    const gameMatch = /^\/api\/games\/([^/]+)$/.exec(path)
    if (gameMatch) {
      if (method !== 'GET') {
        return jsonResponse({ ok: false, error: 'Method not allowed' }, 405, cors, {
          Allow: 'GET, OPTIONS',
        })
      }
      const gameId = requireUuid(decodePathPart(gameMatch[1]), 'gameId')
      return await handleGetGame(url, env, gameId, cors)
    }

    return jsonResponse({ ok: false, error: 'Not found' }, 404, cors)
  } catch (error) {
    if (error instanceof HttpError) {
      return jsonResponse({ ok: false, error: error.message }, error.status, cors)
    }
    const message = error instanceof Error ? error.message : String(error)
    console.error('[card1000-api] request failed', {
      method,
      path,
      error: message,
    })
    return jsonResponse({ ok: false, error: 'Internal server error' }, 500, cors)
  }
}

function decodePathPart(value: string): string {
  try {
    return decodeURIComponent(value)
  } catch {
    fail(400, 'Invalid URL path')
  }
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    return handleRequest(request, env)
  },
}
