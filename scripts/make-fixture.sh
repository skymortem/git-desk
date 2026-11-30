#!/bin/bash
# Тестовый репозиторий: четыре состояния расхождения release-ветки с develop.
# Использование: bash scripts/make-fixture.sh [каталог]
set -e
ROOT="${1:-${TMPDIR:-/tmp}/gitdesk-fixture}"
rm -rf "$ROOT"
mkdir -p "$ROOT"
cd "$ROOT"

git init -q --bare origin.git
# Разрешаем partial clone (--filter=blob:none) для проверки режима «только чтение».
git -C origin.git config uploadpack.allowFilter true
git init -q -b main work
cd work
git config user.email t@example.com
git config user.name "Тест"
echo a > a.txt && git add . && git commit -qm "первый коммит"
git branch -M main
git checkout -qb develop

# release/1.0 и release/1.1 — создаются до правок в develop, поэтому отстают от него
git checkout -qb release/1.0 develop

git checkout -qb release/1.1 develop

# release/1.2 — свои коммиты в релизе
git checkout -qb release/1.2 develop
echo r2 > rel2.txt && git add . && git commit -qm "правка только в релизе 1.2"

# release/1.3 — расхождения в обе стороны
git checkout -qb release/1.3 develop
echo r3 > rel3.txt && git add . && git commit -qm "правка только в релизе 1.3"

git checkout -q develop
echo d1 > dev1.txt && git add . && git commit -qm "правка только в develop 1"
echo d2 > dev2.txt && git add . && git commit -qm "правка только в develop 2"

git checkout -q -b release/1.4 develop  # ровно как develop
git checkout -q -b release/1.5 develop  # только свои коммиты
echo r5 > rel5.txt && git add . && git commit -qm "правка только в релизе 1.5"

# hotfix-ветка расширения: release/*_cfe
git checkout -q -b release/1.5_cfe release/1.5
echo h1 > hotfix1.txt && git add . && git commit -qm "hotfix расширения 1.5"
git checkout -q develop

git remote add origin ../origin.git
git push -q origin --all

cd "$ROOT"
git clone -q origin.git clone
echo "готово: $ROOT/work (локальный) и $ROOT/clone (клон с origin/*)"
