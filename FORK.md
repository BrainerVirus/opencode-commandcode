# Fork: @brainervirus/opencode-commandcode (catalog fix)

Локальный форк с патчем каталога моделей Command Code.

## Что сломалось upstream

`command-code@1.94.0` изменил форму минифицированного бандла: enum провайдеров теперь
определяется инлайн-объектом `X_=(Q_={ANTHROPIC:"anthropic",...}).VERCEL_AI_GATEWAY`
вместо `Wt={...}` / `Bi={...}`, которые распознавал экстрактор. Из-за этого
`bun run sync -- --remote` падал с `Could not evaluate model catalog: Q_ is not defined`,
CI-синк не публиковал обновления с 2 декабря (issues #333–#339), и плагин
застрял на каталоге из `command-code@1.93.4` (105 моделей от 26.11.2026).

## Патч

`src/catalog.ts`:
1. **`extractEnumBindings()`** — новый экстрактор: собирает инлайн `X_=(Q_={...}).K`
   биндинги перед каталогом и подкладывает объект в eval-контекст
   (`Q_`, `Q_Context` и внешний `X_`). Форма — одиночная скобка `=\(Inner={...})`,
   вложенный `\(Outer=(Inner={...}))`.
2. **`buildEvalContext()`** — биндинги enum-ов применяются ДО `extractStringBindings()`.
3. **`API_ONLY_MODELS`** — 5 SKU, которых нет в бандле CLI 1.94.0, но они отданы
   provider API (`recursive/flint-v1.1:free`, `minimax/minimax-m4`,
   `thinkingmachines/inkling-2-small`, `reflection/beam-contributor:free`,
   `subquadratic/subq-savant-1.4`). Вливаются в каталог до фильтра availability.
4. Манифест: 111 моделей из command-code@1.94.0 (retired: flint-v1.0, Step-5-Preview).

## Как пересобрать

```sh
bun install
bun run sync -- --remote    # models.json / manifest.json / _version.txt
bun run build               # dist/plugin.js
bun test tests/unit/catalog*.ts   # 85 pass (только каталог-тесты)
bun run typecheck && bun run lint && bun run format:check
```

`bun test tests/unit/` целиком: 6 падений — **pre-existing** (проверено на чистом
HEAD-worktree: `bun` не в PATH у тестов, POSIX/Windows-пути в `pluginStateDir`,
`verify:release-candidate`/`verify-manifest-version` — зависят от окружения, не от патча).

## Конфигурация OpenCode (V2, `~/.config/opencode/opencode.jsonc`)

```jsonc
{
  "plugins": [
    {
      "package": "@brainervirus/opencode-commandcode",
      "options": {}
    },
    "file:///W:/Repositories/opencode-commandcode"
  ]
}
```

После сохранения OpenCode перезагружает плагины сам; если нет — `opencode reload`.

## Примечания

- Ветка/PR в upstream: опционально, PR с фиксами `extractEnumBindings` +
  `API_ONLY_MODELS` закроет catalog-break issues.
- Модели-«двойники» (`*:free` + paid SKU) имеют отдельные id — не склеивать.
- При обновлении `command-code` дальше 1.94.0 форма бандла может измениться снова:
  проверить `bun run sync -- --remote` и при новом «X is not defined» расширить
  `extractEnumBindings`/`extractStringBindings` под новую форму.
