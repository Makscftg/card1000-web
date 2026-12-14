# Задача 01 — Перенос игрового движка в браузер

**Status:** `[x] done`  
**Зависит от:** 00  
**Исходники для чтения:** все файлы из
`/home/user/opencode/card1000-project/game-engine/src/`:
`types.ts`, `deck.ts`, `trick.ts`, `strategy.ts`, `simulation.ts`,
`bid-simulation.ts`, `game-engine.ts`.

## Цель

Перенести движок «Тысячи» в `card1000-web/src/engine/` без Node-зависимостей,
собрать его браузерным бандлером и убедиться, что базовая партия запускается.

## Что сделать

1. Скопировать семь файлов движка в `src/engine/`.
   Не копировать `dist/`, `node_modules/`, `package.json`, `tsconfig.json`.

2. Добавить `src/engine/env.ts` — безопасный доступ к env в браузере:

   ```ts
   type EnvLike = { process?: { env?: Record<string, string | undefined> } }

   const globalProcess = (globalThis as EnvLike).process

   export const env: Record<string, string | undefined> = globalProcess?.env ?? {}
   ```

   В `strategy.ts` заменить все обращения `process.env` на `env`.
   Больше нигде в движке `process.env` быть не должно.

3. Убрать или спрятать `console.log` в `game-engine.ts`:
   - либо удалить строки;
   - либо завести `const DEBUG = env.DEBUG_ENGINE === '1'` и обернуть.
   В браузере консоль не должна спамить на каждый ход.

4. Починить строгий TypeScript:
   - убрать неиспользуемые импорты и переменные, которые мешают
     `noUnusedLocals` / `noUnusedParameters` (в исходнике их около семи:
     `getValidCards`, `buildSimState`, `GameStatus`, `calculateHandPoints`,
     `isBiddingComplete`, `exactBid`, параметр `player` в `strategy.ts`);
   - не менять игровую логику из-за этого.

5. Починить крайний случай торгов:
   - если `dealerOpensAt100: false` и все игроки пасуют при `bid === 0`,
     текущий `passBid` может зациклить фазу;
   - сделать детерминированное поведение: после паса всех при нулевой ставке
     раздающий принудительно получает заказ 100, фаза переходит в
     `TALON_OPEN`, текущий игрок — раздающий;
   - добавить запись в лог (`action: 'BID'`, `implicit: true` или отдельный
     `ALL_PASS_FORCED_BID`);
   - это изменение только в web-копии, исходный проект не трогать.

6. Добавить `src/engine/index.ts` — удобный barrel-экспорт:
   ```ts
   export * from './types'
   export * from './game-engine'
   export * from './strategy'
   ```
   Если возникнет конфликт имён — экспортировать явно.

7. Создать `scripts/engine-smoke.ts` — минимальный смоук-тест без ботов:
   - создать состояние на 3 игроков;
   - запустить `startGame`;
   - проверить: у каждого по 7 карт, в прикупе 3 карты, фаза `bidding`;
   - отдельно проверить сценарий `dealerOpensAt100: false`: два паса при
     `bid === 0` не должны оставлять фазу `bidding` навсегда; после второго
     паса ожидается `talon_open`, `bid === 100`, `bidderId === dealer.id`;
   - печатать `OK` и завершаться с кодом 0; при ошибке — код 1.

   Запуск: `npx tsx scripts/engine-smoke.ts`.

8. В `package.json` добавить скрипт:
   ```json
   "smoke:engine": "tsx scripts/engine-smoke.ts"
   ```

## Проверка

```bash
cd /home/user/opencode/card1000-web
npx tsc --noEmit
npm run smoke:engine
npm run build
```

Дополнительно:

```bash
# в движке не должно остаться прямых обращений к process.env
grep -R "process\.env" src/engine || true

# не должно быть Node-only API
grep -R "require(\|from 'fs'\|from 'path'\|Buffer\|__dirname" src/engine || true
```

## Критерии приёмки

- [ ] Все семь файлов движка лежат в `src/engine/`.
- [ ] `npx tsc --noEmit` проходит без ошибок.
- [ ] `npm run smoke:engine` печатает `OK`.
- [ ] `npm run build` проходит.
- [ ] В `src/engine` нет `process.env`, `require`, `fs`, `path`, `Buffer`,
      `__dirname`.
- [ ] `console.log` не спамит при обычном запуске.
- [ ] Сценарий «все пасуют при `dealerOpensAt100: false`» не зацикливается.

## Заметки

- Импорты вида `./types.js` оставить как есть: TypeScript в режиме
  `moduleResolution: bundler` и Vite корректно находят `.ts`.
- Не переписывать правила и не «улучшать» стратегию в этой задаче.
- Реплей-хранилище (`replayEvents`) можно оставить: оно живёт в памяти и не
  используется UI. Если оно мешает сборке — упростить, но не ломать экспорты
  `getReplayEvents` / `clearReplayEvents`.

## Результат

**Выполнено.**

- Изменённые/созданные файлы:
  - `src/engine/types.ts`, `deck.ts`, `trick.ts`, `strategy.ts`,
    `simulation.ts`, `bid-simulation.ts`, `game-engine.ts` — скопированы;
  - `src/engine/env.ts` — новый, безопасный доступ к env;
  - `src/engine/index.ts` — barrel-экспорт;
  - `scripts/engine-smoke.ts` — новый смоук-тест;
  - `package.json` — добавлен скрипт `smoke:engine`.
- Изменения в движке:
  - `strategy.ts`: `process.env` заменён на `env`/`envNumber`;
  - `game-engine.ts`: убраны 6 `console.log`; убраны неиспользуемые импорты
    `GameStatus`, `calculateHandPoints`, `isBiddingComplete` и переменная
    `exactBid`;
  - `bid-simulation.ts`: убраны неиспользуемые импорты `getValidCards`,
    `buildSimState`; убран хак с подменой `console.log`;
  - `simulation.ts`: убран хак с подменой `console.log`;
  - `strategy.ts`: `chooseFinalBid(state, _player)`;
  - `passBid`: добавлен сценарий «все пасуют при `bid === 0`» — раздающий
    принудительно получает 100, фаза `talon_open`, запись в лог.
- Команды и результат:
  - `npx tsc --noEmit` — успешно;
  - `npm run smoke:engine` — все проверки `ok`, `OK`;
  - `npm run build` — успешно;
  - `grep process.env src/engine` — пусто;
  - Node-only API (`require`, `fs`, `path`, `Buffer`, `__dirname`) — не
    найдено;
  - `console.log` в `src/engine` — не осталось;
  - полная партия с ботами (без браузера) при `dealerOpensAt100: false`:
    69 раундов, 2024 шага, 13,3 с, завершилась победой бота (1000 очков) —
    зависаний нет.
- Проблемы/заметки:
  - Полная партия в Node занимает ~13 с при `STRATEGY_ROLLOUTS=48`
    (≈6,5 мс на ход). В браузере нужно замерить отдельно в задаче 08.
  - `console.log`-хаки в симуляциях удалены: движок больше не пишет в консоль,
    поэтому подмена глобального `console` не нужна и потенциально опасна в
    браузере.
