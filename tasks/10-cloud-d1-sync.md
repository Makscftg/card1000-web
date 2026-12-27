# Задача 10 — История партий и логи в Cloudflare D1

**Status:** `[x] done`
**Зависит от:** 08

## Цель

Сохранять историю партий (метаданные, все раунды, логи движка) в Cloudflare
Worker API + D1. Игра остаётся local-first и полностью играбельной офлайн; без
`VITE_SYNC_API_URL` синхронизация выключена. Без аккаунтов, UI истории и
доступа к чужим партиям.

## Что сделано

- `worker/` — Worker `card1000-api`: `wrangler.toml`, миграция
  `migrations/0001_init.sql` (`players`, `games`, `game_rounds`, `game_logs`,
  индексы), API:
  - `GET /api/health`
  - `POST /api/games/:gameId/sync` — идемпотентный батч, лимит тела 256 КБ,
    до 500 раундов и 1000 логов за запрос, чанки через `env.DB.batch`,
    `INSERT OR IGNORE` для логов, upsert игрока/партии/раундов;
  - `GET /api/history?playerId=&limit=`
  - `GET /api/games/:gameId?playerId=&logLimit=&logOffset=` (только владелец);
  - CORS только `https://makscftg.github.io` и `http://localhost:3100`.
- `src/local/cloudSync.ts` — `playerId`, `gameId` (новый на партию,
  сохраняется при продолжении), outbox в `localStorage`, все новые раунды,
  инкрементальные логи с перекрытием, детерминированный `log_key`, батчи
  ≤ ~220 КБ, backoff, устойчивость к ошибкам `localStorage`/сети.
- `src/local/useGameSync.ts` — debounce 1.5 с, немедленная отправка на смене
  раунда/финале/`online`, досылка при размонтировании; ошибки только в
  `console.warn`.
- `src/local/roundHistory.ts` — общий `buildHistoryEntry` для `useLocalGame`
  и sync-слоя (поведение сохранения v3 не менялось).
- `src/App.tsx` — подключён `useGameSync`; UI и дизайны не менялись.
- `src/vite-env.d.ts`, `.env.example`, `package.json`
  (`typecheck:worker`, `smoke:sync`), `.github/workflows/deploy.yml` —
  передача `VITE_SYNC_API_URL` из переменной репозитория в сборку.
- `scripts/sync-smoke.ts` — локальный smoke клиента + Worker + D1.
- `docs/cloud-d1.md` — схема, sync-поток, outbox, деплой, SQL/curl/логи.

## Проверки

- `npm run typecheck`, `npm run typecheck:worker`, `npm run build` — ок.
- `npm run smoke:engine` — ок.
- `npm run smoke:bots` — ок (известный нестабильный тест длинной партии;
  повторный прогон прошёл).
- Локальный Worker + локальная D1 (`wrangler dev` + миграция `--local`),
  `npm run smoke:sync` — все проверки прошли: health/CORS, старт партии,
  несколько раундов, финал, идемпотентность (повторный sync: `savedLogs=0`),
  офлайн-очередь и backoff, ошибки 400/403/404/409/413/405.
- Проверено в Firefox: с `VITE_SYNC_API_URL` партия стартует, данные уходят в
  локальную D1; после F5 «Продолжить» сохраняет тот же `gameId`. Без
  `VITE_SYNC_API_URL` sync-ключи не создаются, запросов к `/api/` нет.

## Деплой

- Удалённая D1 `card1000_history` создана в регионе EEUR:
  `a9d5cc07-d76e-448e-92ab-fb0b899ac4e3`; ID вписан в
  `worker/wrangler.toml`.
- Миграция `0001_init.sql` применена через `wrangler d1 migrations apply
  --remote`.
- Worker `card1000-api` задеплоен: <https://card1000-api.nvtgcbot.workers.dev>.
- GitHub Actions variable `VITE_SYNC_API_URL` =
  `https://card1000-api.nvtgcbot.workers.dev`.
- Проверено на remote: health 200, sync → `savedLogs: 2`, повторный sync →
  `savedLogs: 0`, чтение партии/истории, 404 чужому `playerId`, CORS для
  `https://makscftg.github.io`; тестовые строки удалены из D1.
- Commit и push в `main` выполнены.
