import { useEffect, useRef, useState } from 'react'
import SetupPage from './pages/SetupPage'
import GameTable from './pages/GameTable'
import GameTableSketch from './pages/GameTableSketch'
import ErrorBoundary from './components/ErrorBoundary'
import RecoveryLinkDialog from './components/RecoveryLinkDialog'
import modernTableCss from './table.css?inline'
import sketchTableCss from './table-sketch.css?inline'
import {
  readTableDesign,
  writeTableDesign,
  type TableDesign,
} from './local/design'
import { useLocalGame } from './local/useLocalGame'
import { useGameSync, type CloudSyncStatus } from './local/useGameSync'
import {
  clearSavedGame,
  loadSavedGame,
  normalizeSavedGame,
  type SavedGame,
} from './local/persistence'
import {
  applyImportedSavedGame,
  parseRestoreText,
  type ImportedSavedGame,
} from './local/restoreImport'
import { compareImportWithLocal } from './local/importDecision'
import {
  clearActiveGameSync,
  getActiveSyncInfo,
  getPendingSnapshotSavedGame,
  getSyncApiUrl,
} from './local/cloudSync'
import { restoreGameFromCloud } from './local/cloudRestore'
import {
  buildRecoveryLink,
  encodeRecoveryCode,
  parseRecoveryCode,
} from './local/recoveryCode'
import type { LocalGameConfig, ScoreHistoryEntry } from './local/types'
import type { GameState } from './engine/types'

interface ResumeData {
  state: GameState
  scoreHistory: ScoreHistoryEntry[]
}

type Session = LocalGameConfig & { resume?: ResumeData }

function CloudStatusBadge({ status }: { status: CloudSyncStatus }) {
  if (status.phase === 'disabled') return null
  let text = 'Облако: готово'
  let color = 'border-[#2b4a3c] text-[#a3b9ae]'
  if (status.phase === 'pending') {
    text = 'Облако: ждём отправку'
    color = 'border-[#6b5b2b] text-[#d8b46a]'
  } else if (status.phase === 'saving') {
    text = 'Облако: сохраняем…'
    color = 'border-[#6b5b2b] text-[#d8b46a]'
  } else if (status.phase === 'saved') {
    const time = status.lastSavedAt
      ? new Date(status.lastSavedAt).toLocaleTimeString('ru-RU', {
          hour: '2-digit',
          minute: '2-digit',
          second: '2-digit',
        })
      : ''
    text = time ? `Облако: сохранено ${time}` : 'Облако: сохранено'
    color = 'border-[#2b5b42] text-[#8fd6a8]'
  } else if (status.phase === 'error') {
    text = 'Облако: ошибка сети, повторим…'
    color = 'border-[#6b3535] text-[#f0a3a3]'
  }
  return (
    <div
      className={`pointer-events-none fixed bottom-1 left-1 z-[200] rounded-full border bg-[#071711]/90 px-2 py-0.5 text-[10px] font-semibold ${color}`}
      title={status.error ?? undefined}
    >
      {text}
    </div>
  )
}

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
  const syncStatus = useGameSync({
    state: game.state,
    scoreHistory: game.scoreHistory,
    meId: game.meId,
    nickname: session.nickname,
    resume: Boolean(session.resume),
  })

  const [recoveryOpen, setRecoveryOpen] = useState(false)
  const [recovery, setRecovery] = useState<{
    link: string
    code: string
  } | null>(null)
  const autoRecoveryShownRef = useRef(false)
  const cloudEnabled = Boolean(getSyncApiUrl())

  const refreshRecoveryInfo = () => {
    if (!cloudEnabled) return
    const info = getActiveSyncInfo()
    if (!info) return
    try {
      setRecovery({
        link: buildRecoveryLink(info),
        code: encodeRecoveryCode(info),
      })
    } catch {
      setRecovery(null)
    }
  }

  const openRecovery = () => {
    refreshRecoveryInfo()
    setRecoveryOpen(true)
  }

  useEffect(() => {
    refreshRecoveryInfo()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [syncStatus.phase, cloudEnabled])

  useEffect(() => {
    if (
      !recovery ||
      session.resume ||
      syncStatus.phase !== 'saved' ||
      autoRecoveryShownRef.current
    ) {
      return
    }
    autoRecoveryShownRef.current = true
    setRecoveryOpen(true)
  }, [recovery, session.resume, syncStatus.phase])

  const handleExit = () => {
    if (game.state.status !== 'finished') {
      const confirmed = window.confirm(
        'Начать новую партию? Текущая будет потеряна.'
      )
      if (!confirmed) return
    }
    onExit()
  }

  const TableComponent = design === 'sketch' ? GameTableSketch : GameTable
  return (
    <>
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
        onOpenRecovery={cloudEnabled ? openRecovery : undefined}
      />
      <CloudStatusBadge status={syncStatus} />
      {recoveryOpen && (
        <RecoveryLinkDialog
          link={recovery?.link ?? null}
          code={recovery?.code ?? null}
          saved={syncStatus.phase === 'saved'}
          onClose={() => setRecoveryOpen(false)}
        />
      )}
    </>
  )
}

