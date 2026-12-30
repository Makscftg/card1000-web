# История партий в Cloudflare D1 (задача 10)

Игра остаётся local-first: React SPA на GitHub Pages, движок и состояние — в
браузере. Дополнительно клиент может отправлять историю партии (раунды и логи)
в отдельный Cloudflare Worker API с базой D1. Без `VITE_SYNC_API_URL`
синхронизация полностью выключена: сеть и новые ключи `localStorage` не
используются, игра работает как раньше.

В MVP нет пользовательских аккаунтов, экрана «История партий», синхронизации
между устройствами и доступа к чужим партиям. `playerId` — анонимный UUID из
`localStorage`, `gameId` — UUID партии, который генерирует sync-слой (не
`state.id` движка, там всегда `local`).

## Компоненты

- `src/local/cloudSync.ts` — идентификаторы, outbox, `log_key`, отправка
  батчами, backoff.
- `src/local/useGameSync.ts` — хук в `GameScreen`: debounce, немедленная
  отправка на смене раунда/финале/`online`, обработка ошибок только через
  `console`.
- `worker/` — Worker `card1000-api` (TypeScript), миграции D1,
  `wrangler.toml`.
- `docs/cloud-d1.md` — этот файл.

## Ключи localStorage

| Ключ | Назначение |
|------|------------|
| `card1000:syncPlayerId` | Анонимный UUID игрока. Создаётся один раз. |
| `card1000:sync:active` | `{ gameId, createdAt }` активной партии. При продолжении сохранения (`card1000:save`) `gameId` переиспользуется; при новой партии генерируется новый. Очищается после успешной отправки финала. |
| `card1000:sync:outbox` | Очередь отправки: `{ version: 1, games: { [gameId]: { player, game, rounds, logs, roundCursor, rev, syncedRev } } }`. |
| `card1000:save` | Существующее автосохранение партии (v3), не менялось. |

Outbox хранит **все** новые раунды отдельно от `scoreHistory` (в UI и
сохранении остаются последние 12 записей). Для старого сохранения без
sync-состояния при первом продолжении подхватываются доступные 12 раундов.

Логи движка в сохранении обрезаются до 200 (`MAX_SAVED_LOGS`), поэтому:

- при первом снимке/после перезагрузки в очередь попадают последние 200 логов;
- дальше при каждом изменении состояния отправляется новый хвост с
  перекрытием 20 записей;
- дубли безопасно игнорируются сервером по `log_key`.

`log_key` — детерминированный хеш записи лога на клиенте
(`computeLogKey` в `cloudSync.ts`, два cyrb53 = 106 бит в hex) от
`[timestamp, playerId, action, description, data]`.

## Поток синхронизации

1. `GameScreen` подключает `useGameSync`. Если `VITE_SYNC_API_URL` пуст —
   хук ничего не делает.
2. При монтировании создаётся/читается `playerId` и выбирается `gameId`
   (новый или из `card1000:sync:active` при продолжении).
3. На каждое изменение состояния `enqueueSnapshot` обновляет метаданные
   партии, добавляет новые раунды и логи в `card1000:sync:outbox`.
   Локальная запись в outbox синхронная (при переполнении `localStorage`
   ошибка только логируется, игра не ломается; очень длинная офлайн-сессия
   может упереться в квоту ~5 МБ — тогда в outbox останется последний
   успешно сохранённый снимок, а игра продолжит работать).
4. Отправка:
   - debounce 1.5 с (таймер не отодвигается при непрерывных ходах ботов);
   - немедленно при смене `roundNumber`, завершении партии и событии `online`;
   - очередь режется на батчи ≤ ~220 КБ, ≤ 200 раундов и ≤ 500 логов;
   - при ошибке — экспоненциальный backoff 2/5/10/30/60 с; при `online`
     backoff сбрасывается;
   - ошибки не показываются пользователю, пишутся в `console.warn('[sync] ...')`;
   - при размонтировании делается попытка дослать outbox.
5. После успешного ответа из outbox удаляются только реально отправленные
   раунды/логи; изменения, пришедшие во время запроса, сохраняются и уходят
   следующим батчем. После финала и пустого outbox запись игры удаляется,
   `card1000:sync:active` очищается.

## Схема D1 (`worker/migrations/0001_init.sql`, `0002_game_snapshots.sql`)

