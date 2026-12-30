import { getSyncApiUrl } from './cloudSync'
import {
  reconstructFromD1,
  type D1GameResponse,
} from './restoreFromHistory'
import type { SavedGame } from './persistence'

export interface CloudSyncInfo {
  playerId: string
  gameId: string
}

export interface CloudRestoreResult {
  savedGame: SavedGame
  mode: 'snapshot' | 'history'
  warnings: string[]
  sync: CloudSyncInfo
  game: D1GameResponse['game']
}

export interface CloudRestoreOptions {
  apiUrl?: string | null
  fetchImpl?: typeof fetch
  now?: () => number
}

function normalizeApiUrl(raw: string | null | undefined): string | null {
  const trimmed = (raw ?? '').trim().replace(/\/+$/, '')
  return trimmed ? trimmed : null
}

/** Загружает ответ `GET /api/games/:id` для указанной пары playerId/gameId. */
export async function fetchCloudGame(
  info: CloudSyncInfo,
  options: CloudRestoreOptions = {}
): Promise<{ payload: D1GameResponse; apiUrl: string }> {
  const apiUrl = normalizeApiUrl(
    options.apiUrl === undefined ? getSyncApiUrl() : options.apiUrl
  )
  if (!apiUrl) {
    throw new Error(
      'Синхронизация с облаком отключена в этой сборке (нет VITE_SYNC_API_URL)'
    )
  }
  const fetchImpl = options.fetchImpl ?? globalThis.fetch.bind(globalThis)
  const url = new URL(
    `${apiUrl}/api/games/${encodeURIComponent(info.gameId)}`
  )
  url.searchParams.set('playerId', info.playerId)
  url.searchParams.set('logLimit', '10000')

  const response = await fetchImpl(url.toString())
  let body: unknown = null
  try {
    body = await response.json()
  } catch {
    body = null
  }
  if (!response.ok) {
    const message =
      body &&
      typeof body === 'object' &&
      'error' in body &&
      typeof (body as { error: unknown }).error === 'string'
        ? (body as { error: string }).error
        : `HTTP ${response.status}`
    if (response.status === 404) {
      throw new Error('Партия не найдена в облаке (или неверный код восстановления)')
    }
    throw new Error(`Облако вернуло ошибку: ${message}`)
  }
  if (!body || typeof body !== 'object') {
    throw new Error('Облако вернуло некорректный ответ')
  }
  const payload = body as D1GameResponse
  if (!payload.game || payload.game.playerId !== info.playerId) {
    throw new Error('Ответ облака не соответствует коду восстановления')
  }
  return { payload, apiUrl }
}

/** Загружает партию из облака и восстанавливает состояние (снапшот или история). */
export async function restoreGameFromCloud(
  info: CloudSyncInfo,
  options: CloudRestoreOptions = {}
): Promise<CloudRestoreResult> {
  const { payload } = await fetchCloudGame(info, options)
  const result = reconstructFromD1(payload, {
    now: options.now ? options.now() : undefined,
  })
  return {
    savedGame: result.savedGame,
    mode: result.mode,
    warnings: result.warnings,
    sync: info,
    game: payload.game,
  }
}
