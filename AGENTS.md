# Заметки по проекту git-desk

Рабочие заметки для агента и для себя.

## Решения
- Стек скопирован с `~/1c-compare-files/desktop`: Electron 38 + esbuild (main/preload → CJS), renderer без фреймворка.
- Вся git-логика в `src/git.ts`, без Electron — проверяется `npm test` на фикстуре `scripts/make-fixture.sh`.
- Только чтение: for-each-ref / rev-list / log / diff / merge-base / fetch. Пушей, мёржей и полного клона нет.
- База сравнения: `origin/develop`, затем локальная `develop` (выбор пользователя). Значит, для локального
  репозитория индикатор смотрит на состояние последнего fetch — кнопка **Обновить** для этого и есть.
- Одна кнопка обновления (было две, Fetch и Обновить): `updateRepo()` сначала `git fetch`, затем
  перечитывание ветвей; ошибка сети не мешает перечитать кэш — текст ошибки в строке состояния (`state.notice`).
  Автообновление по фокусу окна остаётся без сети (`refresh(false)`, не чаще раза в 5 с).
- Четыре состояния: equal / develop-ahead / release-ahead / diverged (двухцветная точка, два счётчика).
- GitLab: `GIT_SSH_COMMAND` с `-i <ключ> -o IdentitiesOnly=yes -o BatchMode=yes -o StrictHostKeyChecking=accept-new`.
  Парольную фразу ключа не спрашиваем — нужен ssh-agent.
- Ветки берутся и локальные, и `origin/*`; при совпадении короткого имени выигрывает локальная.
- Режим «только чтение» (вариант А): bare-кэш в `userData/mirrors/<sha1(url)>.git`, `git init --bare` +
  `remote.origin.fetch=+refs/heads/*:refs/remotes/origin/*`, `promisor=true`, `partialclonefilter=blob:none`,
  затем `fetch --prune --no-tags --filter=blob:none origin`. Рабочей копии нет, ветки — в `refs/remotes/origin/*`,
  поэтому `listBranches`/`branchCommits` не меняются. `checkRepo` понимает bare (`--is-bare-repository`).
- `diff --shortstat` в кэше без блобов падает: вызываем с `GIT_NO_LAZY_FETCH=1`, при ошибке — `diff --name-only`
  и показываем число файлов. Ленивый fetch не включаем: он требует сети и ключа в момент клика.
- Один кэш на адрес (sha1 url); повторный вход — тот же каталог, `fetch` вместо `init`.

## Проверено
- `npm test` на фикстуре: все 4 состояния в локальном репозитории и в клоне (ветки только `origin/*`).
- Полный клон убран из интерфейса и IPC: единственный способ подключения к GitLab — bare-кэш.
- `git fetch --all` из окна (IPC `repo:fetch`): ок.
- Режим «только чтение» (IPC `gitlab:mirror`) на `file://`-фикстуре: кэш создаётся, все 4 состояния
  видны, `branchCommits` отдаёт merge-base и число изменённых файлов, повторный `fetch` — ок, `created:false`.
- Снимки интерфейса через `GITDESK_SHOT` (см. README).
