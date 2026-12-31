import { useEffect, useState } from 'react'
import GameRulesForm from '../components/GameRulesForm'
import {
  DEFAULT_GAME_RULES,
  normalizeRules,
  type GameRules,
} from '../types/gameRules'
import { HUMAN_ID } from '../local/types'
import {
  REDEAL_NOTIFICATION_OPTIONS,
  readRedealNotificationMode,
  writeRedealNotificationMode,
  type RedealNotificationMode,
} from '../local/redealNotifications'
import {
  DESIGN_OPTIONS,
  isTableDesign,
  readTableDesign,
  writeTableDesign,
  type TableDesign,
} from '../local/design'

const NAME_STORAGE_KEY = 'card1000:playerName'
const RULES_STORAGE_KEY = 'card1000:rules'
const DEFAULT_NAME = 'Вы'
const MAX_NAME_LENGTH = 20

export interface SavedGameSummary {
  nickname: string
  round: number
  scores: { name: string; score: number }[]
}

interface SetupPageProps {
  initialName?: string
  initialRules?: GameRules
  onStart: (config: { nickname: string; rules: GameRules }) => void
  savedGame?: SavedGameSummary | null
  onContinue?: () => void
  onDeleteSaved?: () => void
  onImportSaved?: (file: File) => void
  onRestoreCode?: (code: string) => void
  restoringCode?: boolean
  autoRestoring?: boolean
  importError?: string | null
  importMessage?: string | null
  recoveryCode?: string | null
  recoveryLink?: string | null
  design?: TableDesign
  onDesignChange?: (design: TableDesign) => void
}

/** Читаем сохранённое имя; битые данные не должны ломать экран. */
function readStoredName(): string | undefined {
  try {
    const saved = localStorage.getItem(NAME_STORAGE_KEY)
    if (!saved) return undefined
    return saved.trim().slice(0, MAX_NAME_LENGTH) || undefined
  } catch {
    return undefined
  }
}

/** Читаем сохранённые правила; старые/битые данные нормализуем. */
function readStoredRules(): GameRules | undefined {
  try {
    const saved = localStorage.getItem(RULES_STORAGE_KEY)
    if (!saved) return undefined
    const parsed: unknown = JSON.parse(saved)
    if (!parsed || typeof parsed !== 'object') return undefined
    return normalizeRules(parsed as Partial<GameRules>)
  } catch {
    return undefined
  }
}

function persistName(name: string): void {
  try {
    localStorage.setItem(NAME_STORAGE_KEY, name)
  } catch {
    // приватный режим или переполнение — настройки просто не сохранятся
  }
}

function persistRules(rules: GameRules): void {
  try {
    localStorage.setItem(RULES_STORAGE_KEY, JSON.stringify(rules))
  } catch {
    // приватный режим или переполнение — настройки просто не сохранятся
  }
}

