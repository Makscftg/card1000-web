# HANDOFF — card1000-web

Компактная точка входа для нового диалога. Читать вместо истории чата.

## Текущее состояние (дизайн v2 + классика + компактный «Эскиз»)

- Восстановление партий из D1 (задача 11): миграция `0002_game_snapshots.sql`
  (`game_snapshots`), `POST /api/games/:id/snapshot`, поле `snapshot` в
  `GET /api/games/:id`; клиентский outbox отправляет полный `SavedGame` v3
  после метаданных/раундов/логов. Экран настроек — кнопка «Импортировать
  партию из файла»; `npm run restore:d1` собирает бандл `card1000-restore-v1`
  (точный снапшот или восстановление по истории с пересдачей текущего раунда);
  `npm run smoke:restore` — проверки без сети. Подробности — в
  `docs/cloud-d1.md`.
- Автоматизация восстановления: авто-восстановление при оставшихся sync-ключах
  (outbox-снапшот или облако), код/ссылка `?restore=…`
  (`src/local/recoveryCode.ts`), защита от повторного/устаревшего импорта
  (`src/local/importDecision.ts`), индикатор облачного сохранения в игре
  (`CloudStatusBadge` + статус из `useGameSync`), `src/local/cloudRestore.ts`,
  `npm run verify:d1` (`scripts/verify-snapshot.ts`).

- Доступны два оформления стола: «Компактный (эскиз)» (по умолчанию) и «Новый» (`src/local/design.ts`, ключ `localStorage` `card1000:design` = `sketch` | `modern`). Классический вариант удалён из кода и из списка выбора. CSS подключается условно через `<style id="tt-design-style">` (`?inline`): для `sketch` — `table.css` + `table-sketch.css`, для `modern` — только `table.css`.
- «Компактный (эскиз)»: `src/pages/GameTableSketch.tsx` + `src/table-sketch.css` (подключается поверх `table.css` только для `sketch`). Вся раскладка на виртуальном холсте 390×844 (портрет) / 844×390 (ландшафт) через `--u = min(100vw/база, 100dvh/база)`. В портрете одна колонка (шапка → соперники → стол → рука/док), в ландшафте три колонки (соперники слева, стол в центре, док справа, рука внизу). Благодаря масштабированию обычный мобильный режим и «версия для ПК» (CSS-ширина ~980) выглядят на телефоне одинаково; прокрутки стола нет. Drawer/финал масштабируются через `zoom: uiScale`. Кнопка «⋯» в шапке открывает меню с правилами и новой партией. Холст центрируется по горизонтали (`flex-direction: row` у `.tt-root.tt-sketch`: базовый `.tt-root` задаёт колонку, из-за чего холст прилипал влево).
- Просмотр последней взятки: в шапке обоих столов есть кнопка «Взятка», в drawer — вкладка «Взятка» (`src/components/LastTrickView.tsx`, `src/local/lastTrick.ts`) с картами, победителем, очками и марьяжем. Показывается ровно одна — последняя — взятка: в текущем раунде это последняя завершённая из `state.tricks`; если в текущем раунде взяток ещё не было (торги/прикуп/снос/заказ или первая взятка ещё разыгрывается), показывается последняя взятка прошлого раунда. Как только в новом раунде завершается первая взятка, она сменяет прошлую, затем показывается каждая следующая. При завершении раунда движок сохраняет последнюю взятку в `state.previousRoundLastTrick` (`RoundLastTrick`). Роспись без взяток прошлую взятку не затирает. Игра при открытом просмотре не останавливается.
- Автопоказ последней взятки после каждого завершения (2 с, как и раньше) теперь привязан к ключу «раунд + номер взятки + прошлый/текущий раунд» из `getLatestTrick`, а не к росту `state.tricks.length`. Поэтому восьмая взятка, после которой движок сразу начинает следующий раунд, тоже показывается 2 с: оверлей рисуется в зоне стола даже в фазе торгов нового раунда (`data-showing-last-trick="1"`) с подписью «Взятка 8 из 8 · раунд N», затем исчезает; боты при этом продолжают игру. После первой взятки нового раунда автопоказ работает по-прежнему.
- Прикуп в фазе `talon_open` по умолчанию показывается всем игрокам открытыми картами (настройка партии `showTalonToAll`, по умолчанию включена, можно отключить — тогда тремя рубашками 2+1).
- Раунды снова 1-based; в HUD цифра раунда скрыта; в истории счёта стартовая строка `— | 0 0 0`, затем `1 | …`. Сохранения: `SAVE_VERSION = 3` (миграция v1 и v2).
- Карточка игрока: аватар 36×36 (44×44 десктоп), имя, очки `раунд / всего`, статусы мелко под аватаром, значки болтов/росписей/бочки.
- Рука: «полки по мастям» — карты 82×116, 1 ряд если влезают, иначе 2 ряда целыми мастями (масть не разрывается); на 390 в рядах 6 карт перекрытие до ~33px.
- Торги, взятка и снос — раскладка 2 сверху + 1 снизу; карты на столе 90×126 (390) / 104×146 (480, 768) / 92×130 (1440).
- Задача 10 (задеплоено): опциональная синхронизация истории партий и логов
  в Cloudflare Worker + D1. Worker:
  <https://card1000-api.nvtgcbot.workers.dev>, база `card1000_history`
  (`a9d5cc07-d76e-448e-92ab-fb0b899ac4e3`), миграция `0001_init.sql`
  применена; в GitHub Actions задана переменная `VITE_SYNC_API_URL`. Без неё
  синхронизация выключена, UI и дизайны не менялись. Подробности —
  [`docs/cloud-d1.md`](./docs/cloud-d1.md).