function App() {
  const [session, setSession] = useState<Session | null>(null)
  const [savedGame, setSavedGame] = useState<SavedGame | null>(() =>
    loadSavedGame()
  )
  const [design, setDesign] = useState<TableDesign>(() => readTableDesign())
  const [importError, setImportError] = useState<string | null>(null)
  const [importMessage, setImportMessage] = useState<string | null>(null)
  const [restoringCode, setRestoringCode] = useState(false)
  const [autoRestoring, setAutoRestoring] = useState(false)
  const autoRestoreStartedRef = useRef(false)

  const handleDesignChange = (next: TableDesign) => {
    setDesign(next)
    writeTableDesign(next)
  }

  const handleStart = (config: LocalGameConfig) => {
    // Новая партия перезаписывает сохранение с первого же изменения состояния.
    clearSavedGame()
    clearActiveGameSync()
    setSavedGame(null)
    setImportError(null)
    setImportMessage(null)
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
    clearActiveGameSync()
    setSavedGame(null)
    setImportError(null)
    setImportMessage(null)
  }

  const commitImported = (
    imported: ImportedSavedGame,
    options: { keepOutbox?: boolean } = {}
  ): boolean => {
    const currentSaved = loadSavedGame()
    const currentSync = getActiveSyncInfo()
    const comparison = compareImportWithLocal(
      imported,
      currentSaved,
      currentSync
    )

    if (comparison.decision === 'same') {
      setImportError(null)
      setImportMessage(comparison.message)
      return false
    }

    if (
      comparison.decision === 'confirm-older' ||
      comparison.decision === 'confirm-different'
    ) {
      if (!window.confirm(comparison.message)) {
        setImportError(null)
        setImportMessage(null)
        return false
      }
    }

    applyImportedSavedGame(imported, options)
    setSavedGame(imported.savedGame)
    setImportError(null)
    const notes = imported.notes.length
      ? ` ${imported.notes.join(' ')}`
      : ''
    const message =
      comparison.decision === 'apply' || comparison.decision === 'apply-newer'
        ? comparison.message
        : `Партия импортирована: раунд ${imported.savedGame.state.roundNumber}.`
    setImportMessage(`${message}${notes}`)
    return true
  }

  const handleImportSaved = async (file: File) => {
    try {
      const text = await file.text()
      const imported = parseRestoreText(text)
      commitImported(imported)
    } catch (error) {
      setImportMessage(null)
      setImportError(
        error instanceof Error ? error.message : 'Не удалось импортировать партию'
      )
    }
  }

  const restoreFromCode = async (
    rawCode: string,
    options: { silent?: boolean } = {}
  ): Promise<boolean> => {
    setRestoringCode(true)
    try {
      const info = parseRecoveryCode(rawCode)
      const result = await restoreGameFromCloud(info)
      const imported: ImportedSavedGame = {
        savedGame: result.savedGame,
        sync: result.sync,
        notes: result.warnings,
      }
      return commitImported(imported)
    } catch (error) {
      if (!options.silent) {
        setImportMessage(null)
        setImportError(
          error instanceof Error
            ? error.message
            : 'Не удалось восстановить партию из облака'
        )
      }
      return false
    } finally {
      setRestoringCode(false)
    }
  }

  const handleRestoreCode = (code: string) => {
    void restoreFromCode(code)
  }

  // Авто-восстановление при открытии: ссылка ?restore=..., затем локальный
  // outbox-снапшот или облачный снапшот при оставшихся ключах синхронизации.
  useEffect(() => {
    if (autoRestoreStartedRef.current) return
    autoRestoreStartedRef.current = true

    const url = new URL(window.location.href)
    const restoreParam = url.searchParams.get('restore')
    if (restoreParam) {
      url.searchParams.delete('restore')
      window.history.replaceState(
        {},
        '',
        `${url.pathname}${url.search}${url.hash}`
      )
      void restoreFromCode(restoreParam)
      return
    }

    if (loadSavedGame()) return
    const apiUrl = getSyncApiUrl()
    const info = getActiveSyncInfo()
    if (!apiUrl || !info) return

    const pending = getPendingSnapshotSavedGame(info.gameId)
    if (pending) {
      const normalized = normalizeSavedGame({
        version: 3,
        savedAt: pending.savedAt,
        config: pending.config,
        state: pending.state,
        scoreHistory: pending.scoreHistory,
      })
      if (normalized && normalized.state.status !== 'finished') {
        const imported: ImportedSavedGame = {
          savedGame: normalized,
          sync: info,
          notes: ['Партия восстановлена из локальной очереди синхронизации.'],
        }
        if (commitImported(imported, { keepOutbox: true })) {
          setImportMessage(
            `Найдена неотправленная партия — восстановлена: раунд ${normalized.state.roundNumber}.`
          )
        }
        return
      }
    }

    setAutoRestoring(true)
    void restoreFromCode(
      encodeRecoveryCode(info),
      { silent: true }
    ).finally(() => setAutoRestoring(false))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const handleExit = () => {
    clearSavedGame()
    clearActiveGameSync()
    setSavedGame(null)
    setSession(null)
  }

  const handleReset = () => {
    setSession(null)
    // Сохранение могло обновиться, пока шла партия.
    setSavedGame(loadSavedGame())
  }

  const activeSync =
    savedGame && getSyncApiUrl() ? getActiveSyncInfo() : null
  let recoveryCode: string | null = null
  let recoveryLink: string | null = null
  if (activeSync) {
    try {
      recoveryCode = encodeRecoveryCode(activeSync)
      recoveryLink = buildRecoveryLink(activeSync)
    } catch {
      recoveryCode = null
      recoveryLink = null
    }
  }

  // CSS активного дизайна подключается только один за раз: при переключении
  // старый <style> удаляется, поэтому стили вариантов не конфликтуют.
  const designStyle = (
    <style
      id="tt-design-style"
      data-design={design}
      dangerouslySetInnerHTML={{
        __html:
          design === 'sketch'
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
          onRestoreCode={handleRestoreCode}
          restoringCode={restoringCode}
          autoRestoring={autoRestoring}
          importError={importError}
          importMessage={importMessage}
          recoveryCode={recoveryCode}
          recoveryLink={recoveryLink}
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
