# card1000-web — «Тысяча» с ботами для GitHub Pages

Самостоятельная статическая версия игры «Тысяча»: без backend, без сети и без
авторизации. При открытии — экран настроек партии, затем игра против двух
ботов. Всё считается в браузере, поэтому проект опубликован на GitHub Pages.

- Игра: <https://makscftg.github.io/card1000-web/>
- Репозиторий: <https://github.com/Makscftg/card1000-web>

## Что это за игра

«Тысяча» на троих: вы и два бота (`Bot Alice`, `Bot Bob`). Есть полная форма
правил с пресетами «Классика» и «Договорной», торги, прикуп, снос, марьяжи,
розыгрыш взяток и финальный экран. Сложность ботов одна — стратегия из
исходного движка. Партия автоматически сохраняется в `localStorage`, после
перезагрузки страницы её можно продолжить. Роутинга нет: экраны
переключаются состоянием приложения, поэтому на GitHub Pages не бывает 404.

Уведомления о пересдаче показывают, кто попросил пересдачу (или чья рука
запустила авто-правило), почему она произошла и какие карты руки/прикупа к
этому привели. Для каждого игрока настраивается режим: не показывать,
скрывать автоматически через 2 секунды или закрывать вручную кнопкой
«Закрыть». Боты уведомлений не получают.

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
npm run typecheck # проверка TypeScript
npm run smoke:engine
npm run smoke:bots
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
src/local/         локальная партия, ходы ботов, useLocalGame, persistence
src/pages/         SetupPage, GameTable
src/components/    GameRulesForm, ErrorBoundary
src/table.css      стили игрового стола
scripts/           engine-smoke, bot-smoke, simulate
public/.nojekyll   отключает обработку Jekyll на GitHub Pages
.github/workflows/deploy.yml
```

## Важно

- Backend, база данных, регистрация и сетевые запросы не нужны: игра
  полностью клиентская.
- Настройки хранятся в `localStorage` под ключами `card1000:playerName`,
  `card1000:rules` и `card1000:redealNotifications` (режим уведомлений о
  пересдаче по каждому игроку); сохранение партии — `card1000:save`.
- Исходный проект (только чтение) —
  `/home/user/opencode/card1000-project`.
- План и статусы задач — [`tasks/README.md`](./tasks/README.md),
  компактное состояние проекта — [`HANDOFF.md`](./HANDOFF.md).
