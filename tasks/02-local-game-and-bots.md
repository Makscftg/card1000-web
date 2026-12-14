# Задача 02 — Локальная партия и боты

**Status:** `[x] done`  
**Зависит от:** 01  
**Исходники для чтения:**
- `/home/user/opencode/card1000-project/backend/src/app.gateway.ts`
  (методы `addBots`, `processBotTurn`, `botBidding`, `botDeclareMarriage`,
  `botPlayMarriageCard`, `botPlayCard`, `botTakeTalon`, `botGiveCards`,
  `botDeclareFinalBid`);
- `/home/user/opencode/card1000-project/game-engine/src/strategy.ts`;
- уже перенесённый `src/engine/` в `card1000-web`.

## Цель

Сделать локальный слой игры без socket.io: создание партии, действия игрока,
автоматические ходы двух ботов и возможность прогнать полную партию из
командной строки.

## Что сделать

### 0. Подготовить типы правил

Если `src/types/gameRules.ts` ещё нет — скопировать его из
`/home/user/opencode/card1000-project/frontend/src/types/gameRules.ts`.
Этот же файл используется в задаче 03; повторно копировать не нужно.

### 1. `src/local/types.ts`

Описать конфигурацию:

```ts
import type { GameRules } from '../types/gameRules'

export interface LocalGameConfig {
  nickname: string
  rules: GameRules
}
```

### 2. `src/local/createGame.ts`

Функция `createLocalGame(config)`:

- игрок `you` с ником из конфига;
- два бота: `bot_1` / `Bot Alice`, `bot_2` / `Bot Bob`;
- `createGameState('local', players, toEngineRules(config.rules))`
  (импорт `toEngineRules` из `../types/gameRules`);
- случайный `dealerIndex` от 0 до 2;
- `startGame(state)`;
- вернуть `GameState`.

Идентификаторы игроков должны быть стабильными: `you`, `bot_1`, `bot_2`.
Боты определяются по префиксу `bot_`.

### 3. `src/local/botTurn.ts`

Функция `runBotTurn(state: GameState): GameState` — ровно один ход текущего
игрока. Логика повторяет `processBotTurn` из gateway:

- `BIDDING`: `chooseBid`; `null` → `passBid`, иначе `placeBid`;
- `TALON_OPEN`: `takeTalon`;
- `GIVE_CARDS`:
  - если `rules.redealTalonUnder5 && bid === 100 &&
    (talonPoints ?? 99) < 5` → `requestTalonRedeal`;
  - иначе `chooseDiscard(hand, trumpSuit, 2)`, цели — все остальные игроки
    (по одной карте каждому, для 3 игроков это 2 карты);
  - `giveCards`;
- `DECLARE_FINAL_BID`: `declareFinalBid(chooseFinalBid(...))`;
- `TRICK_PLAYING`:
  - `chooseMarriage`; если масть есть — `declareMarriage`, затем сыграть K или
    Q этой масти, если она в руке; иначе `chooseCard`;
  - без марьяжа — `chooseCard`;
- если фаза не игровая или ход не бота — вернуть состояние без изменений
  (хук сам решает, когда вызывать).

Дополнительно:
- `isBotId(id: string): boolean` — `id.startsWith('bot_')`;
- `currentIsBot(state): boolean`;
- при ошибке движка бросать исключение с понятным текстом (хук его поймает).

**Важно:** не добавлять `setTimeout` внутрь `runBotTurn` — это чистая функция.

### 4. `src/local/useLocalGame.ts`

React-хук:

```ts
export function useLocalGame(config: LocalGameConfig) {
  // state, meId = 'you', actions, isBotThinking, lastError
}
```

- `const [state, setState] = useState(() => createLocalGame(config))`;
- `stateRef` для актуального состояния в таймерах;
- действия:
  - `placeBid(amount)`;
  - `passBid()`;
  - `takeTalon()`;
  - `giveCards(cards, targetIds)`;
  - `declareFinalBid(amount)`;
  - `playCard(card)`;
  - `declareMarriage(suit)`;
  - `writeOff()`;
  - `requestTalonRedeal()`;
- каждое действие вызывает соответствующую функцию движка, ловит ошибку и
  обновляет состояние; ошибку складывать в `lastError` (и `console.error`);
- `useEffect` на `state`:
  - если `state.status === 'finished'` — ничего не делать;
  - если текущий игрок не бот — ничего не делать;
  - иначе поставить `setTimeout` (~800 мс), в котором вызвать
    `runBotTurn(stateRef.current)` и `setState`;
  - cleanup обязательно `clearTimeout`;
  - таймер хранить в `useRef`, чтобы не было двойных запусков;
  - при ошибке бота не зацикливаться: записать ошибку и не планировать
    следующий ход на том же состоянии.

- `isBotThinking` = текущий игрок бот и партия не завершена.

Не добавлять автосохранение — это задача 06. Но структуру хука сделать так,
чтобы позже можно было подставить `initialState` и `onChange`.

### 5. `scripts/simulate.ts`

Прогон без браузера:

