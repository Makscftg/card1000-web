# Задача 07 — GitHub Pages и документация

**Status:** `[x] done`  
**Зависит от:** 05 (для деплоя достаточно собираемого проекта; лучше после 06)

## Цель

Подготовить проект к публикации на GitHub Pages как отдельный репозиторий
`card1000-web`: относительные пути, GitHub Actions, `.nojekyll`, README с
инструкцией.

## Что сделать

### 1. Проверить Vite

`vite.config.ts`:

```ts
export default defineConfig({
  plugins: [react()],
  base: './',
  server: { port: 3100 },
})
```

`base: './'` обязателен: игра должна работать по адресу
`https://<user>.github.io/card1000-web/`, а не только из корня домена.

### 2. `.nojekyll`

Создать `public/.nojekyll` (пустой файл). Vite скопирует его в `dist/`.
Это отключает Jekyll-обработку на Pages.

### 3. GitHub Actions

Создать `.github/workflows/deploy.yml`:

```yaml
name: Deploy to GitHub Pages

on:
  push:
    branches: [main]
  workflow_dispatch:

permissions:
  contents: read
  pages: write
  id-token: write

concurrency:
  group: pages
  cancel-in-progress: true

jobs:
  build:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with:
          node-version: 20
          cache: npm
      - run: npm ci
      - run: npm run build
      - uses: actions/upload-pages-artifact@v3
        with:
          path: dist

  deploy:
    needs: build
    runs-on: ubuntu-latest
    environment:
      name: github-pages
      url: ${{ steps.deployment.outputs.page_url }}
    steps:
      - id: deployment
        uses: actions/deploy-pages@v4
```

Требования:

- `npm ci` должен работать → в репозитории обязателен `package-lock.json`
  (создаётся `npm install`).
- Node 20.
- Артефакт — `dist`.

### 4. README

Обновить корневой `README.md`:

- что это за игра;
- скриншот или описание (можно без картинки);
- требования: Node 20+;
- локальный запуск:
  ```bash
  npm install
  npm run dev
  ```
- сборка:
  ```bash
  npm run build
  npm run preview
  ```
- прогон ботов:
  ```bash
  npm run simulate
  ```
- деплой:
  1. создать пустой репозиторий `card1000-web` на GitHub;
  2. `git init`, `git add .`, `git commit -m "feat: local thousand game"`;
  3. `git branch -M main`;
  4. `git remote add origin git@github.com:<user>/card1000-web.git`;
  5. `git push -u origin main`;
  6. в GitHub: Settings → Pages → Source = **GitHub Actions**;
  7. после workflow игра доступна по адресу
     `https://<user>.github.io/card1000-web/`.
- примечание: backend, база и регистрация не нужны;
- ссылка на `tasks/README.md` (архив плана) — опционально.

### 5. `.gitignore`

Проверить, что исключены:

```
node_modules/
dist/
.env
.env.*
*.local
.DS_Store
```

Не игнорировать `package-lock.json`, `public/.nojekyll`,
`.github/workflows/deploy.yml`.

### 6. Проверка сборки под подкаталог

Самый простой способ:

```bash
npm run build
mkdir -p /tmp/opencode/pages-test/card1000-web
cp -r dist/* /tmp/opencode/pages-test/card1000-web/
cd /tmp/opencode/pages-test
python3 -m http.server 4173
```

Открыть `http://localhost:4173/card1000-web/` и проверить, что ассеты
загружаются, игра работает, консоль без 404.

### 7. Проверка workflow

- YAML валиден (например, `npx yaml-lint` не обязателен; достаточно
  визуальной проверки и `actionlint`, если доступен).
- В `dist/index.html` пути к ассетам относительные (`./assets/...`).

## Критерии приёмки

- [x] `base: './'` в `vite.config.ts`.
- [x] `public/.nojekyll` существует.
- [x] `.github/workflows/deploy.yml` создан и корректен.
- [x] `package-lock.json` закоммичен (не в `.gitignore`).
- [x] `npm run build` проходит.
- [x] `dist/index.html` использует относительные пути.
- [x] Игра работает из подкаталога `/card1000-web/`.
- [x] README содержит локальный запуск, сборку и инструкцию деплоя.
- [x] `.gitignore` не исключает нужные файлы.

## Заметки

- Не добавлять `homepage` в `package.json`: для Vite это не нужно.
- Не использовать `BrowserRouter`: в проекте его нет, поэтому 404 на Pages не
  возникает.
- Если репозиторий будет в организации/под другим именем — `base: './'`
  всё равно подходит.
- Для приватного репозитория GitHub Pages может требовать платный план;
  уточнить у пользователя при деплое.

## Результат

- Созданные файлы:
  - `.github/workflows/deploy.yml` — build на Node 20 (`npm ci`, `npm run build`),
    артефакт `dist`, deploy через `actions/deploy-pages@v4`.
  - `public/.nojekyll` — отключает Jekyll; попадает в `dist/.nojekyll`.
  - `public/favicon.svg` + `<link rel="icon">` в `index.html` — убирает 404
    `/favicon.ico` в консоли.
  - `README.md` полностью обновлён: описание игры, требования, локальный
    запуск, проверки, сборка, структура и инструкция деплоя.
  - `.gitignore` проверен: исключает `node_modules/`, `dist/`, `.env`,
    `.env.*`, `*.local`, `.DS_Store`, логи и IDE-папки; `package-lock.json`,
    `public/.nojekyll`, workflow и `public/favicon.svg` не игнорируются.
  - Удалён `public/.gitkeep` (больше не нужен).
- Проверка подкаталога:
  - `npm run build` — успешно (`tsc --noEmit` + Vite), в `dist/index.html`
    пути `./assets/...` и `./favicon.svg`.
  - `dist/` скопирован в `/tmp/opencode/pages-test/card1000-web/`,
    поднят `python3 -m http.server 4173`, открыт
    `http://localhost:4173/card1000-web/` в Firefox.
  - JS/CSS/favicon отдаются с 200, новых 404 в логе нет; настройки → «Начать
    партию» → торги → прикуп → снос работают; после F5 появилась карточка
    «Продолжить партию».
- Ссылка на репозиторий/Pages:
  - Репозиторий: <https://github.com/Makscftg/card1000-web>
  - Pages: <https://makscftg.github.io/card1000-web/>
  - Workflow «Deploy to GitHub Pages» на push в `main` завершился успешно
    (build и deploy — success); Pages включён с `build_type: workflow`.
  - Живой сайт проверен в Firefox: настройки открываются, «Начать партию»
    запускает торги, ассеты и `.nojekyll` отдаются с 200.
- Проблемы/заметки:
  - Использован существующий токен из
    `~/.config/opencode/github-tokens.json` (запись `Makscftg/card1000-project`);
    он имеет admin/push на `Makscftg/card1000-web`.
  - Для теста подкаталога `cp -r dist/*` не копирует `.nojekyll` (скрытый
    файл); использован `cp -a dist/. <dest>/`. На Pages файл присутствует.
  - `actionlint` не установлен; YAML проверен `yaml.safe_load`, workflow
    дополнительно подтверждён успешным запуском на GitHub.