### Стратегия ботов (улучшена)

По разбору партии из D1 (101 раунд, 4342 лога; у ботов было 36 проваленных
заказов, 35 болтов, 0 росписей) внесены 8 исправлений в `src/engine` и
`src/local/botTurn.ts`:

1. **Тузы на первом ходу** (`strategy.ts`, `chooseLead`/`chooseCard`): убран
   фильтр, запрещавший всем ботам вести с туза на первой взятке. Если у бота
   на руке тузовый марьяж (4 туза, правило включено, бонус не получен) — ведёт
   10 (или некозырную не-туза карту, если 10 нет); в остальных случаях при
   наличии туза ведёт туза. На первой взятке решение детерминированное и в
   `chooseCard` (не перебивается Monte-Carlo).
2. **Повышение финального заказа после прикупа** (`chooseFinalBid`):
   оценивает 8 карт после прикупа/сноса (`estimateHandPower - 12`), поднимает
   заказ кратно шагу в пределах `limitBidToMarriages` (и лимита 620 как в UI),
   слабую руку не трогает, ставку не понижает.
3. **Роспись ботов** (`chooseWriteOff` в `strategy.ts`, вызов в `botTurn.ts` до
   сноса и в `DECLARE_FINAL_BID`): учитывает доступность/лимит/золотой кон,
   оценивает руку после предполагаемого сноса, риски третьего болта и бочки;
   первые/вторые росписи без штрафа предпочитает провалу, третья — только
   при совсем безнадёжной руке/риске третьего болта.
4. **Защита карт** (`chooseCard`): запрещён сброс 10/туза в проигранную взятку
   при наличии младшей легальной альтернативы (кроме вынужденного следования
   масти); заказчик последним в взятке с очками обязан взять нужные для
   заказа очки минимально сильной выигрывающей картой (без MC-шума).
5. **Несколько браков за раунд** (`game-engine.ts`): `finishTrick` обнуляет
   `marriagePoints`/`marriageSuit` после получения бонуса, `scoreRound`
   начисляет бонусы из `trick.marriagePoints` (каждый брак ровно один раз);
   запрещено объявлять новый брак до розыгрыша предыдущего и повторно ту же
   масть. Бот объявляет второй брак на следующем выходе.
