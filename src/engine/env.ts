/**
 * Безопасный доступ к «env» в браузере.
 *
 * В Node-сборке strategy.ts читал настройки из переменных окружения. В
 * браузере их обычно нет, поэтому возвращаем пустой объект и используем
 * значения по умолчанию. Если окружение всё же предоставляет объект env
 * (например, тесты в Node), значения будут прочитаны.
 */
type EnvLike = { process?: { env?: Record<string, string | undefined> } }

const globalProcess = (globalThis as EnvLike).process

export const env: Record<string, string | undefined> = globalProcess?.env ?? {}

/** Парсит число из env с запасным значением. */
export function envNumber(name: string, fallback: number): number {
  const raw = env[name]
  if (raw === undefined || raw === '') return fallback
  const value = Number(raw)
  return Number.isFinite(value) ? value : fallback
}
