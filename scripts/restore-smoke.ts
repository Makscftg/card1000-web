/**
 * Smoke-тест восстановления партии: снапшот, история D1, импорт в localStorage.
 * Не требует Worker/D1: использует синтетические ответы API и memoryStorage.
 */
import { setRollouts } from '../src/engine/strategy'
import { createLocalGame } from '../src/local/createGame'
import { runBotTurn, currentIsBot } from '../src/local/botTurn'
import { passBid } from '../src/engine/game-engine'
import type { GameState } from '../src/engine/types'
import { DEFAULT_GAME_RULES } from '../src/types/gameRules'
import { buildHistoryEntry } from '../src/local/roundHistory'
import { loadSavedGame, type SavedGame } from '../src/local/persistence'
import {
  SYNC_ACTIVE_KEY,
  SYNC_PLAYER_KEY,
  getOutboxSummary,
} from '../src/local/cloudSync'
import {
  applyImportedSavedGame,
  buildRestoreBundle,
  importSavedGameText,
  parseRestoreText,
} from '../src/local/restoreImport'
import { compareImportWithLocal } from '../src/local/importDecision'
import {
  buildRecoveryLink,
  encodeRecoveryCode,
  parseRecoveryCode,
} from '../src/local/recoveryCode'
import { restoreGameFromCloud } from '../src/local/cloudRestore'
import {
  reconstructFromD1,
  type D1GameResponse,
} from '../src/local/restoreFromHistory'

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

function makeMeta(
  game: { id: string; playerId: string; nickname: string; rules?: Record<string, unknown>; status?: string; roundCount?: number; startedAt?: number }
): D1GameResponse['game'] {
  return {
    id: game.id,
    playerId: game.playerId,
    nickname: game.nickname,
    rules: game.rules ?? null,
    status: game.status ?? 'dealing',
    startedAt: game.startedAt ?? Date.now() - 60000,
    finishedAt: null,
    updatedAt: Date.now(),
    roundCount: game.roundCount ?? 1,
    finalScores: null,
    winnerNickname: null,
    clientVersion: '1.0.0',
  }
}

