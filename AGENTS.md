# AGENTS.md

## Commands
- **VCS:** Use `jj` (Jujutsu), never mutating `git` commands. Always pass `--no-pager`.
- **Verify:** `systemd-run --user --scope --quiet -p MemoryMax=8G -p MemorySwapMax=0 pnpm check`
- **Build:** `systemd-run --user --scope --quiet -p MemoryMax=8G -p MemorySwapMax=0 pnpm build`

## Rule → Enforcer

| Rule | Enforcer |
| --- | --- |
| Keep CSS dark/light & Pele theme tokens synced with TS (`#040804` dark ground, no legacy `#0B1120`/`#111827`) | `PELE_THEME_VARS`, `getCanvasBg`, `getSurfaceBg` (`shared/theme.ts`), `tests/invariants.test.ts` |
| Derive all sketch defaults & legacy migrations from one source (`SKETCH_DEFAULTS`) | `SKETCH_DEFAULTS`, `migrateLegacyElementStyle` (`shared/schema.ts`), `tests/invariants.test.ts` |
| Preload `Excalifont` explicitly for canvas-only boards & test `Ctrl+V` Mermaid paste path | `pasteMermaidToBoard` (`src/ui/mermaid-actions.ts`), `tests/ui-contracts.test.ts` |
| Place arrow labels at path midpoint, never endpoints | `getArrowLabelAnchor` (`shared/sketch.ts`), `tests/sketch-theme.test.ts` |
| Never let sequence arrow regex eat trailing hyphens from participant IDs | `parseMermaidSequence` (`shared/mermaid.ts`), `tests/properties.test.ts` |
| Keep ops/undo/id-dedupe/layout invariants finite and round-trip safe | `tests/ops.test.ts`, `tests/geometry.test.ts`, `tests/properties.test.ts` |
| Keep UI modals, board picker, and shortcuts decoupled from unrelated store re-renders | `tests/board-picker.test.ts`, `tests/ui-contracts.test.ts` |
