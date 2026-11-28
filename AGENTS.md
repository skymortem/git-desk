# Заметки по проекту git-desk

Рабочие заметки для агента и для себя; в git не коммитится (см. .gitignore? — коммитится, но это внутренний файл).

## Решения
- Стек скопирован с `~/1c-compare-files/desktop`: Electron 38 + esbuild (main/preload → CJS), renderer без фреймворка.
- Вся git-логика в `src/git.ts`, без Electron — проверяется `npm test` на фикстуре `scripts/make-fixture.sh`.
- Только чтение: for-each-ref / rev-list / log / diff / merge-base / fetch / clone. Пушей и мёржей нет.
- База сравнения: `origin/develop`, затем локальная `develop` (выбор пользователя). Значит, для локального
  репозитория индикатор смотрит на состояние последнего fetch — кнопка **Fetch** для этого и есть.
- Четыре состояния: equal / develop-ahead / release-ahead / diverged (двухцветная точка, два счётчика).
- GitLab: `GIT_SSH_COMMAND` с `-i <ключ> -o IdentitiesOnly=yes -o BatchMode=yes -o StrictHostKeyChecking=accept-new`.
  Парольную фразу ключа не спрашиваем — нужен ssh-agent.
- Ветки берутся и локальные, и `origin/*`; при совпадении короткого имени выигрывает локальная.

## Проверено
- `npm test` на фикстуре: все 4 состояния в локальном репозитории и в клоне (ветки только `origin/*`).
- Клон по `file://`-адресу из окна приложения (IPC `gitlab:clone`): ок + список ветвей строится.
- `git fetch --all` из окна (IPC `repo:fetch`): ок.
- Снимки интерфейса через `GITDESK_SHOT` (см. README).
