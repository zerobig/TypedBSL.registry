## Пакет

- имя:
- версия:
- репозиторий и коммит:

## Чек-лист

- [ ] запись получена командой `typedbsl package publish --version X`, а не собрана руками
- [ ] версия новая: уже опубликованные версии в записи не изменены
      (`git diff main -- packages/<имя>.json` показывает только добавление)
- [ ] `description` заполнено (его показывают `package search` и `package list`)
- [ ] `node scripts/build-index.mjs` — `index.json` обновлён в этом же PR
- [ ] `node scripts/validate.mjs --verify-hashes` проходит локально