async function main(): Promise<void> {
  setRollouts(0)

  console.log('снапшот: точное восстановление')
  const playerId = uuid()
  const gameId = uuid()
  const rules = { ...DEFAULT_GAME_RULES }
  let state = createLocalGame({ nickname: 'Тест', rules })
  for (let i = 0; i < 6 && currentIsBot(state) && state.status !== 'finished'; i++) {
    const next = runBotTurn(state)
    if (next === state) break
    state = next
  }
  const snapshotSave: SavedGame = {
    version: 3,
    savedAt: Date.now() - 1000,
    config: { nickname: 'Тест', rules },
    state,
    scoreHistory: [buildHistoryEntry(state)],
  }
  const snapshotPayload: D1GameResponse = {
    game: makeMeta({
      id: gameId,
      playerId,
      nickname: 'Тест',
      rules: state.rules as unknown as Record<string, unknown>,
      status: state.status,
      roundCount: state.roundNumber,
      startedAt: state.createdAt,
    }),
    rounds: [],
    logs: [],
    snapshot: JSON.parse(JSON.stringify(snapshotSave)),
  }
  const exact = reconstructFromD1(snapshotPayload)
  check('режим snapshot', exact.mode === 'snapshot', exact.mode)
  check(
    'состояние совпадает с сохранённым (фаза, руки, раунд)',
    exact.savedGame.state.phase === state.phase &&
      exact.savedGame.state.roundNumber === state.roundNumber &&
      JSON.stringify(exact.savedGame.state.players.map((p) => p.hand)) ===
        JSON.stringify(state.players.map((p) => p.hand)),
    `${exact.savedGame.state.phase}/${state.phase}`
  )

  console.log('бандл и импорт в localStorage')
  const bundle = buildRestoreBundle(exact.savedGame, { playerId, gameId })
  const parsed = parseRestoreText(JSON.stringify(bundle))
  check('бандл разобран', parsed.savedGame.state.phase === state.phase && !!parsed.sync)
  const imported = importSavedGameText(JSON.stringify(bundle))
  const loaded = loadSavedGame()
  check(
    'сохранение записано и читается',
    !!loaded &&
      loaded.state.phase === imported.savedGame.state.phase &&
      loaded.state.roundNumber === imported.savedGame.state.roundNumber
  )
  check('syncPlayerId восстановлен', memoryStorage.getItem(SYNC_PLAYER_KEY) === playerId)
  const active = memoryStorage.getItem(SYNC_ACTIVE_KEY)
  check(
    'sync:active указывает на gameId',
    !!active && JSON.parse(active).gameId === gameId,
    active
  )
  check('outbox пуст после импорта', getOutboxSummary().games === 0)

  console.log('история без снапшота: пересборка и пересдача')
  const historyPlayerId = uuid()
  const historyGameId = uuid()
  const syntheticState: GameState = {
    ...state,
    roundNumber: 7,
    players: state.players.map((player, index) => ({
      ...player,
      score: [330, 790, 770][index] ?? 0,
      bolts: index === 0 ? 2 : index === 2 ? 2 : 0,
      writeOffs: index === 0 ? 3 : index === 1 ? 2 : 3,
      isOnBarrel: false,
      barrelAttempts: 0,
      barrelSlides: index === 1 ? 2 : index === 2 ? 1 : 0,
    })),
  }
  const historyPayload: D1GameResponse = {
    game: makeMeta({
      id: historyGameId,
      playerId: historyPlayerId,
      nickname: 'Александр',
      rules: syntheticState.rules as unknown as Record<string, unknown>,
      status: 'dealing',
      roundCount: 7,
      startedAt: syntheticState.createdAt,
    }),
    rounds: [
      {
        roundNumber: 7,
        scores: { you: 330, bot_1: 790, bot_2: 770 },
        marks: {
          you: { barrels: 0, barrelAttempts: 0, onBarrel: false, bolts: 2, writeOffs: 3 },
          bot_1: { barrels: 2, barrelAttempts: 0, onBarrel: false, bolts: 0, writeOffs: 2 },
          bot_2: { barrels: 1, barrelAttempts: 0, onBarrel: false, bolts: 2, writeOffs: 3 },
        },
        writeOffLimit: 3,
        recordedAt: Date.now() - 5000,
      },
      {
        roundNumber: 6,
        scores: { you: 300, bot_1: 740, bot_2: 700 },
        marks: {
          you: { barrels: 0, barrelAttempts: 0, onBarrel: false, bolts: 2, writeOffs: 3 },
          bot_1: { barrels: 2, barrelAttempts: 0, onBarrel: false, bolts: 0, writeOffs: 2 },
          bot_2: { barrels: 1, barrelAttempts: 0, onBarrel: false, bolts: 2, writeOffs: 3 },
        },
        writeOffLimit: 3,
        recordedAt: Date.now() - 10000,
      },
    ],
    logs: [
      {
        ts: Date.now() - 9000,
        playerId: 'bot_1',
        action: 'BID',
        description: 'Dealer Bot Alice implicitly opens with 100',
        data: { amount: 100, implicit: true },
      },
      {
        ts: Date.now() - 8000,
        playerId: null,
        action: 'DEAL_CARDS',
        description: 'Dealt 7 cards to each player',
        data: { deckSize: 24, talon: 3 },
      },
      {
        ts: Date.now() - 7000,
        playerId: 'bot_1',
        action: 'BID',
        description: 'Dealer Bot Alice implicitly opens with 100',
        data: { amount: 100, implicit: true },
      },
    ],
  }
  const fallback = reconstructFromD1(historyPayload)
  check('режим history', fallback.mode === 'history', fallback.mode)
  check('есть предупреждение о пересдаче', fallback.warnings.length > 0)
  const rs = fallback.savedGame.state
  check('раунд сохранён', rs.roundNumber === 7, rs.roundNumber)
  check(
    'счёт восстановлен',
    rs.players.map((p) => p.score).join(',') === '330,790,770',
    rs.players.map((p) => p.score)
  )
  check(
    'метки восстановлены',
    rs.players[1].barrelSlides === 2 &&
      rs.players[2].bolts === 2 &&
      rs.players[0].writeOffs === 3
  )
  check('раздающий восстановлен (bot_1)', rs.dealerIndex === 1, rs.dealerIndex)
  check('фаза bidding', rs.phase === 'bidding', rs.phase)
  check(
    'карты розданы заново (по 7 в руке)',
    rs.players.every((p) => p.hand.length === 7),
    rs.players.map((p) => p.hand.length)
  )
  check('история раундов восстановлена', fallback.savedGame.scoreHistory.length === 2)
  const fallbackState: GameState = rs
  let continuation = fallbackState
  for (let i = 0; i < 4 && currentIsBot(continuation); i++) {
    const next = runBotTurn(continuation)
    if (next === continuation) break
    continuation = next
  }
  check('ход дошёл до игрока', !currentIsBot(continuation))
  let passOk = false
  try {
    continuation = passBid(continuation, 'you')
    passOk = true
  } catch {
    passOk = false
  }
  check('партию можно продолжить (пас игрока)', passOk)

  console.log('код восстановления и ссылка')
  const info = { playerId, gameId }
  const code = encodeRecoveryCode(info)
  check('код имеет префикс', code.startsWith('card1000-restore:'))
  check(
    'код разбирается обратно',
    JSON.stringify(parseRecoveryCode(code)) === JSON.stringify(info)
  )
  const link = buildRecoveryLink(info, {
    origin: 'https://makscftg.github.io',
    pathname: '/card1000-web/',
  })
  check(
    'ссылка содержит ?restore=',
    link.startsWith('https://makscftg.github.io/card1000-web/?restore='),
    link
  )
  check(
    'ссылка разбирается обратно',
    JSON.stringify(parseRecoveryCode(link)) === JSON.stringify(info)
  )
  let badCodeRejected = false
  try {
    parseRecoveryCode('not-a-code')
  } catch {
    badCodeRejected = true
  }
  check('битый код отклоняется', badCodeRejected)

  console.log('сравнение импорта с локальной партией')
  const importedExact = parseRestoreText(JSON.stringify(bundle))
  check(
    'без локального сохранения — импорт применяется',
    compareImportWithLocal(importedExact, null, null).decision === 'apply'
  )
  check(
    'повторный тот же файл — already imported',
    compareImportWithLocal(importedExact, importedExact.savedGame, {
      playerId,
      gameId,
    }).decision === 'same'
  )
  const newerLocal: SavedGame = {
    ...importedExact.savedGame,
    savedAt: importedExact.savedGame.savedAt + 5000,
  }
  check(
    'локальная партия новее — требуется подтверждение',
    compareImportWithLocal(importedExact, newerLocal, {
      playerId,
      gameId,
    }).decision === 'confirm-older'
  )
  const olderLocal: SavedGame = {
    ...importedExact.savedGame,
    state: {
      ...importedExact.savedGame.state,
      roundNumber: importedExact.savedGame.state.roundNumber - 1,
    },
  }
  check(
    'файл новее локальной партии — применяется',
    compareImportWithLocal(importedExact, olderLocal, {
      playerId,
      gameId,
    }).decision === 'apply-newer'
  )
  check(
    'другая партия — требуется подтверждение',
    compareImportWithLocal(importedExact, newerLocal, {
      playerId,
      gameId: uuid(),
    }).decision === 'confirm-different'
  )

  console.log('облачное восстановление (fetch mock)')
  const cloudRestored = await restoreGameFromCloud(
    { playerId, gameId },
    {
      apiUrl: 'https://example.test',
      fetchImpl: (async () =>
        new Response(JSON.stringify(snapshotPayload), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        })) as typeof fetch,
    }
  )
  check('облако: режим snapshot', cloudRestored.mode === 'snapshot')
  check(
    'облако: состояние совпадает',
    cloudRestored.savedGame.state.phase === state.phase &&
      cloudRestored.savedGame.state.roundNumber === state.roundNumber
  )
  const reimported = {
    savedGame: cloudRestored.savedGame,
    sync: cloudRestored.sync,
    notes: cloudRestored.warnings,
  }
  applyImportedSavedGame(reimported)
  check(
    'облако: сохранение и sync-ключи записаны',
    loadSavedGame()?.state.roundNumber === state.roundNumber &&
      memoryStorage.getItem(SYNC_PLAYER_KEY) === playerId
  )

  console.log('ошибки')
  let finishedRejected = false
  try {
    reconstructFromD1({
      ...historyPayload,
      game: { ...historyPayload.game, status: 'finished', finalScores: { you: { nickname: 'Александр', score: 1005 } } },
    })
  } catch {
    finishedRejected = true
  }
  check('завершённая партия отклоняется', finishedRejected)
  let badBundleRejected = false
  try {
    parseRestoreText('{"format":"card1000-restore-v1"}')
  } catch {
    badBundleRejected = true
  }
  check('битый файл восстановления отклоняется', badBundleRejected)

  console.log('')
  if (failures > 0) {
    console.error(`Провалено проверок: ${failures}`)
    process.exit(1)
  }
  console.log('Все проверки восстановления пройдены.')
}

main().catch((error) => {
  console.error('Smoke-тест восстановления упал:', error)
  process.exit(1)
})
