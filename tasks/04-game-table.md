# Задача 04 — Адаптация игрового стола

**Status:** `[x] done`  
**Зависит от:** 02, 03  
**Исходники для чтения:**
- `/home/user/opencode/card1000-project/frontend/src/pages/GameTable.tsx`;
- `/home/user/opencode/card1000-project/frontend/src/table.css`.

## Цель

Перенести готовый игровой стол в `card1000-web` и отвязать его от socket.io,
авторизации и react-router. Внешний вид и CSS не менять. Управление должно
идти через локальные действия из `useLocalGame`.

## Что сделать

### 1. Скопировать файлы

- `GameTable.tsx` → `src/pages/GameTable.tsx`;
- `table.css` → `src/table.css`.

Импорт CSS в `GameTable.tsx` оставить: `import '../table.css'`.

### 2. Заменить типы и пропсы

Удалить локальные интерфейсы `GamePlayer`, `GameState`, `RoundMark`, если они
дублируют движок. Использовать типы из `src/engine/types.ts`:

```ts
import type { GameState, PlayerState, Card } from '../engine/types'
```

Типы истории раундов вынести в `src/local/types.ts` (создать, если нет):

```ts
export interface RoundMark {
  barrels: number
  barrelAttempts: number
  onBarrel: boolean
  bolts: number
  writeOffs: number
}

export interface ScoreHistoryEntry {
  roundNumber: number
  scores: Record<string, number>
  marks: Record<string, RoundMark>
  writeOffLimit: number
}
```

Пропсы компонента:

```ts
interface GameTableProps {
  gameState: GameState
  meId: string
  actions: {
    placeBid: (amount: number) => void
    passBid: () => void
    takeTalon: () => void
    giveCards: (cards: Card[], targetPlayerIds: string[]) => void
    declareFinalBid: (amount: number) => void
    playCard: (card: Card) => void
    declareMarriage: (suit: string) => void
    writeOff: () => void
    requestTalonRedeal: () => void
  }
  onExit: () => void
  scoreHistory: ScoreHistoryEntry[]
  setScoreHistory: React.Dispatch<React.SetStateAction<ScoreHistoryEntry[]>>
  error?: string | null
}
```

Если тип действий уже экспортируется из `src/local/types.ts` — использовать
его, чтобы не дублировать.

### 3. Удалить сетевой слой

Убрать:

- `useParams`, `useNavigate`, `useAuth`;
- `io`, `Socket`, `socket.io-client`;
- `useState<GameState | null>`, `socket`, `socketRef`;
- `useEffect` с `io('/game', ...)`;
- экран `if (!gameState) return <Loading ... />`;
- `handleStartGame` и кнопку Start Game в фазе `waiting`.

Заменить:

- `user?.id` → `meId`;
- `navigate('/')` → `onExit()`;
- `socket.emit('...')` → соответствующий `actions....`;
- `gameState` брать из пропсов, а не из состояния.

### 4. Действия игрока

Заменить обработчики:

| Было | Стало |
|---|---|
| `socket.emit('place_bid', ...)` | `actions.placeBid(amount)` |
| `socket.emit('pass_bid', ...)` | `actions.passBid()` |
| `socket.emit('take_talon', ...)` | `actions.takeTalon()` |
| `socket.emit('give_cards', ...)` | `actions.giveCards(cards, targetIds)` |
| `socket.emit('declare_final_bid', ...)` | `actions.declareFinalBid(amount)` |
| `socket.emit('play_card', ...)` | `actions.playCard(card)` |
| `socket.emit('declare_marriage', ...)` | `actions.declareMarriage(suit)` |
| `socket.emit('write_off', ...)` | `actions.writeOff()` |
| `socket.emit('request_redeal', ...)` | `actions.requestTalonRedeal()` |
| `socketRef.current?.emit('update_rules', ...)` | ничего: правила меняются только на экране настроек |

В `handlePlayCard` сохранить текущую логику авто-марьяжа:

```ts
if (shouldDeclare) {
  declaredMarriagesRef.current.push(card.suit)
  actions.declareMarriage(card.suit)
}
actions.playCard(card)
```

Важно: действия в `useLocalGame` должны обновлять состояние через
`setState(prev => ...)`, чтобы два вызова подряд (марьяж + карта) применились
по порядку. Если в задаче 02 это не так — поправить там или здесь.

### 5. История раундов

Удалить локальный `useState` для `scoreHistory`. Использовать пропсы
`scoreHistory` и `setScoreHistory`. Существующий `useEffect`, который добавляет
запись, оставить, заменив `setScoreHistory` на пропс. Это позволит задаче 06
сохранять историю в `localStorage`.

### 6. Правила в drawer

- `canEditRules` всегда `false` после старта партии.
- В drawer показывать `GameRulesForm` с `disabled`.
- Текст заменить на: «Правила текущей партии. Изменить их можно только перед
  стартом — на экране настроек.»
- `handleRulesChange` можно удалить.

### 7. Кнопки и финал

- В шапке: «Счёт», «Правила», вместо «В лобби» — «Новая партия» → `onExit()`.
- В финальном overlay:
  - убрать «Смотреть реплей» (страницы реплея в web-версии нет);
  - оставить «Новая партия» → `onExit()`;
  - можно добавить «Вернуться к настройкам» (тот же `onExit`).
- В `waiting` фазе (не используется) показывать нейтральный текст, без кнопки
  старта.

### 8. Мелкие правки

- `finalBidAmount` синхронизировать с приходом нового состояния:
  ```ts
  useEffect(() => {
    setFinalBidAmount(gameState.bid > 0 ? gameState.bid : 100)
  }, [gameState.bid])
  ```
- Если передан `error`, показать небольшую плашку над столом, не ломая
  вёрстку.