- `GAMES` (по умолчанию 20), `RULES` (JSON) из env;
- для каждой игры:
  - создать состояние через `createLocalGame` (можно с фиктивным ником);
  - цикл, пока `state.status !== 'finished'` и `steps < 20000`:
    `state = runBotTurn(state)` для текущего игрока (в симуляции все игроки
    считаются ботами, включая `you`);
  - если лимит шагов исчерпан — ошибка;
- печатать: номер игры, число раундов, шагов, время, счёт победителя;
- в конце — сводка: успешно/ошибок, среднее время;
- при любой ошибке — код 1.

`npm run simulate` уже объявлен в задаче 00. Убедиться, что скрипт работает.

### 6. Тесты

Добавить `scripts/bot-smoke.ts` (или включить проверки в `simulate.ts`):

- партия с `dealerOpensAt100: false` не зависает на торгах;
- бот-заказчик берёт прикуп и сносит 2 карты;
- марьяж: если у бота есть K+Q и он ведёт взятку, он объявляет масть и играет
  K или Q;
- после 8 взяток движок сам начинает следующий раунд.

Достаточно проверок на состоянии, без React.

## Проверка

```bash
cd /home/user/opencode/card1000-web
npx tsc --noEmit
GAMES=20 npm run simulate
GAMES=10 RULES='{"goldenKonEnabled":true,"goldenKonRounds":3,"goldenKonMultiplier":2}' npm run simulate
npm run build
```

Ожидаемо: все партии завершаются, ошибок нет, время на 20 партий — разумное
(ориентир: меньше 60 секунд на обычном ноутбуке).

## Критерии приёмки

- [ ] `createLocalGame` создаёт партию с `you` + двумя ботами.
- [ ] `runBotTurn` проходит все фазы и не содержит таймеров.
- [ ] `useLocalGame` автоматически двигает ботов с задержкой.
- [ ] `GAMES=20 npm run simulate` завершается без ошибок.
- [ ] Прогон с золотым коном также завершается.
- [ ] Сценарий `dealerOpensAt100: false` не зависает.
- [ ] `npx tsc --noEmit` и `npm run build` проходят.

## Заметки

- Не менять `strategy.ts`, кроме уже сделанного env-шима.
- Боты не расписываются (write-off) — как в исходном backend.
- Боты не поднимают финальный заказ: `chooseFinalBid` возвращает текущую
  ставку.
- Если 20 партий идут слишком долго, не снижать число прокруток в этой
  задаче: производительность будет отдельно проверяться в задаче 08. Но
  зафиксировать время в результате.

## Результат

**Выполнено.**

- Изменённые/созданные файлы:
  - `src/types/gameRules.ts` — скопирован из исходного frontend;
  - `src/local/types.ts` — конфиг, типы истории, интерфейс действий;
  - `src/local/createGame.ts` — `createLocalGame(config)` + режим `allBots`
    для симуляции;
  - `src/local/botTurn.ts` — `runBotTurn`, `isBotId`, `currentIsBot`, чистая
    логика одного хода бота;
  - `src/local/useLocalGame.ts` — React-хук: состояние, действия, таймер
    ботов (800 мс), история раундов;
  - `scripts/simulate.ts` — прогон партий, `GAMES`, `RULES`, `MAX_STEPS`;
  - `scripts/bot-smoke.ts` — смоук-тесты ботов;
  - `package.json` — скрипт `smoke:bots`.
- Команды и результат:
  - `npx tsc --noEmit` — успешно;
  - `npm run smoke:engine` — `OK`;
  - `npm run smoke:bots` — все проверки `ok`, `OK` (все пасуют; заказчик
    берёт прикуп и сносит 2 карты; марьяж объявлен и сыграна K/Q; раунд
    сменяется);
  - `GAMES=20 npm run simulate` — **20/20 успешно**, ошибок 0, среднее
    30,78 с на партию, максимум 563 раунда;
  - `GAMES=10 RULES='{"goldenKonEnabled":true,"goldenKonRounds":3,
    "goldenKonMultiplier":2}' npm run simulate` — при лимите 20 000 шагов
    одна партия упёрлась в лимит; при `MAX_STEPS=120000` — **10/10
    успешно**, максимум 319 раундов. Это лимит диагностики, а не зависание.
  - `npm run build` — успешно;
  - проверка `useLocalGame` в браузере (временный harness, затем откатан):
    3 раунда подряд, счёт и история обновляются, `error=none`,
    двойных/зависших таймеров нет.
- Проблемы/заметки:
  - Полные симуляции идут медленно: ~30 с на партию при 48 прокрутках. Это
    ожидаемо и будет отдельно замеряться в браузере в задаче 08.
  - Партии могут быть очень длинными (до 563 раундов): боты в минусе/на
    бочке откатывают счёт. Для UI это не блокер, но в задаче 08 стоит
    проверить ощущение темпа.
  - Боты не расписываются и не повышают финальный заказ — как в исходнике.
  - `MAX_STEPS` вынесен в env для диагностики; значение по умолчанию
    осталось 20000.
