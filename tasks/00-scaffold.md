# Задача 00 — Каркас проекта и инструменты

**Status:** `[x] done`  
**Зависит от:** —  
**Исходники для чтения:** `frontend/package.json`, `frontend/vite.config.ts`,
`frontend/tsconfig.json`, `frontend/tailwind.config.js`,
`frontend/postcss.config.js`, `frontend/index.html` (в
`/home/user/opencode/card1000-project`).

## Цель

Создать самостоятельный статический проект в `/home/user/opencode/card1000-web`
с React + TypeScript + Vite + Tailwind. Пока без движка и игрового стола —
только рабочий каркас, который собирается и открывается в браузере.

## Что сделать

1. Создать в корне проекта:
   - `package.json`;
   - `vite.config.ts`;
   - `tsconfig.json` (+ при необходимости `tsconfig.node.json`);
   - `tailwind.config.js`, `postcss.config.js`;
   - `index.html`;
   - `.gitignore`;
   - `public/` (пока можно пустую или с `.gitkeep`).

2. Зависимости:
   - runtime: `react`, `react-dom`;
   - dev: `@types/react`, `@types/react-dom`, `@vitejs/plugin-react`,
     `vite`, `typescript`, `tailwindcss`, `postcss`, `autoprefixer`, `tsx`.
   - **Не добавлять**: `socket.io-client`, `axios`, `react-router-dom`,
     `@tanstack/react-query`, `zustand`, `clsx`, `tailwind-merge`.

3. Скрипты `package.json`:
   ```json
   {
     "dev": "vite",
     "build": "tsc --noEmit && vite build",
     "preview": "vite preview",
     "simulate": "tsx scripts/simulate.ts"
   }
   ```
   `scripts/simulate.ts` появится в задаче 02; на этом шаге можно не создавать
   или создать заглушку, которая печатает «not implemented yet» и выходит с
   кодом 0. Лучше создать заглушку, чтобы `npm run simulate` не падал.

4. `vite.config.ts`:
   - `base: './'` — обязательно для GitHub Pages;
   - `server.port: 3100`;
   - плагин React.

5. `index.html`:
   - `lang="ru"`;
   - title `Тысяча · 1000`;
   - тёмный фон страницы, чтобы не было белой вспышки;
   - favicon можно сделать inline SVG или не добавлять.

6. `src/main.tsx`:
   - монтировать `<App />` в `#root`;
   - **без** `StrictMode` (в web-версии он будет дважды запускать локальную
     игру и таймеры ботов).

7. `src/App.tsx` — временная заглушка:
   - красивый тёмный экран с надписью «1000 · Тысяча»;
   - подпись «Локальная игра с ботами»;
   - никакой логики.

8. `src/index.css` — Tailwind-директивы и базовые стили:
   ```css
   @tailwind base;
   @tailwind components;
   @tailwind utilities;

   html, body, #root { min-height: 100%; }
   body { margin: 0; background: #050d0a; color: #f1f6f2; }
   * { box-sizing: border-box; }
   ```

9. Обновить корневой `README.md`: убрать фразу «реализация ещё не начата»,
   оставить статус «каркас готов» и команды запуска. Если это делает
   субагент — просто дополнить README разделом «Текущий статус».

10. Скопировать `LICENSE` из исходного проекта (MIT) в корень
    `card1000-web`.

## Проверка

```bash
cd /home/user/opencode/card1000-web
npm install
npm run build
npm run dev    # открыть http://localhost:3100 и убедиться, что экран рендерится
```

Дополнительно:

```bash
# не должно быть сетевых зависимостей
grep -E "socket.io|axios|react-router|react-query|zustand" package.json || true

# сборка не должна ссылаться на абсолютный /assets
grep -o 'src="[^"]*"' dist/index.html
```

## Критерии приёмки

- [ ] `npm install` завершается без ошибок.
- [ ] `npm run build` создаёт `dist/` и завершается с кодом 0.
- [ ] `npm run dev` открывает страницу на `http://localhost:3100`.
- [ ] На странице нет ошибок в консоли браузера.
- [ ] В `package.json` нет сетевых зависимостей.
- [ ] `vite.config.ts` содержит `base: './'`.
- [ ] В `src/main.tsx` нет `StrictMode`.

## Результат

**Выполнено.**

- Изменённые/созданные файлы:
  - `package.json`, `vite.config.ts`, `tsconfig.json`, `tailwind.config.js`,
    `postcss.config.js`, `index.html`, `.gitignore`, `LICENSE`;
  - `src/main.tsx`, `src/App.tsx`, `src/index.css`;
  - `scripts/simulate.ts` (заглушка);
  - `public/.gitkeep`;
  - `README.md` (обновлён статус и команды).
- Команды и результат:
  - `npm install` — 135 пакетов, без ошибок;
  - `npm run typecheck` — успешно;
  - `npm run build` — успешно, Vite 5.4.21, `dist/` создан;
  - `npm run dev` — сервер на `http://localhost:3100`, HTTP 200;
  - `npm run simulate` — печатает заглушку;
  - в `dist/index.html` ассеты относительные: `./assets/...`;
  - сетевых зависимостей в `package.json` нет.
- Проблемы/заметки:
  - npm предупредил, что postinstall-скрипты `esbuild` не покрыты
    `allowScripts`; сборка при этом работает. Если в другом окружении Vite
    не найдёт бинарник esbuild — разрешить install-скрипты для `esbuild`.
  - `src/main.tsx` без `StrictMode`, как требуется.
  - Заглушка `scripts/simulate.ts` будет заменена в задаче 02.