6. **Monte-Carlo торговля и счёт/бочка/болты** (`bid-simulation.ts`,
   `strategy.ts`): `estimateBidMakeChance` получил хук `beforeCard`
   (объявление браков в прокрутке); `STRATEGY_BID_SAMPLES` по умолчанию 16
   (confidence 0.6, margin 10); на бочке бот целится в победный заказ
   (`≥125` при 880/1005/шаг 5) или пасует; при риске третьего болта
   (`bolts + goldenKon?2:1 >= 3`) запас +10 и уверенность +0.15 (до 0.95).
7. **Сэмплирование MC и доминируемые ходы** (`simulation.ts`, `strategy.ts`):
   `sampleHands` фиксирует известные сбросы `GIVE_CARDS` у целевых соперников,
   учитывает пустоты в мастях по взяткам (с fallback при несовместимости) и
   мягко смещает раздачи по логам торговли `BID`/`PASS`; в `chooseCard`
   отсекаются доминируемые выигрывающие карты одной масти (более сильная не
   тратится, если взятку берёт более слабая).
8. **Нельзя пропустить бочку** (`game-engine.ts`, `applyBarrelRules`,
   `advanceToNextRound`): игрок с `score < barrelAt`, набравший за раунд
   `>= winScore`, не выигрывает, а входит на бочку (при
   `barrelCapAtThreshold=true` счёт обрезается до 880); легитимный
   `BARREL_JUMP` остаётся победой; игрок на бочке не может быть объявлен
   победителем. При `barrelEnabled=false` победа работает как раньше.

Тесты: `scripts/engine-smoke.ts` дополнен проверками на все 8 пунктов (в т.ч.
`testFirstTrickAceLeads`, `testFinalBidRaise`, `testChooseWriteOff`,
`testTrickSafetyRules`, `testMultipleMarriagesInRound`,
`testBotDeclaresTwoMarriages`, `testBidMonteCarloAndStateAwareness`,
`testSampleHandsKnownInfo`, `testBiddingHintInSampleHands`,
`testDominatedWinnerPruning`, `testBarrelCannotBeSkipped`);
`scripts/bot-smoke.ts` обновлён под роспись ботов. UI не менялся.

### Следующий диалог (не сделано)
- Этап 4: косметика drawer'ов («Счёт»/«Правила») и SetupPage (футер перекрывает настройки, активный пресет, тап-зоны, обрезанный «BOT ALIC…» и т.п.).
- Мелочи: одинаковые инициалы ботов «BO», подпись к `0/0`, «3 очков» → «3 очка», дублирование статуса хода, приглушённый контраст неактивной руки; на 390 стол тесен при руке в 2 ряда.

## Где сейчас

- Проект: `/home/user/opencode/card1000-web` (git инициализирован, ветка
  `main`, remote `origin` → `Makscftg/card1000-web`).
- Источник (только чтение): `/home/user/opencode/card1000-project`.
- Готово: задачи **00** (каркас), **01** (движок), **02** (локальная партия
  и боты), **03** (экран настроек), **04** (игровой стол), **05** (сквозной
  сценарий приложения), **06** (автосохранение и продолжение партии),
  **07** (GitHub Pages: деплой, README, workflow), **08** (полная проверка
  игры и мелкие фиксы UI).
- Опубликовано: <https://makscftg.github.io/card1000-web/>,
  репозиторий: <https://github.com/Makscftg/card1000-web>.
- Следующая: **задача 09** — необязательная полировка/backlog
  ([`tasks/09-optional-polish.md`](./tasks/09-optional-polish.md)):
  длинные партии, Web Worker, три уровня сложности и др.; пункт 1 «улучшение
  стратегии ботов» уже выполнен (8 исправлений выше).
- **Задача 10** ([`tasks/10-cloud-d1-sync.md`](./tasks/10-cloud-d1-sync.md)):
  реализована, проверена локально и задеплоена (`done`). Удалённая D1
  `card1000_history` создана, миграция применена, Worker `card1000-api`
  задеплоен на <https://card1000-api.nvtgcbot.workers.dev>, переменная
  `VITE_SYNC_API_URL` задана в GitHub Actions.
- План и статусы: [`tasks/README.md`](./tasks/README.md).

## Зафиксированные решения

- 3 игрока: `you` + `Bot Alice` + `Bot Bob`; боты определяются по префиксу
  `bot_`.