export default function SetupPage({
  initialName,
  initialRules,
  onStart,
  savedGame,
  onContinue,
  onDeleteSaved,
  onImportSaved,
  onRestoreCode,
  restoringCode,
  autoRestoring,
  importError,
  importMessage,
  recoveryCode,
  recoveryLink,
  design,
  onDesignChange,
}: SetupPageProps) {
  const [name, setName] = useState(() => {
    const fromProps = initialName?.trim()
    if (fromProps) return fromProps.slice(0, MAX_NAME_LENGTH)
    return readStoredName() ?? DEFAULT_NAME
  })
  const [rules, setRules] = useState<GameRules>(() => {
    if (initialRules) return normalizeRules(initialRules)
    return readStoredRules() ?? { ...DEFAULT_GAME_RULES }
  })
  const [redealNotifications, setRedealNotifications] = useState<RedealNotificationMode>(() =>
    readRedealNotificationMode(HUMAN_ID)
  )
  const [restoreCodeInput, setRestoreCodeInput] = useState('')
  const [copied, setCopied] = useState<'code' | 'link' | null>(null)
  const [localDesign, setLocalDesign] = useState<TableDesign>(() =>
    design ?? readTableDesign()
  )
  const activeDesign = design ?? localDesign
  const activeDesignHint =
    DESIGN_OPTIONS.find((option) => option.value === activeDesign)?.hint ?? ''

  const handleDesignChange = (next: TableDesign) => {
    setLocalDesign(next)
    writeTableDesign(next)
    onDesignChange?.(next)
  }

  const handleRedealNotificationsChange = (mode: RedealNotificationMode) => {
    setRedealNotifications(mode)
    writeRedealNotificationMode(HUMAN_ID, mode)
  }

  useEffect(() => {
    if (design && design !== localDesign) setLocalDesign(design)
  }, [design, localDesign])

  useEffect(() => {
    persistName(name)
  }, [name])

  useEffect(() => {
    persistRules(rules)
  }, [rules])

  const handleNameChange = (value: string) => {
    setName(value.slice(0, MAX_NAME_LENGTH))
  }

  const handleReset = () => {
    setRules({ ...DEFAULT_GAME_RULES })
  }

  const handleStart = () => {
    const nickname = name.trim().slice(0, MAX_NAME_LENGTH) || DEFAULT_NAME
    persistName(nickname)
    persistRules(rules)
    onStart({ nickname, rules })
  }

  const copyText = async (value: string, kind: 'code' | 'link') => {
    try {
      await navigator.clipboard.writeText(value)
      setCopied(kind)
      window.setTimeout(() => setCopied(null), 1500)
    } catch {
      // clipboard недоступен — пользователь может скопировать вручную
    }
  }

  const handleRestoreCode = () => {
    const value = restoreCodeInput.trim()
    if (!value || !onRestoreCode) return
    onRestoreCode(value)
  }

  return (
    <div className="min-h-screen bg-[#050d0a] px-4 py-6 text-[#f1f6f2] sm:py-10">
      <div className="mx-auto w-full max-w-[720px]">
        <header className="rounded-2xl border border-[#d8b46a]/25 bg-[radial-gradient(circle_at_top,_#123326_0%,_#071711_70%)] px-5 py-6 text-center shadow-[0_18px_60px_rgba(0,0,0,0.35)] sm:px-8 sm:py-8">
          <div className="text-4xl font-black tracking-tight text-[#d8b46a] sm:text-5xl">
            1000 · Тысяча
          </div>
          <p className="mt-2 text-sm text-[#a3b9ae] sm:text-base">
            Локальная игра с двумя ботами. Без сервера и регистрации
          </p>
        </header>

        {autoRestoring && (
          <section className="mt-4 rounded-2xl border border-[#2b4a3c] bg-[#071711]/70 px-4 py-3 text-xs text-[#a3b9ae]">
            Проверяем облачную партию…
          </section>
        )}

        {(importError || importMessage) && (
          <section
            className={`mt-4 rounded-2xl border px-4 py-3 text-xs ${
              importError
                ? 'border-[#6b3535] bg-[#1f0d0d]/70 text-[#f0a3a3]'
                : 'border-[#2b5b42] bg-[#0b2018]/80 text-[#a8dcb9]'
            }`}
          >
            {importError ?? importMessage}
          </section>
        )}

        {savedGame && onContinue && (
          <section className="mt-4 rounded-2xl border border-[#d8b46a]/35 bg-[#0b2018]/90 p-4 sm:p-5">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div>
                <h2 className="text-base font-bold text-[#d8b46a]">
                  Продолжить партию
                </h2>
                <p className="mt-1 text-sm text-[#e7efe9]">
                  {savedGame.nickname} · раунд {savedGame.round}
                </p>
                <p className="mt-1 text-xs text-[#a3b9ae]">
                  {savedGame.scores
                    .map((entry) => `${entry.name}: ${entry.score}`)
                    .join(' · ')}
                </p>
              </div>
              <div className="flex flex-col items-stretch gap-2 sm:items-end">
                <button
                  type="button"
                  onClick={onContinue}
                  className="rounded-xl border border-[#d8b46a]/60 bg-[#d8b46a] px-4 py-2 text-sm font-bold text-[#12241b] transition hover:bg-[#e5c67f]"
                >
                  Продолжить
                </button>
                {onDeleteSaved && (
                  <button
                    type="button"
                    onClick={onDeleteSaved}
                    className="rounded-xl border border-[#476b59] px-3 py-1.5 text-xs font-semibold text-[#a3b9ae] transition hover:border-[#d8b46a]/50 hover:text-[#d8b46a]"
                  >
                    Удалить сохранение
                  </button>
                )}
              </div>
            </div>

            {(recoveryLink || recoveryCode) && (
              <div className="mt-4 border-t border-[#d8b46a]/10 pt-3">
                <div className="text-[11px] font-semibold uppercase tracking-wide text-[#8ba396]">
                  Код восстановления партии
                </div>
                <p className="mt-1 text-[11px] text-[#8ba396]">
                  Сохраните ссылку или код: по ним можно продолжить партию даже
                  после очистки данных браузера или на другом устройстве.
                </p>
                <div className="mt-2 flex flex-wrap gap-2">
                  {recoveryLink && (
                    <button
                      type="button"
                      onClick={() => void copyText(recoveryLink, 'link')}
                      className="rounded-lg border border-[#476b59] px-2.5 py-1.5 text-[11px] font-semibold text-[#d8b46a] transition hover:bg-[#d8b46a]/10"
                    >
                      {copied === 'link' ? 'Ссылка скопирована' : 'Скопировать ссылку'}
                    </button>
                  )}
                  {recoveryCode && (
                    <button
                      type="button"
                      onClick={() => void copyText(recoveryCode, 'code')}
                      className="rounded-lg border border-[#476b59] px-2.5 py-1.5 text-[11px] font-semibold text-[#d8b46a] transition hover:bg-[#d8b46a]/10"
                    >
                      {copied === 'code' ? 'Код скопирован' : 'Скопировать код'}
                    </button>
                  )}
                </div>
                {recoveryCode && (
                  <textarea
                    readOnly
                    value={recoveryCode}
                    rows={2}
                    onFocus={(event) => event.currentTarget.select()}
                    className="mt-2 w-full resize-none rounded-lg border border-[#2b4a3c] bg-[#0b1c15] px-2 py-1.5 font-mono text-[10px] text-[#a3b9ae] outline-none"
                  />
                )}
              </div>
            )}
          </section>
        )}

        {(onImportSaved || onRestoreCode) && (
          <section className="mt-4 rounded-2xl border border-[#2b4a3c] bg-[#071711]/70 p-4 sm:px-5 sm:py-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h2 className="text-sm font-bold text-[#e7efe9]">
                  Восстановить партию
                </h2>
                <p className="mt-1 text-[11px] text-[#8ba396]">
                  Из облака по коду/ссылке или импортом файла сохранения из D1.
                </p>
              </div>
              {onImportSaved && (
                <label className="cursor-pointer rounded-xl border border-[#d8b46a]/50 px-3 py-2 text-xs font-semibold text-[#d8b46a] transition hover:bg-[#d8b46a]/10">
                  Импортировать партию из файла
                  <input
                    type="file"
                    accept=".json,application/json"
                    className="sr-only"
                    onChange={(event) => {
                      const file = event.target.files?.[0]
                      event.target.value = ''
                      if (file) onImportSaved(file)
                    }}
                  />
                </label>
              )}
            </div>
            {onRestoreCode && (
              <div className="mt-3 flex flex-col gap-2 border-t border-[#d8b46a]/10 pt-3 sm:flex-row">
                <input
                  type="text"
                  value={restoreCodeInput}
                  onChange={(event) => setRestoreCodeInput(event.target.value)}
                  placeholder="Вставьте код восстановления или ссылку ?restore=…"
                  autoComplete="off"
                  className="min-w-0 flex-1 rounded-xl border border-[#2b4a3c] bg-[#0b1c15] px-3 py-2 text-xs text-[#f1f6f2] outline-none placeholder:text-[#6f8679] focus:border-[#d8b46a]/70"
                />
                <button
                  type="button"
                  disabled={!restoreCodeInput.trim() || restoringCode}
                  onClick={handleRestoreCode}
                  className="rounded-xl border border-[#d8b46a]/60 bg-[#d8b46a] px-3 py-2 text-xs font-bold text-[#12241b] transition hover:bg-[#e5c67f] disabled:cursor-not-allowed disabled:opacity-50"
                >
                  {restoringCode ? 'Восстанавливаем…' : 'Восстановить по коду'}
                </button>
              </div>
            )}
          </section>
        )}

        <section className="mt-4 rounded-2xl border border-[#d8b46a]/20 bg-[#071711]/85 p-4 sm:p-6">
          <label className="block">
            <span className="mb-1.5 block text-sm font-semibold text-[#e7efe9]">
              Ваше имя
            </span>
            <input
              type="text"
              value={name}
              maxLength={MAX_NAME_LENGTH}
              onChange={(event) => handleNameChange(event.target.value)}
              placeholder={DEFAULT_NAME}
              autoComplete="off"
              className="w-full rounded-xl border border-[#2b4a3c] bg-[#0b1c15] px-3 py-2.5 text-base text-[#f1f6f2] outline-none transition placeholder:text-[#6f8679] focus:border-[#d8b46a]/70 focus:ring-2 focus:ring-[#d8b46a]/20"
            />
            <span className="mt-1 block text-[11px] text-[#7f9789]">
              До {MAX_NAME_LENGTH} символов. По умолчанию — «{DEFAULT_NAME}».
            </span>
          </label>

          <div className="mt-5 border-t border-[#d8b46a]/10 pt-4">
            <label className="block">
              <span className="mb-1.5 block text-sm font-semibold text-[#e7efe9]">
                Оформление стола
              </span>
              <select
                value={activeDesign}
                onChange={(event) => {
                  const value = event.target.value
                  if (isTableDesign(value)) handleDesignChange(value)
                }}
                className="w-full rounded-xl border border-[#2b4a3c] bg-[#0b1c15] px-3 py-2.5 text-base text-[#f1f6f2] outline-none transition focus:border-[#d8b46a]/70 focus:ring-2 focus:ring-[#d8b46a]/20"
              >
                {DESIGN_OPTIONS.map((option) => (
                  <option key={option.value} value={option.value}>{option.label}</option>
                ))}
              </select>
              <span className="mt-1 block text-[11px] text-[#7f9789]">
                {activeDesignHint}. Выбор сохраняется и применяется сразу; переключить можно и в партии — в разделе «Правила».
              </span>
            </label>
          </div>

          <div className="mt-5 border-t border-[#d8b46a]/10 pt-4">
            <label className="block">
              <span className="mb-1.5 block text-sm font-semibold text-[#e7efe9]">
                Уведомления о пересдаче и росписи
              </span>
              <select
                value={redealNotifications}
                onChange={(event) => {
                  const value = event.target.value
                  if (value === 'off' || value === 'auto' || value === 'manual') {
                    handleRedealNotificationsChange(value)
                  }
                }}
                className="w-full rounded-xl border border-[#2b4a3c] bg-[#0b1c15] px-3 py-2.5 text-base text-[#f1f6f2] outline-none transition focus:border-[#d8b46a]/70 focus:ring-2 focus:ring-[#d8b46a]/20"
              >
                {REDEAL_NOTIFICATION_OPTIONS.map((option) => (
                  <option key={option.value} value={option.value}>{option.label}</option>
                ))}
              </select>
              <span className="mt-1 block text-[11px] text-[#7f9789]">
                Кто попросил пересдачу и почему, какие карты к этому привели, а также кто расписался и на каких условиях. Выбор сохраняется за вами; боты уведомлений не получают.
              </span>
            </label>
          </div>

          <div className="mt-5 border-t border-[#d8b46a]/10 pt-4">
            <h2 className="mb-2 text-sm font-bold uppercase tracking-wide text-[#a3b9ae]">
              Правила партии
            </h2>
            <GameRulesForm rules={rules} onChange={setRules} showPresets />
          </div>
        </section>

        <div className="sticky bottom-0 z-10 -mx-4 mt-4 border-t border-[#d8b46a]/25 bg-[#050d0a]/95 px-4 py-3 backdrop-blur sm:mx-0 sm:rounded-2xl sm:border sm:px-5">
          <button
            type="button"
            onClick={handleStart}
            className="w-full rounded-xl bg-[#d8b46a] px-4 py-3 text-base font-black text-[#12241b] shadow-[0_10px_30px_rgba(216,180,106,0.18)] transition hover:bg-[#e5c67f] active:translate-y-px"
          >
            Начать партию
          </button>

          <div className="mt-2 flex flex-wrap items-center justify-between gap-x-3 gap-y-1 text-[11px] text-[#8ba396]">
            <span>3 игрока: вы и два бота</span>
            <button
              type="button"
              onClick={handleReset}
              className="font-semibold text-[#a3b9ae] underline decoration-[#d8b46a]/40 underline-offset-2 transition hover:text-[#d8b46a]"
            >
              Сбросить настройки
            </button>
          </div>
          <p className="mt-1 text-center text-[11px] text-[#6f8679]">
            Прогресс сохраняется в браузере
          </p>
        </div>
      </div>
    </div>
  )
}
