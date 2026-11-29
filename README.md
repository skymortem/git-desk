# Git Desk

Десктоп-оболочка для локальной работы с git: список ветвей `release*`, дата последнего коммита в каждую
и индикатор расхождений с `develop`. Стек тот же, что у `1c-compare-files/desktop`: Electron + esbuild,
main/preload на TypeScript, renderer — ванильные HTML/CSS/JS, общение через `contextBridge`.

## Запуск

```bash
npm install
npm start          # сборка в dist/ и запуск окна
npm test           # проверка git-слоя на тестовом репозитории
npm run fixture    # создать тестовый репозиторий (4 состояния расхождения)
```

## Что показывает

Строка = одна `release*`-ветка:

| цвет | состояние | смысл |
| --- | --- | --- |
| зелёный | `develop +0 / release +0` | ветка совпадает с develop |
| жёлтый | `develop +N` | в develop есть коммиты, которых нет в релизной ветке |
| красный | `release +M` | в релизной ветке есть свои коммиты, в develop их нет |
| двухцветный (жёлтый+красный) | оба счётчика | ветки разошлись в обе стороны |

Дата справа — `%(committerdate)` коммита на конце ветки. Клик по строке показывает, какие именно коммиты
есть только в develop, какие — только в ветке, плюс точку расхождения и объём изменений (`git diff --shortstat`).

## Источники данных

Только чтение:

- `git for-each-ref refs/heads refs/remotes/origin` — ветки, дата, автор, тема коммита (в bare-кэше —
  только `refs/remotes/origin/*`);
- `git rev-list --left-right --count <база>...<ветка>` — счётчики расхождения;
- `git log <ветка> --not <база>` и наоборот — списки коммитов;
- `git fetch --all --prune` — по кнопке **Fetch** (с ключом из настроек GitLab, если он задан).

База сравнения: `origin/develop`, если он есть, иначе локальная `develop`. Мёржи, пуши, переключения
ветвей приложение не делает.

## GitLab по SSH-ключу

Кнопка «GitLab…» → SSH-адрес, приватный ключ (выбор файла), папка для клонирования:

- **Проверить связь** — `git ls-remote --heads` с этим ключом и вывод списка ветвей;
- **Клонировать и открыть** — `git clone` с `GIT_SSH_COMMAND="ssh -i <ключ> -o IdentitiesOnly=yes
  -o BatchMode=yes -o StrictHostKeyChecking=accept-new"`, прогресс построчно в лог; если папка уже
  репозиторий — вместо клона `git fetch --all --prune`.

Парольная фраза ключа не запрашивается: ключ должен быть добавлен в `ssh-agent` (`ssh-add <ключ>`).

## Режим «только чтение»: без локального репозитория

Кнопка **Только чтение, без клонирования** в панели GitLab не создаёт рабочую копию проекта. Вместо
этого в данных приложения (`~/Library/Application Support/git-desk/mirrors/<hash адреса>.git`) заводится
**bare-репозиторий** — хранилище только объектов истории:

```bash
git init --bare <кэш>
git remote add origin <url>          # + remote.origin.fetch, promisor=true, partialclonefilter=blob:none
git fetch --prune --no-tags --filter=blob:none origin
```

- Ветки складываются в `refs/remotes/origin/*` — как у обычного клона, поэтому база `origin/develop`
  и все сравнения работают без изменений.
- `--filter=blob:none` — partial clone: выкачиваются коммиты и деревья, но не содержимое файлов.
  Объём — единицы процентов от полного клона; на диске нет ни файлов проекта, ни рабочего дерева.
- Всё, что нужно приложению, читается локально и офлайн: `for-each-ref`, `rev-list --left-right --count`,
  `log`, `merge-base`. Кнопка **Fetch** обновляет кэш (`git fetch --prune --filter=blob:none origin`).
- Единственное ограничение: `git diff --shortstat` считает строки по содержимому файлов, а блобов в кэше
  нет. Поэтому в деталях ветки вместо «N files changed, +A −B» показывается число изменённых файлов
  (`git diff --name-only` по деревьям). Если нужны точные строки — полный клон.
- Если сервер не поддерживает partial clone, приложение сообщает об этом и выкачивает историю целиком —
  кэш всё равно остаётся bare, без рабочей копии.
- Удалить кэш — просто удалить каталог `mirrors/<hash>.git`; на репозиторий на сервере это не влияет.

## Настройки

`~/Library/Application Support/git-desk/settings.json`: последний репозиторий, SSH-адрес, путь к ключу,
размер окна.

## Служебные режимы (для проверки без человека)

```bash
GITDESK_SHOT=/tmp/shot.png ./node_modules/.bin/electron .       # снимок окна и выход
GITDESK_DEBUG=1 ...        # консоль renderer в stdout
GITDESK_EVAL='<js>' ...    # выполнить выражение в окне до снимка
```

## Файлы

- `src/main.ts` — окно, настройки, IPC;
- `src/git.ts` — вся работа с git (не зависит от Electron, покрыта `scripts/git-test.ts`);
- `src/preload.ts` — мост `window.app`;
- `src/renderer/` — интерфейс;
- `scripts/make-fixture.sh` — тестовый репозиторий с четырьмя состояниями.