- Игра local-first: без обязательного backend, socket.io, axios,
  react-router, auth, лобби, реплеев. Опциональная синхронизация истории —
  только задача 10 (Cloudflare Worker + D1, выключена без
  `VITE_SYNC_API_URL`). Экрана истории партий и синхронизации между
  устройствами нет.
- Одна сложность ботов. Автосохранение — задача 06. Деплой — задача 07
  (репозиторий `card1000-web`, GitHub Actions, `base: './'`).
- UI берём из `frontend/src/pages/GameTable.tsx` + `table.css` исходного
  проекта (не из `prototype/`).

## Что уже лежит в проекте

```
src/engine/        движок: types, deck, trick, strategy, simulation,
                   bid-simulation, game-engine, env (шим), index (barrel)
src/local/         types, createGame, botTurn, useLocalGame, persistence,
                   roundHistory, cloudSync, useGameSync
src/types/         gameRules (копия из исходного frontend)
src/components/    GameRulesForm (копия из исходного frontend),
                   ErrorBoundary (предохранитель игрового экрана)
src/pages/         SetupPage, GameTable (стол на пропсах, без сети)
src/table.css      стили стола из исходного frontend (без правок)
src/App.tsx        session: setup → GameScreen(useLocalGame) → setup,
                   подтверждение выхода и ErrorBoundary
src/main.tsx       без StrictMode, без роутера
scripts/           engine-smoke, bot-smoke, simulate, sync-smoke
worker/            Cloudflare Worker card1000-api, wrangler.toml, миграции D1
docs/cloud-d1.md   схема D1, sync-поток, деплой, SQL/curl, разбор ошибок
.github/workflows/deploy.yml   сборка и публикация на GitHub Pages
public/.nojekyll   отключает Jekyll на Pages
public/favicon.svg иконка вкладки
```

Ключи `localStorage` для настроек: `card1000:playerName`, `card1000:rules`,
`card1000:redealNotifications` (режим уведомлений о пересдаче по id игрока:
`off` / `auto` / `manual`, по умолчанию `off`). Автосохранение партии —
`card1000:save` (версия 3, обрезка `logs` до 200). Ключи синхронизации:
`card1000:syncPlayerId` (UUID игрока), `card1000:sync:active` (gameId
активной партии), `card1000:sync:outbox` (очередь отправки).

Уведомления о пересдаче и росписи:
`src/local/redealNotifications.ts` — режимы, хранение, `buildRedealNotice`, `buildWriteOffNotice`, общий `buildGameNotice`.
Движок пишет в логи `AUTOMATIC_REDEAL` / `REDEAL_AFTER_DISCARD` /
`REDEAL_TALON` с `data`: `reason`, `automatic`, `requesterId`, `cards`,
`cardsKind` (`hand`/`talon`), `handPoints`/`talonPoints`; взятую карту прикупа
хранит `GameState.talonCards`. `GameTable` показывает уведомления только
человеку (`!isBotId(meId)`), читает новые записи логов от
`initialLogCount` (чтобы не показывать старые после загрузки сохранения),
режим `auto` скрывает через 2 с, `manual` — по кнопке «Закрыть», `off` — как
раньше. Выбор режима есть на экране настроек и в drawer «Правила».

Ключевые API:

- `createLocalGame(config, { allBots? })` → `GameState` (сразу после
  `startGame`).
- `runBotTurn(state)` → новый `GameState` (чистая, без таймеров).
- `useLocalGame(config, initial?)` → `{ state, meId, actions, scoreHistory,
  setScoreHistory, isBotThinking, lastError, clearError }`. `initial` —
  `{ state, scoreHistory? }` для продолжения сохранённой партии.
- `persistence.ts`: `loadSavedGame`, `saveGame`, `clearSavedGame`,
  `hasSavedGame`; завершённая партия активной не считается.
- `actions`: `placeBid, passBid, takeTalon, giveCards, declareFinalBid,
  playCard, declareMarriage, writeOff, requestTalonRedeal`.
