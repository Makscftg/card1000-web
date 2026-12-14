/**
 * Прогон полных партий без браузера.
 *
 * Запуск:
 *   npm run simulate
 *   GAMES=50 npm run simulate
 *   RULES='{"goldenKonEnabled":true}' GAMES=10 npm run simulate
 */
import { DEFAULT_GAME_RULES, normalizeRules } from '../src/types/gameRules'
import type { GameRules } from '../src/types/gameRules'
import { createLocalGame } from '../src/local/createGame'
import { runBotTurn } from '../src/local/botTurn'
import type { GameState } from '../src/engine/types'

const MAX_STEPS = Number(process.env.MAX_STEPS ?? 20000)

function readGames(): number {
  const raw = Number(process.env.GAMES ?? 20)
  return Number.isFinite(raw) && raw > 0 ? Math.floor(raw) : 20
}

function readRules(): GameRules {
  const raw = process.env.RULES
  if (!raw) return { ...DEFAULT_GAME_RULES }
  try {
    const parsed = JSON.parse(raw) as Partial<GameRules>
    return normalizeRules(parsed)
  } catch (error) {
    console.error('Не удалось разобрать RULES как JSON:', error)
    process.exit(1)
  }
}

interface GameResult {
  rounds: number
  steps: number
  ms: number
  winner: string
  winnerScore: number
}

function playOneGame(rules: GameRules, index: number): GameResult {
  const started = Date.now()
  let state: GameState = createLocalGame({ nickname: `Sim ${index}`, rules }, { allBots: true })
  let steps = 0

  while (state.status !== 'finished') {
    if (steps >= MAX_STEPS) {
      throw new Error(`Партия ${index} не завершилась за ${MAX_STEPS} шагов (раунд ${state.roundNumber}, фаза ${state.phase})`)
    }
    const next = runBotTurn(state)
    if (next === state) {
      throw new Error(`Партия ${index} застряла: фаза ${state.phase}, раунд ${state.roundNumber}`)
    }
    state = next
    steps++
  }

  const ranked = [...state.players].sort((a, b) => b.score - a.score)
  return {
    rounds: state.roundNumber,
    steps,
    ms: Date.now() - started,
    winner: ranked[0]?.nickname ?? '—',
    winnerScore: ranked[0]?.score ?? 0,
  }
}

function main(): void {
  const games = readGames()
  const rules = readRules()

  console.log(`Партий: ${games}`)
  if (process.env.RULES) console.log(`Правила из RULES: ${process.env.RULES}`)

  const results: GameResult[] = []
  let failures = 0

  for (let i = 1; i <= games; i++) {
    try {
      const result = playOneGame(rules, i)
      results.push(result)
      console.log(
        `  #${i}: ${result.rounds} раундов, ${result.steps} шагов, ` +
        `${(result.ms / 1000).toFixed(2)} с, победил ${result.winner} (${result.winnerScore})`
      )
    } catch (error) {
      failures++
      console.error(`  #${i}: ОШИБКА — ${error instanceof Error ? error.message : String(error)}`)
    }
  }

  const totalMs = results.reduce((sum, r) => sum + r.ms, 0)
  const avgMs = results.length ? totalMs / results.length : 0
  const maxRounds = results.reduce((max, r) => Math.max(max, r.rounds), 0)

  console.log('')
  console.log(`Успешно: ${results.length}/${games}, ошибок: ${failures}`)
  if (results.length) {
    console.log(`Среднее время партии: ${(avgMs / 1000).toFixed(2)} с`)
    console.log(`Максимум раундов: ${maxRounds}`)
  }

  if (failures > 0) process.exit(1)
}

main()