```sql
players(
  id TEXT PRIMARY KEY,
  nickname TEXT,
  created_at INTEGER,
  last_seen_at INTEGER
)

games(
  id TEXT PRIMARY KEY,
  player_id TEXT,
  nickname TEXT,
  rules_json TEXT,
  status TEXT,
  started_at INTEGER,
  finished_at INTEGER,
  updated_at INTEGER,
  round_count INTEGER,
  final_scores_json TEXT,
  winner_nickname TEXT,
  client_version TEXT
)

game_rounds(
  game_id TEXT,
  round_number INTEGER,
  scores_json TEXT,
  marks_json TEXT,
  write_off_limit INTEGER DEFAULT 0,
  recorded_at INTEGER,
  PRIMARY KEY (game_id, round_number)
)

game_logs(
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  game_id TEXT,
  log_key TEXT,
  ts INTEGER,
  player_id TEXT,
  action TEXT,
  description TEXT,
  data_json TEXT,
  created_at INTEGER,
  UNIQUE (game_id, log_key)
)
```

```sql
-- 0002_game_snapshots.sql
game_snapshots(
  game_id TEXT PRIMARY KEY,
  player_id TEXT,
  saved_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  save_json TEXT NOT NULL,
  client_version TEXT
)
```

Индексы: `games(player_id, updated_at DESC)`, `game_logs(game_id, ts)` и
`game_snapshots(player_id, updated_at DESC)`.
`rules_json` — `GameState.rules`; `scores_json` — `{ [playerId]: score }`;
`marks_json` — `{ [playerId]: RoundMark }`; `final_scores_json` — на финале
`{ [playerId]: { nickname, score } }`, пока партия идёт — `NULL`;
`data_json` — `GameLogEntry.data`.

`game_snapshots.save_json` хранит полный снимок активной партии в формате
`SavedGame` v3 (`version`, `savedAt`, `config`, `state`, `scoreHistory`, логи
обрезаны до последних 200). Клиент отправляет его в `POST
/api/games/:gameId/snapshot` после синхронизации метаданных/раундов/логов;
при обрыве связи снапшот остаётся в outbox и досылается вместе с остальной
очередью. Это позволяет восстановить точную руку, прикуп и фазу раунда.
Для старых партий без снапшота работает восстановление по `game_rounds` и
логам (счёт, метки, история и правила сохраняются, текущий раунд
пересдаётся заново).

Идемпотентность на сервере:

- `players` — upsert (`nickname`, `last_seen_at`), `created_at` сохраняется;
- `games` — upsert; владелец проверяется отдельно (чужой `playerId` → 409);
  статус `finished` не откатывается, `finished_at` не затирается, `round_count`
  не уменьшается;
- `game_rounds` — upsert по `(game_id, round_number)`;
- `game_logs` — `INSERT OR IGNORE`, дубли по `(game_id, log_key)` не считаются
  в `savedLogs`;
- записи идут чанками по 50 statements через `env.DB.batch`.

## Worker API

Base URL — например `http://localhost:8787` или
`https://card1000-api.<subdomain>.workers.dev`.

CORS разрешён только для `https://makscftg.github.io` и
`http://localhost:3100` (OPTIONS preflight поддерживается). Запросы без
заголовка `Origin` (curl) разрешены; чужой `Origin` получает 403.

### `GET /api/health`

```bash
curl -s http://localhost:8787/api/health
```

```json
{ "ok": true, "serverTime": 1798384847518, "db": "ok" }
```

### `POST /api/games/:gameId/sync`

Тело ≤ 256 КБ; `gameId` в пути — UUID; `player.id === game.playerId`.
`rounds` — до 500, `logs` — до 1000 за запрос. Ответ:

```json
{
  "ok": true,
  "savedLogs": 42,
  "savedRounds": 3,
  "serverTime": 1798385069985
}
```

Пример запроса (подставьте свои UUID):

```bash
GAME_ID="e996f09a-4865-4d79-b73b-761f79552cc4"
PLAYER_ID="9063a7a0-4f17-4475-8e26-4ae7db478400"

curl -s -X POST "http://localhost:8787/api/games/$GAME_ID/sync" \
  -H "Content-Type: application/json" \
  -H "Origin: http://localhost:3100" \
  -d '{
    "player": { "id": "'$PLAYER_ID'", "nickname": "Вы" },
    "game": {
      "playerId": "'$PLAYER_ID'",
      "nickname": "Вы",
      "rules": { "maxPlayers": 3, "winScore": 1000 },
      "status": "playing",
      "startedAt": 1798385069946,
      "finishedAt": null,
      "updatedAt": 1798385069985,
      "roundCount": 1,
      "finalScores": null,
      "winnerNickname": null,
      "clientVersion": "1.0.0"
    },
    "rounds": [
      {
        "roundNumber": 1,
        "scores": { "you": 0, "bot_1": 0, "bot_2": 0 },
        "marks": { "you": {}, "bot_1": {}, "bot_2": {} },
        "writeOffLimit": 3,
        "recordedAt": 1798385069985
      }
    ],
    "logs": [
      {
        "logKey": "abc123...",
        "ts": 1798385069990,
        "playerId": "you",
        "action": "BID",
        "description": "Player you bid 100",
        "data": { "amount": 100 }
      }
    ]
  }'
```

