import type { SavedGame } from './persistence'
import type { ImportedSavedGame, RestoreSyncInfo } from './restoreImport'

export type ImportDecision =
  | 'apply'
  | 'apply-newer'
  | 'same'
  | 'confirm-older'
  | 'confirm-different'

export interface ImportComparison {
  decision: ImportDecision
  message: string
}

function scoresLine(savedGame: SavedGame): string {
  return savedGame.state.players
    .map((player) => `${player.nickname}: ${player.score}`)
    .join(' · ')
}

function describeSavedGame(savedGame: SavedGame): string {
  return `раунд ${savedGame.state.roundNumber}, счёт: ${scoresLine(savedGame)}`
}

/**
 * Сравнивает импортируемый файл с текущим локальным сохранением.
 * Повторный импорт того же файла ничего не меняет; устаревший файл или
 * файл от другой партии требует подтверждения пользователя.
 */
export function compareImportWithLocal(
  imported: ImportedSavedGame,
  currentSaved: SavedGame | null,
  currentSync: RestoreSyncInfo | null
): ImportComparison {
  const incoming = describeSavedGame(imported.savedGame)
  if (!currentSaved) {
    return {
      decision: 'apply',
      message: `Партия импортирована: ${incoming}`,
    }
  }

  const current = describeSavedGame(currentSaved)
  const sameGame =
    !!imported.sync &&
    !!currentSync &&
    imported.sync.gameId === currentSync.gameId

  if (!sameGame) {
    return {
      decision: 'confirm-different',
      message:
        `Файл относится к другой партии (${incoming}), а локально уже есть партия (${current}). ` +
        'Импорт заменит текущее сохранение. Продолжить?',
    }
  }

  const incomingRound = imported.savedGame.state.roundNumber
  const currentRound = currentSaved.state.roundNumber
  if (incomingRound > currentRound) {
    return {
      decision: 'apply-newer',
      message: `Импортирована более новая версия партии: ${incoming}`,
    }
  }
  if (incomingRound < currentRound) {
    return {
      decision: 'confirm-older',
      message:
        `Файл старее текущей партии: в файле ${incoming}, локально ${current}. ` +
        'Импорт откатит текущий прогресс. Продолжить?',
    }
  }

  const diff = imported.savedGame.savedAt - currentSaved.savedAt
  if (diff > 2000) {
    return {
      decision: 'apply-newer',
      message: `Импортирована более свежая версия партии: ${incoming}`,
    }
  }
  if (diff < -2000) {
    return {
      decision: 'confirm-older',
      message:
        `Файл старее текущей партии (${incoming}; локально сохранение новее). ` +
        'Импорт заменит текущий прогресс. Продолжить?',
    }
  }
  return {
    decision: 'same',
    message: `Эта партия уже импортирована (${incoming}) — ничего не изменилось.`,
  }
}
