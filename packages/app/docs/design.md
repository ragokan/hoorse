# NSH tokens, icons and cursors

## 5. Token mapping

Use the app’s token names in classes. Split camel case at capitals and join nested keys with
hyphens; digits stay attached (`foregroundMuted` → `foreground-muted`, `surface0` → `surface0`,
`palette.zinc[400]` → `palette-zinc-400`). Use `bg-`, `text-` or `border-` for the property.
Keep alpha already in a token. `primary` is the foreground; `accent` supplies the brand fill.
A spacing step is 4 pt. Use an exact arbitrary value for sizes between steps.

## 9. Icons

The Lucide glyphs the app uses are the `ICONS` list in `packages/app/src/ui/icons/generate-icons.mjs` (canonical lucide file names, sorted; a lucide named import can be an alias). A new icon goes in that list. Run `bun src/ui/icons/generate-icons.mjs` in `packages/app`: it takes the glyphs from the `lucide` package and writes `assets/icons/**` and `src/ui/icons/registry.ts`. Every glyph is stroked at 1.7; the exceptions are in the generator.

## 13.1 The mouse pointer

Pressables show the platform's default arrow, as native macOS apps do; only the composer's Send/Stop discs and inline links in text show the pointing hand. A disabled control shows the arrow.

- `pressCursor(disabled, options?)` in `packages/app/src/ui/controls/cursor.ts` returns nothing (the arrow) unless `{ hand: true }` is passed, when it is `cursor-pointer` while enabled; `cursorClass(name)` gives the app's other cursors (`grab`/`grabbing`). Both return nothing on iPad and Android (`isNative`): on the iPad NSH turns a cursor into a UIKit pointer effect.
- The hand is opted into only at the composer's `DiscButton` (Send/Stop) and the generated-media file path in `features/timeline/rows/tool-call-details.tsx`; no other `pressCursor` call is needed. Markdown links and inline code links are drawn by NSH's `TextView` (or a `Link`), which shows the hand over its links itself. A caller's own `cursor-*` class wins.
- Left alone: full-screen focus and keyboard catchers (a View over the screen that takes the press to dismiss, `focusable={false}`), resize handles (NSH's `ResizablePanelGroup` shows `col-resize`), inputs (I-beam) and text.
- No NSH API reads a cursor: `nsh test --trace` prints each view's `cursor` beside its test id and accessibility label, and `packages/app/scripts/check-cursors.mjs` checks them. The cursor tests are the `dev/cursor.test.tsx` files under `src/ui/controls` and the composer, history, settings and sidebar features.

## Text sizes

Text sizes follow the runtime theme. Use `textSize` or `UiText`'s `size`, never Tailwind's `text-sm`/`text-base`: those are fixed when the app is built.