Повторная отправка того же тела безопасна: `savedLogs` станет `0`,
`game_rounds` перезапишутся теми же значениями.

Ошибки: `{ "ok": false, "error": "..." }` с кодами 400 (валидация/JSON),
403 (Origin), 404, 405, 409 (партия принадлежит другому `playerId`),
413 (тело > 256 КБ), 500 (ошибка БД/Worker).

### `POST /api/games/:gameId/snapshot`

Тело ≤ 256 КБ: `player` (`id`, `nickname`) и `snapshot` — объект сохранения
v3 (`savedAt`, `config`, `state`, `scoreHistory`). Партия должна уже
существовать и принадлежать `player.id` (иначе 404/409). Ответ:

```json
{ "ok": true, "savedAt": 1798527512832, "serverTime": 1798527513000 }
```

### `GET /api/history?playerId=<uuid>&limit=<1..100>`

По умолчанию `limit=20`, максимум 100. Возвращает метаданные партий без
раундов и логов (новые сверху):

```bash
curl -s "http://localhost:8787/api/history?playerId=$PLAYER_ID&limit=10"
```

```json
{
  "ok": true,
  "playerId": "9063a7a0-4f17-4475-8e26-4ae7db478400",
  "games": [
    {
      "id": "e996f09a-4865-4d79-b73b-761f79552cc4",
      "playerId": "9063a7a0-4f17-4475-8e26-4ae7db478400",
      "nickname": "Вы",
      "rules": { "...": "..." },
      "status": "finished",
      "startedAt": 1798385069946,
      "finishedAt": 1798385200000,
      "updatedAt": 1798385200000,
      "roundCount": 18,
      "finalScores": { "you": { "nickname": "Вы", "score": 1005 } },
      "winnerNickname": "Вы",
      "clientVersion": "1.0.0"
    }
  ],
  "serverTime": 1798385201000
}
```

### `GET /api/games/:gameId?playerId=<uuid>&logLimit=<n>&logOffset=<n>`

Только для владельца `playerId` (иначе 404). Возвращает метаданные, все
раунды, логи (по умолчанию `logLimit=2000`, максимум 10000; пагинация
`logOffset`) и `snapshot` (полный `SavedGame` v3 или `null`, если его ещё
нет). Поле `logsTotal` — общее число логов в БД.

```bash
curl -s "http://localhost:8787/api/games/$GAME_ID?playerId=$PLAYER_ID&logLimit=50"
```

```json
{
  "ok": true,
  "game": { "id": "...", "status": "finished", "roundCount": 18, "...": "..." },
  "rounds": [
    {
      "roundNumber": 1,
      "scores": { "you": 0, "bot_1": 0, "bot_2": 0 },
      "marks": { "you": {}, "bot_1": {}, "bot_2": {} },
      "writeOffLimit": 3,
      "recordedAt": 1798385069985
    }
  ],
  "logs": [
    {
      "id": 1,
      "logKey": "abc123...",
      "ts": 1798385069990,
      "playerId": "you",
      "action": "BID",
      "description": "Player you bid 100",
      "data": { "amount": 100 },
      "createdAt": 1798385070000
    }
  ],
  "logsTotal": 1234,
  "logOffset": 0,
  "logLimit": 50,
  "serverTime": 1798385201000
}
```

## Восстановление партии из D1

```bash
# Собрать файл восстановления из облачной партии (gameId/playerId — UUID из D1)
npm run restore:d1 -- \
  --game-id <GAME_ID> \
  --player-id <PLAYER_ID> \
  --out /tmp/card1000-restore.json

# Если нет прямого доступа к Worker, можно передать сохранённый ответ API:
# curl -s "https://card1000-api.nvtgcbot.workers.dev/api/games/<GAME_ID>?playerId=<PLAYER_ID>&logLimit=10000" -o /tmp/game.json
# npm run restore:d1 -- --input /tmp/game.json --out /tmp/card1000-restore.json
```

Затем открыть игру → на экране настроек «Импортировать партию из файла» →
выбрать `card1000-restore.json` → «Продолжить». Файл имеет формат
`card1000-restore-v1`: `{ format, savedGame, sync: { playerId, gameId }, notes? }`;
импорт записывает `card1000:save`, `card1000:syncPlayerId` и
`card1000:sync:active`, чтобы продолжение синхронизировалось в ту же партию.

