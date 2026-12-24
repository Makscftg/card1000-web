import { useState } from 'react'
import SetupPage from './pages/SetupPage'
import GameTable from './pages/GameTable'
import ErrorBoundary from './components/ErrorBoundary'
import { useLocalGame } from './local/useLocalGame'
import {
  clearSavedGame,
  loadSavedGame,
  type SavedGame,
} from './local/persistence'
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
}: {
  session: Session
  onExit: () => void
}) {
  const game = useLocalGame(session, session.resume)
  const [initialLogCount] = useState(() =>
    session.resume ? session.resume.state.logs.length : 0
  )

  const handleExit = () => {
    if (game.state.status !== 'finished') {
      const confirmed = window.confirm(
        'Начать новую партию? Текущая будет потеряна.'
      )
      if (!confirmed) return
    }
    onExit()
  }

  return (
    <GameTable
      gameState={game.state}
      meId={game.meId}
      actions={game.actions}
      onExit={handleExit}
      scoreHistory={game.scoreHistory}
      setScoreHistory={game.setScoreHistory}
      error={game.lastError}
      onDismissError={game.clearError}
      initialLogCount={initialLogCount}
    />
  )
}

function App() {
  const [session, setSession] = useState<Session | null>(null)
  const [savedGame, setSavedGame] = useState<SavedGame | null>(() =>
    loadSavedGame()
  )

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

  if (!session) {
    return (
      <SetupPage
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
      />
    )
  }

  return (
    <ErrorBoundary onReset={handleReset}>
      <GameScreen session={session} onExit={handleExit} />
    </ErrorBoundary>
  )
}

export default App