- `isBotId`, `currentIsBot` — из `src/local/botTurn.ts`.
- `cloudSync.ts`: `getSyncApiUrl`, `startOrResumeGame(resume)`,
  `getOrCreatePlayerId`, `computeLogKey`, `enqueueSnapshot`, `flushOutbox`,
  `resetSyncBackoff`, `getOutboxSummary`; `useGameSync` вызывается в
  `GameScreen` в `src/App.tsx`. `buildHistoryEntry` вынесен в
  `src/local/roundHistory.ts`.

## Команды

```bash
cd /home/user/opencode/card1000-web
npm install            # уже выполнено
npm run typecheck
npm run typecheck:worker
npm run smoke:engine
npm run smoke:bots
GAMES=5 npm run simulate
npm run build
npm run dev            # http://localhost:3100

# локальная проверка Worker + D1 (задача 10)
npx wrangler d1 migrations apply card1000_history --local -c worker/wrangler.toml
npx wrangler dev -c worker/wrangler.toml --port 8787
VITE_SYNC_API_URL=http://localhost:8787 npm run dev
npm run smoke:sync
```

Деплой: push в `main` → GitHub Actions «Deploy to GitHub Pages» (Node 20,
`npm ci`, `npm run build`, артефакт `dist`). Pages: Settings → Pages →
Source = GitHub Actions. Локальная проверка подкаталога:

```bash
npm run build
mkdir -p /tmp/opencode/pages-test/card1000-web
cp -a dist/. /tmp/opencode/pages-test/card1000-web/
cd /tmp/opencode/pages-test && python3 -m http.server 4173
# открыть http://localhost:4173/card1000-web/
```

## Важные детали и грабли

- `strategy.ts` использует `env.ts`, а не `process.env`; `console.log` из
  движка удалены.
- В `passBid` добавлен фикс: все пасуют при `bid === 0` → раздающий
  принудительно берёт заказ 100.
- `MAX_STEPS` в `simulate.ts` (по умолчанию 20000) — это диагностический
  лимит, а не зависание: партии бывают до ~563 раундов. Для длинных прогонов
  задавать `MAX_STEPS=120000`.
- Симуляция после улучшений идёт ~5–6 с на партию (при 48 прокрутках карт и
  16 сэмплах MC-торговли); следить за временем при изменении стратегии.
- Боты умеют расписываться (`chooseWriteOff`), повышать финальный заказ после
  прикупа (`chooseFinalBid`), объявлять несколько браков за раунд, учитывают
  бочку/болты в торговле; на бочке не берут заказ 100 (целятся в ≥125) и
  никогда не выигрывают, пропустив бочку.
- `chooseCard`: поверх MC действуют жёсткие правила — туз/10 на первом ходу,
  запрет сброса 10/туза в проигранную взятку, взятие нужных очков заказчиком
  последним, отсечение доминируемых выигрывающих карт одной масти.
- `sampleHands` использует известные сбросы `GIVE_CARDS`, пустоты по взяткам и
  мягкие торговые подсказки `BID`/`PASS`; границы раунда — после последнего
  `DEAL_CARDS`, поэтому старые логи после пересдачи не влияют.
- `STRATEGY_BID_SAMPLES` по умолчанию 16 (было 0), `STRATEGY_BID_CONFIDENCE`
  0.6, `STRATEGY_BID_MARGIN` 10; при риске третьего болта пороги строже.
- `finishTrick` обнуляет `marriagePoints` после бонуса, `scoreRound` считает
  браки из `trick.marriagePoints` — несколько браков за раунд работают; в UI
  `getRoundPoints` в `GameTable*.tsx` при двух браках за раунд показывает
  только последний бонус (UI не менялся).
- `engine-smoke` содержит старый тест `AUTOMATIC_REDEAL`, который ищет
  пересдачу среди 120 случайных раздач — бывает редкий флейк, повторный
  прогон обычно проходит.
- `GameTable` — чистый компонент: `gameState`, `meId`, `actions`, `onExit`,
  `scoreHistory`, `setScoreHistory`, `error`, `onDismissError`. Сеть не
  импортируется.