- Если в D1 есть `snapshot` — восстанавливается точное состояние (рука,
  прикуп, фаза).
- Если снапшота нет (партии до миграции `0002`) — восстанавливаются правила,
  счёт, метки, номер раунда и история, а текущий раунд пересдаётся заново.

Автоматизация на экране настроек:

- Если `card1000:save` пропал, но остались `card1000:syncPlayerId` и
  `card1000:sync:active`, игра сама проверяет локальный outbox и облако и
  предлагает восстановленную партию (точный снапшот).
- В карточке активной партии показывается **код восстановления** и ссылка
  `…?restore=…` — их можно сохранить и открыть на другом устройстве или после
  полной очистки данных браузера. Код содержит `playerId` и `gameId`.
- Повторный импорт того же файла ничего не меняет; если файл старее локальной
  партии или относится к другой партии, игра предупреждает и спрашивает
  подтверждение перед заменой сохранения.
- Во время партии внизу слева показывается статус облачного сохранения
  («сохраняем…», «сохранено ЧЧ:ММ:СС», «ошибка сети, повторим…»).

Проверка сохранённого снапшота:

```bash
npm run verify:d1 -- --game-id <GAME_ID> --player-id <PLAYER_ID>
# или по сохранённому ответу API:
# npm run verify:d1 -- --input /tmp/game.json
```

Скрипт проверяет наличие и валидность `SavedGame` v3, совпадение статуса,
раунда, последней строки `game_rounds` и что в колоде 24 уникальные карты
(руки + прикуп + взятки).

## Локальная разработка и проверки

```bash
cd /home/user/opencode/card1000-web

# 1. Локальная D1 и миграция (данные в worker/.wrangler/state)
npx wrangler d1 migrations apply card1000_history --local -c worker/wrangler.toml

# 2. Worker на http://localhost:8787 (локальная D1)
npx wrangler dev -c worker/wrangler.toml --port 8787

# 3. В другом терминале: клиент + API (порт 3100 разрешён в CORS)
VITE_SYNC_API_URL=http://localhost:8787 npm run dev

# 4. Автоматический smoke: старт → раунды → офлайн-очередь → финал →
#    дубли → валидация (нужен запущенный Worker)
npm run smoke:sync
npm run smoke:restore # без Worker: снапшот, история, импорт

# 4b. Восстановление из D1 (локально или через боевой API)
npm run smoke:restore

# 5. Проверки типов/сборки
npm run typecheck
npm run typecheck:worker
npm run build
npm run smoke:engine
npm run smoke:bots
```

Локальные данные D1 можно посмотреть через `wrangler d1 execute --local`
(примеры ниже) или удалить, сбросив каталог `worker/.wrangler/state` и заново
применив миграцию.

## Деплой в Cloudflare (выполнять только с разрешения)

1. Создать D1 (один раз):

   ```bash
   npx wrangler d1 create card1000_history
   ```

   Из вывода скопировать `database_id` в `worker/wrangler.toml` вместо
   плейсхолдера `00000000-0000-0000-0000-000000000000`.

2. Применить миграции к удалённой базе:

   ```bash
   npx wrangler d1 migrations apply card1000_history --remote -c worker/wrangler.toml
   ```

   Проверить применённые миграции:

   ```bash
   npx wrangler d1 migrations list card1000_history --remote -c worker/wrangler.toml
   ```

3. Задеплоить Worker:

   ```bash
   npx wrangler deploy -c worker/wrangler.toml
   ```

   Wrangler напечатает URL вида
   `https://card1000-api.<subdomain>.workers.dev`. Проверка:

   ```bash
   curl -s https://card1000-api.<subdomain>.workers.dev/api/health
   ```

4. В GitHub-репозитории `Makscftg/card1000-web`: **Settings → Secrets and
   variables → Actions → Variables → New repository variable**:
   `VITE_SYNC_API_URL` = URL Worker (без завершающего `/`). Workflow
   `.github/workflows/deploy.yml` передаёт эту переменную в `npm run build`.
   Если переменная не задана — значение пустое, синхронизация на Pages
   выключена.

5. После push в `main` дождаться деплоя GitHub Pages. При необходимости
   обновить `ALLOWED_ORIGINS` в `worker/src/index.ts`, если меняется адрес
   фронтенда.

## Разбор ошибок и данных в D1

### Где искать логи Worker

