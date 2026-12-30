import { useState } from 'react'
import SetupPage from './pages/SetupPage'
import GameTable from './pages/GameTable'
import GameTableClassic from './pages/GameTableClassic'
import GameTableSketch from './pages/GameTableSketch'
import ErrorBoundary from './components/ErrorBoundary'
import modernTableCss from './table.css?inline'
import classicTableCss from './table-classic.css?inline'
import sketchTableCss from './table-sketch.css?inline'
import {
  readTableDesign,
  writeTableDesign,
  type TableDesign,
} from './local/design'
import { useLocalGame } from './local/useLocalGame'
import { useGameSync } from './local/useGameSync'
import {
  clearSavedGame,
  loadSavedGame,
  type SavedGame,
} from './local/persistence'
import { importSavedGameText } from './local/restoreImport'
import type { LocalGameConfig, ScoreHistoryEntry } from './local/types'
import type { GameState } from './engine/types'

interface ResumeData {
  state: GameState
  scoreHistory: ScoreHistoryEntry[]
}

type Session = LocalGameConfig & { resume?: ResumeData }

function GameScreen({
  session,
  onExit,
  design,
  onDesignChange,
}: {
  session: Session
  onExit: () => void
  design: TableDesign
  onDesignChange: (design: TableDesign) => void
}) {
  const game = useLocalGame(session, session.resume)
  const [initialLogCount] = useState(() =>
    session.resume ? session.resume.state.logs.length : 0
  )
  useGameSync({
    state: game.state,
    scoreHistory: game.scoreHistory,
    meId: game.meId,
    nickname: session.nickname,
    resume: Boolean(session.resume),
  })

  const handleExit = () => {
    if (game.state.status !== 'finished') {
      const confirmed = window.confirm(
        'Начать новую партию? Текущая будет потеряна.'
      )
      if (!confirmed) return
    }
    onExit()
  }

  const TableComponent =
    design === 'classic' ? GameTableClassic : design === 'sketch' ? GameTableSketch : GameTable
  return (
    <TableComponent
      gameState={game.state}
      meId={game.meId}
      actions={game.actions}
      onExit={handleExit}
      scoreHistory={game.scoreHistory}
      setScoreHistory={game.setScoreHistory}
      error={game.lastError}
      onDismissError={game.clearError}
      initialLogCount={initialLogCount}
      design={design}
      onDesignChange={onDesignChange}
    />
  )
}

function App() {
  const [session, setSession] = useState<Session | null>(null)
  const [savedGame, setSavedGame] = useState<SavedGame | null>(() =>
    loadSavedGame()
  )
  const [design, setDesign] = useState<TableDesign>(() => readTableDesign())
  const [importError, setImportError] = useState<string | null>(null)

  const handleDesignChange = (next: TableDesign) => {
    setDesign(next)
    writeTableDesign(next)
  }

  const handleStart = (config: LocalGameConfig) => {
    // Новая партия перезаписывает сохранение с первого же изменения состояния.
    clearSavedGame()
    setSavedGame(null)
    setSession(config)
  }

  const handleContinue = () => {
    if (!savedGame) return
    setSession({
      ...savedGame.config,
      resume: {
        state: savedGame.state,
        scoreHistory: savedGame.scoreHistory,
      },
    })
  }

  const handleDeleteSaved = () => {
    clearSavedGame()
    setSavedGame(null)
  }

  const handleImportSaved = async (file: File) => {
    try {
      const text = await file.text()
      const imported = importSavedGameText(text)
      setSavedGame(imported.savedGame)
      setImportError(null)
    } catch (error) {
      setImportError(
        error instanceof Error ? error.message : 'Не удалось импортировать партию'
      )
    }
  }

  const handleExit = () => {
    clearSavedGame()
    setSavedGame(null)
    setSession(null)
  }

  const handleReset = () => {
    setSession(null)
    // Сохранение могло обновиться, пока шла партия.
    setSavedGame(loadSavedGame())
  }

  // CSS активного дизайна подключается только один за раз: при переключении
  // старый <style> удаляется, поэтому стили вариантов не конфликтуют.
  const designStyle = (
    <style
      id="tt-design-style"
      data-design={design}
      dangerouslySetInnerHTML={{
        __html:
          design === 'classic'
            ? classicTableCss
            : design === 'sketch'
              ? `${modernTableCss}\n${sketchTableCss}`
              : modernTableCss,
      }}
    />
  )

  if (!session) {
    return (
      <>
        {designStyle}
        <SetupPage
          design={design}
          onDesignChange={handleDesignChange}
        onStart={handleStart}
        savedGame={
          savedGame
            ? {
                nickname: savedGame.config.nickname,
                round: savedGame.state.roundNumber,
                scores: savedGame.state.players.map((player) => ({
                  name: player.nickname,
                  score: player.score,
                })),
              }
            : null
        }
          onContinue={savedGame ? handleContinue : undefined}
          onDeleteSaved={savedGame ? handleDeleteSaved : undefined}
          onImportSaved={handleImportSaved}
          importError={importError}
        />
      </>
    )
  }

  return (
    <>
      {designStyle}
      <ErrorBoundary onReset={handleReset}>
        <GameScreen
          session={session}
          onExit={handleExit}
          design={design}
          onDesignChange={handleDesignChange}
        />
      </ErrorBoundary>
    </>
  )
}

export default App