- В фазе розыгрыша недопустимые карты блокируются в руке через
  `getValidCards` (масть хода, при её отсутствии — козырь). Так движок не
  получает `Invalid play: Must follow lead suit`.
- На узких экранах (`max-width: 1359px` или `max-height: 779px`) `.tt-root`
  держит `height: 100dvh`, прокручивается только `.tt-stage`, а карты руки
  сжимаются (`flex: 1 1 0`). Не возвращать `height: auto` — рука снова уедет
  под экран, а карты будут обрезаться.
- Правила за столом только для чтения; меняются только на экране настроек.
- `src/App.tsx` — реальный flow: `session` (`nickname` + `rules`) → `SetupPage`
  или `GameScreen`; выход из незавершённой партии подтверждается
  `window.confirm`, из финала — без подтверждения; `GameScreen` обёрнут в
  `ErrorBoundary`.
- Автосохранение живёт в `useLocalGame` (debounce 300 мс). В `config`
  сохраняются только `nickname` и `rules` — не передавать туда `resume`,
  иначе состояние и логи вложатся в сохранение. `finished` очищает ключ
  сразу; «Новая партия» и старт новой игры тоже очищают/перезаписывают его.
- Сохранение проверяется минимальной валидацией: версия 1, 3 игрока,
  обязательный `you`, форма истории; битые данные просто игнорируются.
- Синхронизация задачи 10: `VITE_SYNC_API_URL` читается только через
  `import.meta.env`; если пуст — `useGameSync` не трогает сеть и localStorage.
  `gameId` генерируется в sync-слое (не `state.id`); при продолжении партии
  берётся из `card1000:sync:active`. Раунды отправляются все (из
  `buildHistoryEntry` по `state.roundNumber`, не из обрезанных 12 в UI); логи —
  инкрементально с перекрытием 20 (первый снимок — последние 200). `log_key` —
  детерминированный хеш cyrb53×2; сервер делает `INSERT OR IGNORE`. Outbox
  перечитывается из localStorage после каждого `await`, чтобы не затирать
  изменения, пришедшие во время запроса. Ошибки sync никогда не всплывают в UI.
- Worker: `worker/wrangler.toml` содержит реальный `database_id` базы
  `card1000_history` (`a9d5cc07-d76e-448e-92ab-fb0b899ac4e3`), Worker
  задеплоен на <https://card1000-api.nvtgcbot.workers.dev>. CORS разрешён
  только для `https://makscftg.github.io` и `http://localhost:3100`.
  `GET /api/games/:id` требует `playerId` владельца. Workflow GitHub Pages
  передаёт `VITE_SYNC_API_URL` из repository variable
  (`vars.VITE_SYNC_API_URL` = URL Worker); если переменная не задана — sync
  выключен. Полная инструкция и отладочные запросы — `docs/cloud-d1.md`.
- Cloudflare MCP `d1_list` в этом окружении падает с `Insufficient scope:
  required "user:read account:read d1.read"`, но `wrangler` авторизован через
  OAuth в `~/.config/.wrangler` (`d1:write`, `workers_scripts:write`,
  `account:read` есть) и работает с D1/Workers.

## Проверено на момент handoff

- `typecheck`, `smoke:engine`, `smoke:bots`, `build` — проходят.
- 20/20 классических партий без ошибок; 10/10 с золотым коном при
  `MAX_STEPS=120000`.
- `useLocalGame` проверен в браузере временным harness: 3 раунда, без ошибок
  и дублей таймеров. Harness удалён.
- Экран настроек (задача 03) проверен в браузере: сохранение имени/правил,
  пресеты, `onStart`, сброс, битые данные в `localStorage`, ширина 356–386 px
  без горизонтальной прокрутки.
- Игровой стол (задача 04) проверен в браузере: торги, прикуп, снос,
  финальный заказ, розыгрыш карт, drawer «Счёт»/«Правила», переключатель
  марьяжа, финальный overlay; 8 раундов без ошибок консоли; ширина 386 px без
  горизонтальной прокрутки.
- Сквозной сценарий (задача 05) проверен в Firefox: настройки → стол, более
  10 раундов с торгами/прикупом/сносом/заказом/взятками, выход с
  подтверждением и без, финальный overlay и «Новая партия», плашка ошибки с
  «Закрыть», `ErrorBoundary`; сеть — только статические файлы.
