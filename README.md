# card1000-web — «Тысяча» с ботами для GitHub Pages

Самостоятельная статическая версия игры «Тысяча»: движок и состояние в
браузере, без регистрации. При открытии — экран настроек партии, затем игра
против двух ботов. Всё считается в браузере, поэтому проект опубликован на
GitHub Pages. Опционально история партий и логи отправляются в Cloudflare
Worker + D1; без `VITE_SYNC_API_URL` синхронизация выключена и игра полностью
локальная.

- Игра: <https://makscftg.github.io/card1000-web/>
- Репозиторий: <https://github.com/Makscftg/card1000-web>

## Что это за игра

«Тысяча» на троих: вы и два бота (`Bot Alice`, `Bot Bob`). Есть полная форма
правил с пресетами «Классика» и «Договорной», торги, прикуп, снос, марьяжи,
розыгрыш взяток и финальный экран. Сложность ботов одна; стратегия доработана:
Monte-Carlo выбор карт и торговли, учёт бочки и болтов, роспись, несколько
браков за раунд, исправления розыгрыша тузов и правила пропуска бочки. Партия
автоматически сохраняется в `localStorage`, после перезагрузки страницы её
можно продолжить. Роутинга нет: экраны переключаются состоянием приложения,
поэтому на GitHub Pages не бывает 404.

Уведомления о пересдаче и росписи показывают, кто попросил пересдачу (или чья
рука запустила авто-правило), почему она произошла и какие карты руки/прикупа к
этому привели, а также кто расписался, каков заказ, доля соперников и штраф. Для
каждого игрока настраивается режим: не показывать, скрывать автоматически через
2 секунды или закрывать вручную кнопкой «Закрыть». Боты уведомлений не получают.

В правилах партии есть переключатель «Показывать прикуп всем игрокам»: по
умолчанию он включён, карты прикупа открываются на столе в фазе прикупа; его
можно отключить, и тогда прикуп показывается рубашками.

## Синхронизация истории (опционально)

Если при сборке/запуске задана переменная `VITE_SYNC_API_URL` (URL Worker API),
клиент сохраняет анонимный `playerId`, `gameId` партии, все раунды и логи в
Cloudflare D1 через очередь outbox в `localStorage`, а также полный снапшот
текущего состояния (`game_snapshots`) для точного продолжения после обрыва.
Ошибки сети игру не блокируют; без переменной сеть не используется. Подробности,
схема D1, деплой и отладочные запросы — в [`docs/cloud-d1.md`](./docs/cloud-d1.md).

Восстановление партии из D1:

```bash
npm run restore:d1 -- --game-id <UUID> --player-id <UUID> --out /tmp/card1000-restore.json
# затем в игре: «Импортировать партию из файла» → выбрать файл → «Продолжить»
```

Если сохранение пропало, но ключи синхронизации в браузере остались, партия
восстанавливается из облака автоматически. Для полной очистки данных или
другого устройства на экране настроек показываются код и ссылка восстановления
(`?restore=…`). Повторный/устаревший импорт не перезаписывает прогресс без
подтверждения. Проверить снапшот в D1: `npm run verify:d1 -- --game-id <UUID>
--player-id <UUID>`.

```bash
# локальный Worker + D1
npx wrangler d1 migrations apply card1000_history --local -c worker/wrangler.toml
npx wrangler dev -c worker/wrangler.toml --port 8787
VITE_SYNC_API_URL=http://localhost:8787 npm run dev
npm run smoke:sync
```

## Требования

- Node.js 20+ и npm.
- Современный браузер (Chrome, Firefox, Safari, Edge).

## Локальный запуск

```bash
npm install
npm run dev       # http://localhost:3100
```

## Проверки и сборка

```bash
npm run typecheck # проверка TypeScript (фронтенд)
npm run typecheck:worker # проверка TypeScript (Worker)
npm run smoke:engine
npm run smoke:bots
npm run smoke:sync   # нужен локальный Worker на :8787
npm run smoke:restore # снапшот, история, импорт и код восстановления без сети
npm run verify:d1 -- --game-id <UUID> --player-id <UUID> # проверка снапшота в D1
npm run simulate  # прогон партий ботов без браузера
npm run build     # production-сборка в dist/
npm run preview   # предпросмотр production-сборки
```

Сборка статическая: `dist/` можно раздавать любым файловым сервером. В
`vite.config.ts` задан `base: './'`, поэтому ассеты работают и из подкаталога
`/card1000-web/`.

## Деплой на GitHub Pages

Репозиторий: `git@github.com:Makscftg/card1000-web.git`, ветка `main`,
публикация через GitHub Actions (`.github/workflows/deploy.yml`).

Первичная настройка:

1. Создать пустой репозиторий `card1000-web` на GitHub.
2. В каталоге проекта:

   ```bash
   git init
   git add .
   git commit -m "feat: local thousand game"
   git branch -M main
   git remote add origin git@github.com:Makscftg/card1000-web.git
   git push -u origin main
   ```

3. В GitHub: **Settings → Pages → Source = GitHub Actions**.
4. Дождаться workflow «Deploy to GitHub Pages» и открыть
   <https://makscftg.github.io/card1000-web/>.

Каждый push в `main` пересобирает и публикует игру. Workflow можно запустить
вручную через **Actions → Deploy to GitHub Pages → Run workflow**.

## Структура

```
src/engine/        движок правил (types, deck, trick, strategy, simulation,
                   bid-simulation, game-engine, env)
src/local/         локальная партия, ходы ботов, useLocalGame, persistence,
                   cloudSync, useGameSync, roundHistory
src/pages/         SetupPage, GameTable
src/components/    GameRulesForm, ErrorBoundary
src/table.css      стили игрового стола
worker/            Cloudflare Worker card1000-api + миграции D1
docs/cloud-d1.md   документация синхронизации и разбора ошибок
scripts/           engine-smoke, bot-smoke, simulate, sync-smoke
public/.nojekyll   отключает обработку Jekyll на GitHub Pages
.github/workflows/deploy.yml
```

## Важно

- Регистрация и обязательный backend не нужны: игра полностью клиентская и
  играбельна офлайн. Синхронизация с D1 включается только переменной
  `VITE_SYNC_API_URL`.
- Настройки хранятся в `localStorage` под ключами `card1000:playerName`,
  `card1000:rules` и `card1000:redealNotifications` (режим уведомлений о
  пересдаче по каждому игроку); сохранение партии — `card1000:save`;
  служебные ключи синхронизации — `card1000:syncPlayerId`,
  `card1000:sync:active`, `card1000:sync:outbox`.
- Исходный проект (только чтение) —
  `/home/user/opencode/card1000-project`.
- План и статусы задач — [`tasks/README.md`](./tasks/README.md),
  компактное состояние проекта — [`HANDOFF.md`](./HANDOFF.md).