- Не менять `table.css` без необходимости. Если меняете — фиксируйте причину
  в результате.

### 9. Временная интеграция для проверки

В `App.tsx` (или отдельном `GameScreen`) использовать `useLocalGame` из задачи
02 и передать состояние/действия в `GameTable`. Это может быть черновой
вариант; полноценный flow будет в задаче 05.

## Проверка

```bash
cd /home/user/opencode/card1000-web
npx tsc --noEmit
npm run build
npm run dev
```

Проверить в браузере:

- настройки → «Начать партию» → стол;
- торги: сделать ставку и пас;
- прикуп, снос двух карт, финальный заказ;
- розыгрыш: сыграть карту, объявить марьяж (авто и вручную);
- счёт и история раундов обновляются;
- `Счёт` и `Правила` открывают drawer;
- финальный экран появляется после победы одного из игроков;
- нет ошибок в консоли.

Дополнительно:

```bash
grep -R "socket\|useAuth\|useNavigate\|useParams\|react-router" src/pages/GameTable.tsx || true
```

## Критерии приёмки

- [ ] `GameTable` не импортирует socket.io, auth и react-router.
- [ ] Стол получает состояние и действия через пропсы.
- [ ] Все игровые действия работают через локальный движок.
- [ ] История раундов управляется снаружи (`scoreHistory` + `setScoreHistory`).
- [ ] Правила в drawer только для чтения.
- [ ] Финальный overlay ведёт на новую партию, без реплея.
- [ ] Внешний вид стола не ухудшился.
- [ ] `npx tsc --noEmit` и `npm run build` проходят.

## Заметки

- Не переписывать визуальную разметку и классы `tt-*`.
- Не добавлять новые зависимости.
- Если какие-то поля `GameState` из движка не совпадают с локальными типами —
  использовать тип движка и точечные приведения, а не дублировать весь
  интерфейс.
- `gameState.players.length > 3` можно оставить: ветка просто не сработает.

## Результат

**Выполнено.**

- Изменённые/созданные файлы:
  - `src/pages/GameTable.tsx` — скопирован из исходного frontend и отвязан от
    socket.io/auth/react-router; теперь это чистый компонент с пропсами.
    Локальные `GamePlayer`/`GameState`/`RoundMark` удалены, используются типы
    движка и `src/local/types.ts` (`LocalGameActions`, `ScoreHistoryEntry`,
    `RoundMark`); `useParams/useNavigate/useAuth`, `io/Socket`, `socketRef`,
    `useState` состояния игры, эффект подключения и `handleStartGame`
    убраны; `user?.id → meId`, `navigate('/') → onExit()`,
    `socket.emit(...) → actions.*`; `scoreHistory`/`setScoreHistory` взяты из
    пропсов; `canEditRules` всегда `false`, drawer «Правила» только для
    чтения с новым текстом; в шапке «Новая партия», в финальном overlay —
    «Новая партия» и «Вернуться к настройкам» без реплея; плашка `error` над
    столом; `finalBidAmount` синхронизируется через `useEffect` с
    `gameState.bid`; фаза `waiting` показывает нейтральный текст;
  - `src/table.css` — скопирован без изменений (2162 строки, правок нет);
  - `src/App.tsx` — временный `GameScreen` на `useLocalGame`, стол получает
    состояние/действия/историю/ошибку; `onExit` возвращает на настройки.
- Проверенные сценарии (Firefox, `npm run dev`):
  - настройки → «Начать партию» → стол в фазе `bidding`, ход «Вы»;
  - торги: ставка через сетку и «Пас» — работают, боты ходят авто;
  - прикуп («Взять прикуп»), снос двух карт в зоны игроков и «Передать
    (2/2)» — работают, движок принимает;
  - финальный заказ через select + «Заказ N» — работает;
  - розыгрыш: карта играется, «Далее» после взятки; при ходе не в масть
    движок отклоняет, ошибка видна в плашке «Invalid play: Must follow lead
    suit …»;
  - счёт/история обновляются: за прогон 8 раундов в истории 8 строк;
  - drawer «Счёт» (стол-тинг + история) и «Правила» (38 полей, все
    `disabled`) открываются;
  - переключатель марьяжа «авто/вручную» работает, выбор сохраняется в
    `localStorage` (`marriageMode=manual`);
  - финальный overlay проверен временным harness (`?finished`, откатанный):
    победитель, таблица счёта, кнопки «Новая партия» / «Вернуться к
    настройкам» → возврат к экрану настроек;
  - ширина 386 px: горизонтальной прокрутки нет (`scrollWidth ===
    clientWidth`);
  - прогон с корректным следованием масти: 8 раундов, 0 ошибок в консоли,
    дублей таймеров нет.
- Команды:
  - `npx tsc --noEmit` — успешно;
  - `npm run build` — успешно (JS 221.17 kB, CSS 43.84 kB);
  - `grep -R "socket\|useAuth\|useNavigate\|useParams\|react-router"
    src/pages/GameTable.tsx` — пусто.
- Проблемы:
  - Отступление от плана: `useLocalGame` (задача 02) применяет действия
    синхронно через `stateRef` + `setState(next)`, а не через
    `setState(prev => …)`. Два вызова подряд (марьяж + карта) корректно
    применяются, потому что `stateRef` обновляется сразу; менять хук не
    потребовалось.
  - В `table.css` блок `@media` для узких экранов оставляет руку и поле
    со своими размерами, но сверхшироких выносов нет. Визуально стол на
    390 px читается, но точную вёрстку стоит проверить в задаче 08 (QA).
  - Автоматический прогон картой «первая в руке» иногда бьёт не в масть —
    это действие тестового автопилота, а не баг UI: ошибка движка корректно
    показывается в плашке и партия продолжается.