- Автосохранение (задача 06) проверено в Firefox: 2 раунда → F5 → карточка
  «Продолжить» с ником, раундом и счётом; восстановление руки/фазы/счёта/
  истории; сохранение с ходом бота → бот сам продолжает (`talon_open` →
  розыгрыш, без дублей); финал очищает ключ и карточка больше не появляется;
  «Начать партию» перезаписывает сохранение, «Новая партия»/«Удалить
  сохранение» очищают; битый JSON игнорируется. Размер ~24 КБ после 2–3
  раундов.
- GitHub Pages (задача 07) проверен: `npm run build` проходит, в
  `dist/index.html` пути `./assets/...`; сборка из подкаталога
  `/card1000-web/` работает в Firefox (JS/CSS/favicon 200, старт партии,
  продолжение после F5, без 404); workflow на push в `main` завершился
  успешно; живой сайт <https://makscftg.github.io/card1000-web/> открывается.
- QA (задача 08) проверена в Firefox: полная партия 46 раундов до финала,
  0 ошибок консоли; F5 в середине и после финала; «Новая партия» с
  подтверждением и без; drawer «Счёт»/«Правила»; марьяжи авто/вручную,
  роспись и лимит росписей. 1440×900, 1366×768, 390×844, 360×740 — без
  горизонтальной прокрутки, рука с 7–10 картами помещается после фикса CSS.
  Production preview: только статические ресурсы, 0 fetch/XHR/WebSocket.
  Ход бота в браузере: p95 ≈ 91 мс, max ≈ 183 мс на ноутбуке.
- Прогоны задачи 08: классика 49/50 (одна партия 680 раундов упёрлась в
  диагностический лимит 20 000 шагов, не зависание), золотой кон 20/20,
  `dealerOpensAt100:false` 10/10, тузовый марьяж 10/10, бочка/болты 10/10.
  Партии бывают до 466–680 раундов — вынесено в задачу 09.
- Задача 10 (remote): `GET /api/health` отвечает 200, тестовый sync записал
  раунд/2 лога в удалённую D1, повторный sync дал `savedLogs:0`, чтение
  `/api/games/:id` и `/api/history` работает, чужой `playerId` → 404, CORS
  заголовок для GitHub Pages присутствует; тестовые строки из удалённой D1
  удалены.
- Задача 10 проверена локально: `typecheck`, `typecheck:worker`, `build`,
  `smoke:engine`, `smoke:bots` (первый прогон поймал известный флейк длинной
  партии, повторный — ok); `wrangler d1 migrations apply --local` +
  `wrangler dev` + `smoke:sync` — 60 проверок прошли (полная партия на 290
  раундов / 8524 шага / 12667 логов в локальной D1, идемпотентность,
  офлайн-очередь и backoff, ошибки 400/403/404/405/409/413). В Firefox:
  с `VITE_SYNC_API_URL=http://localhost:8787` старт партии уходит в D1,
  «Продолжить» после F5 сохраняет `gameId`; без переменной нет sync-ключей и
  запросов `/api/`.
- Улучшение стратегии ботов (8 пунктов): `typecheck`, `smoke:engine` (все
  проверки, включая новые), `smoke:bots`, `build` — проходят; симуляция
  `GAMES=2 MAX_STEPS=120000 npm run simulate` — 2/2 без ошибок (~5.7 с на
  партию). Доп. прогон на бочке с `winScore=1005`: 37 ходов на бочке, 0
  нарушений; тесты на пропуск бочки, легитимный `BARREL_JUMP`, `barrelEnabled=false`,
  роспись, несколько браков, MC-торговлю и сэмплирование проходят. UI не менялся.

## Промпт для нового диалога

```text
Проект: /home/user/opencode/card1000-web. Прочитай HANDOFF.md и
tasks/09-optional-polish.md (backlog — только по согласованию). Источник
/home/user/opencode/card1000-project только читай. После проверок обнови
статус и раздел «Результат».
```
