export interface RecoveryInfo {
  playerId: string
  gameId: string
}

const CODE_PREFIX = 'card1000-restore:'
const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

function toBase64Url(text: string): string {
  const bytes = new TextEncoder().encode(text)
  let binary = ''
  for (const byte of bytes) binary += String.fromCharCode(byte)
  return btoa(binary)
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/g, '')
}

function fromBase64Url(value: string): string {
  const padded = value.replace(/-/g, '+').replace(/_/g, '/')
  const withPadding = padded + '='.repeat((4 - (padded.length % 4)) % 4)
  const binary = atob(withPadding)
  const bytes = Uint8Array.from(binary, (char) => char.charCodeAt(0))
  return new TextDecoder().decode(bytes)
}

function validInfo(value: unknown): RecoveryInfo | null {
  if (!value || typeof value !== 'object') return null
  const raw = value as Record<string, unknown>
  const playerId = raw.p ?? raw.playerId
  const gameId = raw.g ?? raw.gameId
  if (
    typeof playerId !== 'string' ||
    typeof gameId !== 'string' ||
    !UUID_RE.test(playerId) ||
    !UUID_RE.test(gameId)
  ) {
    return null
  }
  return { playerId, gameId }
}

/** Компактный код восстановления (playerId + gameId). */
export function encodeRecoveryCode(info: RecoveryInfo): string {
  if (!UUID_RE.test(info.playerId) || !UUID_RE.test(info.gameId)) {
    throw new Error('Некорректные идентификаторы для кода восстановления')
  }
  const payload = JSON.stringify({ v: 1, p: info.playerId, g: info.gameId })
  return `${CODE_PREFIX}${toBase64Url(payload)}`
}

/** Принимает код, ссылку `?restore=...` или полный URL. */
export function parseRecoveryCode(input: string): RecoveryInfo {
  let raw = input.trim()
  if (!raw) throw new Error('Код восстановления пуст')
  if (/^https?:\/\//i.test(raw) || raw.includes('?') || raw.startsWith('/')) {
    try {
      const url = new URL(raw, 'https://local.invalid')
      const param = url.searchParams.get('restore')
      if (param) raw = param.trim()
    } catch {
      // оставляем как есть — ниже разберём как код
    }
  }
  if (raw.includes('?restore=')) {
    const index = raw.indexOf('?restore=')
    raw = decodeURIComponent(raw.slice(index + '?restore='.length).split('&')[0])
  }
  if (raw.startsWith(CODE_PREFIX)) raw = raw.slice(CODE_PREFIX.length)
  let decoded: string
  try {
    decoded = fromBase64Url(raw)
  } catch {
    throw new Error('Код восстановления повреждён')
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(decoded)
  } catch {
    throw new Error('Код восстановления повреждён')
  }
  const info = validInfo(parsed)
  if (!info) throw new Error('Код восстановления не содержит корректных UUID')
  return info
}

/** Ссылка на игру, которая сразу предложит восстановить партию. */
export function buildRecoveryLink(
  info: RecoveryInfo,
  locationLike?: { origin: string; pathname: string }
): string {
  const code = encodeRecoveryCode(info)
  const loc =
    locationLike ??
    (typeof window !== 'undefined'
      ? { origin: window.location.origin, pathname: window.location.pathname }
      : null)
  if (!loc) return code
  return `${loc.origin}${loc.pathname}?restore=${encodeURIComponent(code)}`
}
