import { normalizeSavedGame, saveGame, type SavedGame } from './persistence'
import { prepareSyncForRestore } from './cloudSync'

export const RESTORE_BUNDLE_FORMAT = 'card1000-restore-v1'

export interface RestoreSyncInfo {
  playerId: string
  gameId: string
}

export interface RestoreBundle {
  format: typeof RESTORE_BUNDLE_FORMAT
  savedGame: SavedGame
  sync: RestoreSyncInfo
  notes?: string[]
}

export interface ImportedSavedGame {
  savedGame: SavedGame
  sync: RestoreSyncInfo | null
  notes: string[]
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/**
 * Разбирает JSON восстановления: либо бандл `card1000-restore-v1`
 * (`{ format, savedGame, sync, notes? }`), либо обычный объект сохранения v3.
 */
export function parseRestoreText(text: string): ImportedSavedGame {
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    throw new Error('Файл не является корректным JSON')
  }

  let rawSave: unknown = parsed
  let sync: RestoreSyncInfo | null = null
  let notes: string[] = []

  if (isRecord(parsed) && parsed.format === RESTORE_BUNDLE_FORMAT) {
    rawSave = parsed.savedGame
    if (isRecord(parsed.sync)) {
      const playerId = parsed.sync.playerId
      const gameId = parsed.sync.gameId
      if (typeof playerId !== 'string' || typeof gameId !== 'string') {
        throw new Error('В файле восстановления повреждены данные синхронизации')
      }
      sync = { playerId, gameId }
    }
    if (Array.isArray(parsed.notes)) {
      notes = parsed.notes.filter((note): note is string => typeof note === 'string')
    }
  } else if (
    isRecord(parsed) &&
    isRecord(parsed.savedGame) &&
    !('state' in parsed)
  ) {
    // Допускаем обёртку без поля format, но с явным savedGame.
    rawSave = parsed.savedGame
  }

  const savedGame = normalizeSavedGame(rawSave)
  if (!savedGame) {
    throw new Error('Файл не содержит корректного сохранения партии')
  }
  if (savedGame.state.status === 'finished') {
    throw new Error('В файле завершённая партия — продолжать её нельзя')
  }

  return { savedGame, sync, notes }
}

/** Импортирует текст восстановления в localStorage и настраивает sync. */
export function importSavedGameText(text: string): ImportedSavedGame {
  const result = parseRestoreText(text)
  applyImportedSavedGame(result)
  return result
}

/** Записывает разобранное восстановление в localStorage. */
export function applyImportedSavedGame(
  imported: ImportedSavedGame,
  options: { keepOutbox?: boolean } = {}
): void {
  if (imported.sync) {
    prepareSyncForRestore(imported.sync.playerId, imported.sync.gameId, options)
  }
  saveGame(imported.savedGame)
}

export function buildRestoreBundle(
  savedGame: SavedGame,
  sync: RestoreSyncInfo,
  notes: string[] = []
): RestoreBundle {
  return {
    format: RESTORE_BUNDLE_FORMAT,
    savedGame,
    sync,
    ...(notes.length > 0 ? { notes } : {}),
  }
}