- В реальном времени: `npx wrangler tail card1000-api --format pretty`
  (или `npx wrangler tail -c worker/wrangler.toml`).
- Cloudflare Dashboard → Workers & Pages → `card1000-api` → Logs / Log stream
  (для продакшена; при включённом `[observability]`).
- В логах ищем `[card1000-api] request failed` — там `method`, `path`,
  `error`. Ошибки валидации возвращаются клиенту как JSON с текстом
  `error`; на клиенте смотрим `console.warn('[sync] ...')` в DevTools.
- Локально: вывод `wrangler dev` и Local Explorer
  (`http://127.0.0.1:8787/cdn-cgi/local/explorer/api`).

### Команды `wrangler d1 execute`

Для удалённой базы добавляйте `--remote`; для локальной — `--local`.
Конфиг указывайте явно из корня проекта:

```bash
npx wrangler d1 execute card1000_history --remote -c worker/wrangler.toml \
  --command "SELECT id, player_id, nickname, status, round_count, finished_at, winner_nickname, updated_at FROM games ORDER BY updated_at DESC LIMIT 20"
```

Частые запросы:

```sql
-- Все партии игрока
SELECT id, status, round_count, started_at, finished_at, winner_nickname, updated_at
FROM games
WHERE player_id = 'PLAYER_ID'
ORDER BY updated_at DESC
LIMIT 20;

-- Метаданные конкретной партии
SELECT id, player_id, nickname, status, round_count, started_at, finished_at,
       updated_at, final_scores_json, winner_nickname, client_version
FROM games
WHERE id = 'GAME_ID';

-- Все раунды партии
SELECT round_number, scores_json, marks_json, write_off_limit, recorded_at
FROM game_rounds
WHERE game_id = 'GAME_ID'
ORDER BY round_number;

-- Сколько раундов и логов дошло
SELECT
  (SELECT COUNT(*) FROM game_rounds WHERE game_id = 'GAME_ID') AS rounds,
  (SELECT COUNT(*) FROM game_logs WHERE game_id = 'GAME_ID') AS logs;

-- Последние 50 логов
SELECT id, ts, player_id, action, description, data_json
FROM game_logs
WHERE game_id = 'GAME_ID'
ORDER BY ts DESC, id DESC
LIMIT 50;

-- Какие действия были в партии
SELECT action, COUNT(*) AS count
FROM game_logs
WHERE game_id = 'GAME_ID'
GROUP BY action
ORDER BY count DESC;

-- Проверка, что дублей логов нет (должно вернуть 0 строк)
SELECT log_key, COUNT(*) AS count
FROM game_logs
WHERE game_id = 'GAME_ID'
GROUP BY log_key
HAVING count > 1;

-- Игрок
SELECT id, nickname, created_at, last_seen_at
FROM players
WHERE id = 'PLAYER_ID';
```

### Что смотреть при проблемах

- Партия не появилась: на клиенте есть ли ключ `card1000:syncPlayerId` и
  `card1000:sync:outbox`; в консоли ошибки `[sync]`; в `GET /api/health`
  отвечает ли Worker; в `wrangler tail` — 400/409/413/500.
- Партия есть, но не финальная: `games.status`, `finished_at`,
  `winner_nickname`, `final_scores_json`, `round_count`; сравнить с
  последним `round_number` в `game_rounds` (финальная строка истории имеет
  номер `round_count + 1`).
- Раунды не все: `COUNT(*) FROM game_rounds` против `round_count`; проверить
  `round_number` по порядку (ключ `PRIMARY KEY` отсекает дубли, но не
  пропускает новые).
- Логи не все/дубли: `logsTotal`, последние `ts`, `action`, `description`;
  `log_key` уникален в рамках `game_id`. При обрыве связи outbox повторяет
  отправку с перекрытием — число логов не должно уменьшаться.
- 413: клиент режет батч по ~220 КБ, но если один лог/правила огромные —
  смотреть `wrangler tail` и размер тела; лимит сервера 256 КБ.
- 409: `games.player_id` не совпадает с `player.id` из запроса — обычно
  сменился `localStorage`/`playerId` при том же `gameId`.
- 403: `Origin` не в `ALLOWED_ORIGINS` (например, открыли фронт не на
  `https://makscftg.github.io` и не на `http://localhost:3100`).

### Сброс локальной синхронизации для теста

В DevTools → Application → Local Storage удалить
`card1000:syncPlayerId`, `card1000:sync:active`, `card1000:sync:outbox`
(саму партию `card1000:save` можно оставить). Следующий запуск создаст новые
UUID; старые записи в D1 останутся, их можно найти по старому `playerId`.
