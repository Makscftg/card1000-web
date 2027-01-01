import { useEffect, useMemo, useState } from 'react'
import { renderSVG } from 'uqr'

interface RecoveryLinkDialogProps {
  link: string | null
  code: string | null
  saved: boolean
  onClose: () => void
}

/**
 * Ссылка/код восстановления партии: копирование, системное «Поделиться»
 * (Telegram, почта, заметки и т.п.) и QR-код. Ничего не отправляет в сеть,
 * кроме самого браузерного share-меню.
 */
export default function RecoveryLinkDialog({
  link,
  code,
  saved,
  onClose,
}: RecoveryLinkDialogProps) {
  const [copied, setCopied] = useState<'link' | 'code' | null>(null)
  const [showQr, setShowQr] = useState(false)
  const [showCode, setShowCode] = useState(false)
  const [copyError, setCopyError] = useState<string | null>(null)
  const [shareError, setShareError] = useState<string | null>(null)

  const canShare =
    typeof navigator !== 'undefined' && typeof navigator.share === 'function'

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [onClose])

  const qrSvg = useMemo(() => {
    if (!link || !showQr) return null
    try {
      return renderSVG(link, {
        ecc: 'M',
        border: 2,
        pixelSize: 4,
        whiteColor: '#ffffff',
        blackColor: '#071711',
      })
    } catch {
      return null
    }
  }, [link, showQr])

  const copyText = async (value: string, kind: 'link' | 'code') => {
    setCopyError(null)
    try {
      await navigator.clipboard.writeText(value)
      setCopied(kind)
      window.setTimeout(() => setCopied(null), 1500)
    } catch {
      setCopyError('Не удалось скопировать автоматически — выделите текст в поле и скопируйте вручную.')
    }
  }

  const handleShare = async () => {
    if (!link || !canShare) return
    setShareError(null)
    try {
      await navigator.share({
        title: 'Тысяча — ссылка на партию',
        text: 'Ссылка, чтобы продолжить партию в «Тысяче»:',
        url: link,
      })
    } catch (error) {
      if (error instanceof Error && error.name === 'AbortError') return
      setShareError('Не удалось открыть меню «Поделиться» — скопируйте ссылку.')
    }
  }

  return (
    <div className="fixed inset-0 z-[300] flex items-center justify-center p-3 sm:p-4">
      <div
        className="absolute inset-0 bg-[#020906]/70 backdrop-blur-sm"
        onClick={onClose}
      />
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="recovery-dialog-title"
        className="relative z-10 max-h-[92dvh] w-full max-w-[390px] overflow-y-auto rounded-2xl border border-[#d8b46a]/30 bg-[#071711] p-4 text-[#f1f6f2] shadow-[0_24px_80px_rgba(0,0,0,0.55)] sm:p-5"
      >
        <div className="flex items-start justify-between gap-3">
          <div>
            <div className="text-[10px] font-semibold uppercase tracking-[0.14em] text-[#8ba396]">
              стол · партия
            </div>
            <h2
              id="recovery-dialog-title"
              className="mt-1 text-lg font-bold text-[#d8b46a]"
            >
              Ссылка на партию
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Закрыть"
            className="grid h-8 w-8 shrink-0 place-items-center rounded-lg border border-[#2b4a3c] text-lg leading-none text-[#a3b9ae] transition hover:border-[#d8b46a]/50 hover:text-[#d8b46a]"
          >
            ×
          </button>
        </div>

        <p className="mt-3 text-xs leading-relaxed text-[#a3b9ae]">
          Сохраните ссылку или отправьте себе в Telegram, почту или заметки:
          по ней можно продолжить партию на другом устройстве или после
          очистки данных браузера.
        </p>

        {!link ? (
          <div className="mt-4 rounded-xl border border-[#6b5b2b] bg-[#1c1608]/60 px-3 py-2.5 text-xs text-[#d8b46a]">
            Ссылка пока недоступна: облачное сохранение не настроено или
            партия ещё не успела создаться. Попробуйте открыть это окно чуть
            позже.
          </div>
        ) : (
          <>
            {!saved && (
              <div className="mt-3 rounded-xl border border-[#6b5b2b] bg-[#1c1608]/60 px-3 py-2.5 text-[11px] leading-relaxed text-[#d8b46a]">
                Облако ещё сохраняет партию. Ссылка заработает после первого
                успешного сохранения — обычно это пара секунд.
              </div>
            )}

            <textarea
              readOnly
              value={link}
              rows={4}
              aria-label="Ссылка для восстановления партии"
              onFocus={(event) => event.currentTarget.select()}
              className="mt-3 w-full resize-none rounded-xl border border-[#2b4a3c] bg-[#0b1c15] px-3 py-2 font-mono text-[10px] leading-relaxed text-[#d6e4dc] outline-none focus:border-[#d8b46a]/60"
            />

            <div className="mt-3 grid grid-cols-2 gap-2">
              <button
                type="button"
                onClick={() => void copyText(link, 'link')}
                className="rounded-xl border border-[#d8b46a]/60 bg-[#d8b46a] px-3 py-2 text-xs font-bold text-[#12241b] transition hover:bg-[#e5c67f]"
              >
                {copied === 'link' ? 'Ссылка скопирована' : 'Скопировать ссылку'}
              </button>
              {canShare ? (
                <button
                  type="button"
                  onClick={() => void handleShare()}
                  className="rounded-xl border border-[#476b59] px-3 py-2 text-xs font-semibold text-[#d8b46a] transition hover:border-[#d8b46a]/50 hover:bg-[#d8b46a]/10"
                >
                  Поделиться
                </button>
              ) : code ? (
                <button
                  type="button"
                  onClick={() => void copyText(code, 'code')}
                  className="rounded-xl border border-[#476b59] px-3 py-2 text-xs font-semibold text-[#d8b46a] transition hover:border-[#d8b46a]/50 hover:bg-[#d8b46a]/10"
                >
                  {copied === 'code' ? 'Код скопирован' : 'Скопировать код'}
                </button>
              ) : null}
            </div>

            {copyError && (
              <p className="mt-2 text-[11px] text-[#f0a3a3]">{copyError}</p>
            )}
            {shareError && (
              <p className="mt-2 text-[11px] text-[#f0a3a3]">{shareError}</p>
            )}

            <div className="mt-2 flex flex-wrap gap-2">
              <button
                type="button"
                onClick={() => setShowQr((value) => !value)}
                className="rounded-lg border border-[#2b4a3c] px-2.5 py-1.5 text-[11px] font-semibold text-[#a3b9ae] transition hover:border-[#d8b46a]/50 hover:text-[#d8b46a]"
              >
                {showQr ? 'Скрыть QR-код' : 'Показать QR-код'}
              </button>
              {code && (
                <button
                  type="button"
                  onClick={() => setShowCode((value) => !value)}
                  className="rounded-lg border border-[#2b4a3c] px-2.5 py-1.5 text-[11px] font-semibold text-[#a3b9ae] transition hover:border-[#d8b46a]/50 hover:text-[#d8b46a]"
                >
                  {showCode ? 'Скрыть код' : 'Код восстановления'}
                </button>
              )}
            </div>

            {showQr && (
              <div className="mt-3 rounded-xl border border-[#2b4a3c] bg-white p-2">
                {qrSvg ? (
                  <div
                    className="mx-auto w-[220px] max-w-full [&>svg]:h-auto [&>svg]:w-full"
                    aria-label="QR-код со ссылкой на партию"
                    dangerouslySetInnerHTML={{ __html: qrSvg }}
                  />
                ) : (
                  <p className="p-2 text-center text-xs text-[#12241b]">
                    Не удалось построить QR-код — скопируйте ссылку.
                  </p>
                )}
              </div>
            )}

            {showCode && code && (
              <div className="mt-2">
                <textarea
                  readOnly
                  value={code}
                  rows={3}
                  aria-label="Код восстановления партии"
                  onFocus={(event) => event.currentTarget.select()}
                  className="w-full resize-none rounded-xl border border-[#2b4a3c] bg-[#0b1c15] px-3 py-2 font-mono text-[10px] leading-relaxed text-[#a3b9ae] outline-none focus:border-[#d8b46a]/60"
                />
                <button
                  type="button"
                  onClick={() => void copyText(code, 'code')}
                  className="mt-1.5 rounded-lg border border-[#476b59] px-2.5 py-1.5 text-[11px] font-semibold text-[#d8b46a] transition hover:border-[#d8b46a]/50 hover:bg-[#d8b46a]/10"
                >
                  {copied === 'code' ? 'Код скопирован' : 'Скопировать код'}
                </button>
              </div>
            )}

            <p className="mt-3 text-[10px] leading-relaxed text-[#7f9789]">
              Ссылка работает, пока партия сохранена в облаке. Не публикуйте
              её: это ключ доступа к вашей партии.
            </p>
          </>
        )}

        <button
          type="button"
          onClick={onClose}
          className="mt-4 w-full rounded-xl border border-[#476b59] px-3 py-2 text-xs font-semibold text-[#e7efe9] transition hover:border-[#d8b46a]/50 hover:text-[#d8b46a]"
        >
          Продолжить игру
        </button>
      </div>
    </div>
  )
}
