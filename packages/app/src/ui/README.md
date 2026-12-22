# `src/ui`: Hoorse's styled controls, icons, tokens and appearance

> **Status: v1 ready.** Everything below is exported from `src/ui/index.ts`. Import from there
> (`import { Button, Icon, Menu, MenuItem, toast } from "../ui"`), never from `nsh/base` in features.
> See every control live: `nsh run src/ui/gallery/entry.tsx`.

Features never style `nsh/base` controls themselves and never write raw colors: a look the layer lacks becomes a variant here first. Components run once: pass signals' values in JSX (`value={name()}`).

## Tokens

`theme.json` is generated (`bun src/ui/appearance/generate-theme-json.ts`) with the defaults (Monokai Pro Darker,
UI 14.5, content 15, code 13.5, content and dock width 900 Standard). At run time `AppearanceProvider` replaces it with
the user's settings via `setTheme`. Token names are the `theme.colors` keys kebab-cased, with the same
meaning (packages/app/docs/design.md §5):

| Group | Tokens | Classes |
|---|---|---|
| Surfaces | `surface0` … `surface4` (the page, then its text mixed in at 4 / 7.5 / 11 / 20 %), `surface-sidebar` (the page's colour: sidebar, drawer, side panel), `surface-sidebar-hover`, `surface-sidebar-selected`, `surface-folder`, `surface-well` (code blocks, diffs, command output: the page 20 % toward black), `background`, `interaction-highlight` (the hover fill: the text at 4 %) | `bg-surface1`, `bg-surface-well` |
| Text | `foreground` (the text at 94 %), `foreground-unselected` (86 %: a list's unselected titles), `foreground-secondary` (70 %: nav labels, tool rows, pickers, ghost buttons, Kbd), `foreground-muted` (t3: the palette's dimmed tone lifted to WCAG AA on `surface2`; meta, ages, glyphs); the three levels are the mockup's t1, t2 and t3, with no dimmer tier (it failed AA). NSH's built-ins read their shadcn names (`popover`, `popover-foreground`, `primary`, `muted-foreground`, `card`, …, theme.ts); the app's code does not | `text-foreground-secondary` |
| Lines | `border`, `border-accent` (hairlines: the theme's text at 7.5 % and 13 %, `rgba()`), `border-over-page`, `border-accent-over-page`, `border-over-sidebar` (a filled box's ring: the line flattened over the page or the sidebar, where mockup 01's outside ring lands), `focus-ring` (the hardcoded `#20744a` focus outline), `tree-guide` (the Files tree's indent guides: a translucent step that reads at one weight on the sidebar, a hovered row and the page), `table-grid` (Markdown tables: opaque, `border` flattened over the header's `surface2`) | `border-border-accent`, `border-border-accent-over-page`, `bg-tree-guide`, `border-table-grid` |
| Brand | `accent` (fill: green on Dark, yellow on Monokai), `accent-bright`, `accent-foreground`, `success` (= accent) | `bg-accent text-accent-foreground` |
| Danger | `destructive`, `destructive-foreground` | |
| Status | `status-{success,danger,warning,merged,idle,running}`, `status-warning-strong` / `status-warning-strong-text` (the palette orange deepened and saturated, the text tone lifted to the warning's contrast; usage over 85%), `status-warning-tint`, `status-pill-*`, `status-pill-*-tint`, `status-dot-{success,danger,warning,running,waiting}`: each the theme's own signal (green, red, orange, purple, yellow, cyan; waiting is cyan), pill tints 11–13 % | `bg-status-dot-running` |
| Diff | `diff-addition`, `diff-deletion`, the line fills `diff-add-line`, `diff-remove-line` and changed-word fills `diff-add-highlight`, `diff-remove-highlight` (the theme's green and red at 11 % and 24 / 26 %; the gallery sample and the settings preview use them, tool-call diffs draw nsh's own tints) | `bg-diff-add-line`, `bg-diff-remove-highlight` |
| Selection | `terminal-selection-background` (the selection tint, Markdown's text selection; the terminal palette is gone with the Terminal) | `selection:bg-terminal-selection-background` |
| Palette | `palette-white`, `palette-black`, `palette-{blue,green,red,amber}-<n>` (Tailwind 3 hex; never `text-amber-500`) | `text-palette-amber-500` |
| Identity | `identity-fg-<name>` (the identity colours as text, glyphs, tiles and swatches); 24 names ordered for the picker grids, `indigo periwinkle violet mauve rose pink blush red coral orange stone amber gold lime forest mint emerald aqua teal lagoon cyan sky azure blue` (`IDENTITY_COLOR_NAMES`, shared with the host palette) | `bg-identity-fg-sky` |
| Sizes (numbers) | `text-size-{2xs,xs,meta,sm,note,compact,base,lg,xl,2xl,3xl,4xl,content,code}`, `line-height-{sm,base,content,bubble,code}` (`LINE_HEIGHT_RATIO` × the size: 1.4 UI text, 1.6 content and code), `content-max-width` (the transcript: Standard 900, Wide 1040, Wider 1240 or Full window 100%), `dock-max-width` (the composer, the cards waiting for an answer and the notices: the same column and width) | `text-(length:--text-size-base)`, `leading-(--line-height-base)`, `max-w-(--content-max-width)` |
| Fonts | `font-sans` (UI), `font-mono` (code: SF Mono where installed, else Menlo) | `font-mono` |
| shadcn extras | `card`, `primary-foreground`, `secondary`, `muted`, `input`, `ring`, `sidebar*` (for NSH built-ins only) | |

Rules:
- **Never `text-sm` / `text-base`**: they are fixed at build time. Font sizes follow Settings › Interface size:
  use `UiText size="sm"` or the class maps `textSize.sm` / `lineHeight.base`. (The size tokens are `text-size-*`,
  not design.md's `font-size-*`: NSH reads every `font-*` token as a font family.)
- **Radii are tokens**: `rounded-(--radius-control)`, `rounded-t-(--radius-container)`, `sizingRadius({ touch, pointer })` for a
  radius per sizing. The table is `src/ui/design/radius.ts` (the roles `control` 8, `container` 12, `small` 6, `stop` 10, `round` 8, and
  the `legacy-N` radii the rule would change, kept as they were). Never `rounded-lg`, `rounded-[7px]` or a number in a style:
  `scripts/radius.test.mjs` fails on them. Change a number there and run `bun src/ui/appearance/generate-theme-json.ts`.
- `nsh.json` `tailwind` sets `shadow-sm/md` = the popup
  shadows and `shadow-lg` = the mockup's raised card (`0 14 34 -14`, black at 60 %: the docked permission and question
  cards, the composer on wide windows and the panel dialog). Box shadows draw on the Mac and iOS; on Android only `elevation` is drawn, so a surface takes `class={cx(…, SHADOW_CLASS.lg)}` (`shadow-lg android:shadow-none`) with
  `android={{ elevation: SHADOW_ELEVATION.lg }}` (2 / 8 / 8, theme.ts `darkShadow`). Breakpoints `sm 576 md 600 lg 992 xl 1200`.
- Spacing is Tailwind's (4 pt step). Literals stay literal: `p-[10px]`.
- Raw colors live only in `theme.json` and `src/ui/tokens.ts`.
- Dynamic classes (`` `bg-${color}` ``) work, but keep literal token names out of class expressions or
  `nsh build` warns "unknown class"; build them in a helper (see `SEARCH_ROW` in controls/inline-input.tsx).

## Appearance: `src/ui/appearance`

```tsx
mount(() => (
  <Window id="main">
    <AppearanceProvider>{/* mounted after the first setTheme */}<App /></AppearanceProvider>
  </Window>
));
```

- `AppearanceProvider` reads `@hoorse:app-settings` from NSH `Storage`, probes the installed fonts a default stack
  needs (one family per stack at a time, so no "font not available" warnings), calls `setTheme`, then renders its children. It fills its parent (`flex-1`). The bundled fonts register on demand: `App.tsx` awaits `prepareBundledFonts()` before mounting the root, which reads the saved choice from `Storage` and registers only the selected bundled font(s) (`bundled-fonts.ts`); System registers none, and picking another bundled font registers it then. They need no probe. The bundled fonts are Mac, desktop web and Android only (`BUNDLED_FONTS_SUPPORTED`, `!isMobilePlatform || isAndroid`): on iOS and the phone/tablet idiom nothing is registered or offered, and the iOS packages hold no font file (`#bundled-font-files`, `font-files-none.ts`).
- `appearanceSettings()` (tracked) → `{ theme, uiFont, codeFont, uiBaseFontSize, contentFontSize, codeFontSize }`:
  `uiFont` and `codeFont` are ids of `UI_FONT_CHOICES` / `CODE_FONT_CHOICES` (`settings.ts`), `"default"` for the system face.
  The sizes are half points (13.5) and default by input (`DEFAULT_APPEARANCE_SETTINGS`, picked by `isNative`): the
  Mac 14.5 / 15 / 13.5, a phone or iPad 15 / 15.5 / 13. See Type scale below.
- `updateAppearance(partial | (current) => partial)` applies at once (clamped and sanitized) and saves
  behind.
- Storage: the appearance keys are written into the `@hoorse:app-settings` JSON object with read-modify-write;
  **other keys in that object are preserved**, so a general settings store may share the key (it must preserve
  these keys too). Other windows' changes are followed (`Storage.on("change")`).
- Font menus: `uiFontOptions` / `codeFontOptions` (tracked) are Default, then every listed bundled font
  (`UI_FONT_CHOICES`, `CODE_FONT_CHOICES` in `settings.ts`), with no installed-font check; on iOS and a phone/tablet web browser they are Default alone, and the font rows in Settings › Appearance are hidden. `uiFontChoice` /
  `codeFontChoice` are the one in effect (an unknown saved id is Default). Choosing a listed font resolves directly to
  the family its bundled font file registers under (`BUNDLED_FONT_FAMILIES`: Geist → `Geist`, Inter → `Inter Variable`,
  Geist Mono → `Geist Mono`); the menu label for Inter stays "Inter".
- Options for pickers: `THEME_OPTIONS` (`name`, `label`, `group`, `swatch`; 5 presets in this order: Dark, then Monokai Pro, Darker, Even Darker, Darkest; a saved theme the app no longer
  has, such as Dual Rail, falls back to the default), bounds `MIN_/MAX_UI_BASE_FONT_SIZE` (10–21), `…CONTENT…` (10–21),
  `…CODE…` (9–22).
- Default stacks per platform (`DEFAULT_FONT_STACKS`, chosen at run time by the shell's contract as
  `FONT_STACK_PLATFORM`): the Mac keeps the desktop stacks (`-apple-system, …` / `SFMono-Regular, Menlo, …`), iOS
  takes `system-ui` / `ui-monospace`, Android takes `normal` (React Native's name for Roboto) / `monospace`, and a
  browser in the phone or tablet idiom takes `system-ui` / `ui-monospace`. All mobile stacks are the system faces at
  their regular weight. The Default label is "System" on phones and tablets (`isMobilePlatform`; on iOS no other font is offered there) and "Default (SF Pro)"
  / "Default (SF Mono)" on the desktop (where the mono default still probes SF Mono, falling back to Menlo). On the
  desktop and mobile web the UI default's first entry is generic (`system-ui`), so it resolves with no probe.
  `DEFAULT_UI_FONT_STACK` / `DEFAULT_MONO_FONT_STACK` are this platform's.
- Fonts: `uiFont()`, `monoFont()` (computed) → `{ family, weight? }`. `monoFont().weight` is
  set only by a stack that names a weight (`SFMono-SemiBold` is 600; the default `SFMono-Regular` has none); code surfaces apply
  it with `style={codeFontStyle()}` (`{ fontFamily, fontWeight? }`, tracked). On macOS an SF Mono face resolves to
  `ui-monospace` (`SYSTEM_MONO_FAMILY`, `drawableFace(font, os)`): NSH finds an installed `SF Mono` only at its
  regular weight (at 600 or bold it draws the proportional system font, measured on macOS 27), while
  `ui-monospace` is the system's SF Mono at every weight. The family is still probed first, so a Mac without SF
  Mono falls to Menlo. `SFMono-*`, `SF Mono` and `SFMono` all resolve this way. Ligatures and contextual alternates are off everywhere (`NO_LIGATURES` in `appearance/fonts.ts`, `liga`/`clig`/`calt`/`dlig` at 0): the static `fontFeatureSettings` style inherits from `AppearanceProvider`'s root view and is carried by `UiText` and `codeFontStyle()`/`codeTextStyle()`.
- Code weight: the default stack is `SFMono-Regular`, so every code surface draws the regular 400 (the mockup's) and code keeps its own weights when text draws lighter. `UiText mono` and `TextField mono` take
  `codeFontWeight(requested?)`: the face's weight if the stack names one, or the asked one (`weight="bold"` is 600); `undefined` otherwise. Code `Text` with
  the raw `font-mono` class takes the face with `style={codeFontStyle()}`.
- Pure helpers: `scaleFontSize(ui, content, code, input)`, `FONT_SIZE` (the ladder per input), `LINE_HEIGHT_RATIO` / `lineHeightOf(size, ratio)` (every computed line height), `buildNshTheme(...)`.
- Colour maths: `src/ui/color.ts` (`parseHexColor`, `hexColorWithAlpha`, `flattenColorOver`, `oklabLightness`,
  `translucentStep`), used by the theme builder (`tokens.ts` `buildInkColors`, Ink & Signal: every theme's surfaces,
  lines, text levels and signals mixed once from its palette at load; nothing is mixed while rendering).

## Type scale

The sizes are the mockup's. `uiBaseFontSize` is `base` itself; `contentFontSize` and `codeFontSize` are `content` and `code`. Every other step is
a role in `FONT_SIZE`, a table per input (`pointer`: the Mac; `touch`: the iPhone, iPad and Android, which use the phone's
frame, the iPad too), scaled by the base's ratio to that input's default in half points. The phone's frame sizes its roles on its own
(a meta line 13 beside a chip 12.5), so its table is explicit, not the Mac's scaled; its `sm` is above its `note`.

| Step | Mac (15 / 15.5 / 15) | Phone (15 / 15.5 / 13) | Roles |
|---|---|---|---|
| `2xs` | 12.5 | 12 | keycaps |
| `xs` | 12.5 | 12 | pills (the phone's 12), section labels, key hints, the usage pin |
| `meta` | 13 | 12.5 | ages, footers, dividers, counts, chips (Mac) |
| `sm` | 13 | 13 | meta lines, group headers |
| `note` | 13 | 13 | header project, attachment names, notes, errors, the phone's subtitles and chips |
| `picker` | 14 | 14 | the composer's model, reasoning and access picker labels |
| `compact` | 14.5 | 14 | tool rows, summaries, answered lines, buttons, the phone's rows |
| `base` | 15 | 15 | nav rows, titles, controls, placeholder |
| `lg` | 16.5 | 16 | headings, the phone's title and nav |
| `xl` | 18.5 | 18 | sheet titles |
| `2xl` | 20.5 | 20 | new session title |
| `3xl` | 24 | 23 | machine page title |
| `4xl` | 28 | 27 | settings page title |
| `content` | 15.5 | 15.5 | chat text, Markdown, the composer's text |
| `code` | 15 | 13 | code blocks, diffs, tool output |

`scaleFontSize(ui, content, code, input)` is the pure ladder (theme.json, tests); `fontSizes()` (tracked) is this device's steps now, and
`scaleFontSize` from `ui/appearance` is the same for this device's input. Read the steps there, not a ratio.

**Line heights** are `LINE_HEIGHT_RATIO` of the size (`lineHeightOf(size, ratio)`; tokens `line-height-*`): `ui` 1.4 (the components' rows are
`round(base × 1.4)`), `content` 1.62 (prose), `bubble` 1.55, `code` 1.6 (a code block's 22 px lines at 13.5 px). `leading` on a
`UiText` takes `sm`, `base`, `content`, `bubble` or `code`.

**Weights** live in `ui/design/weights.ts`, the only file with a weight number: `WEIGHT_BASE` (equal to `nsh.json` `tailwind.fontWeight`, which `weights.test.ts` and `scripts/weights.test.mjs` check) is the text table: regular 350, normal 300, book 400, medium 450, semibold 500, bold 550, the same on every device. Settings › Appearance › Fonts › **Font weight** (`textWeightOffset`: −100, −50, 0, +50, +100; default 0, per device) adds its step to text weights only, clamped to 200–650 (`MIN_TEXT_WEIGHT`/`MAX_TEXT_WEIGHT`: normal at −100 is 200 and bold at +100 is 650, so the six tokens stay different at every step); the appearance store binds one reader (`bindWeightOffset`) to the settings signal, so a change re-runs what reads a weight and nothing else. Code never takes the offset: `CODE_WEIGHT_BASE` (normal 400, book 500, medium 550, semibold 600, bold 600) tops out at 600 (`MAX_CODE_WEIGHT`; a stack's `SFMono-Bold` is 600 too) and covers code blocks, diffs, command output and the file Editor. `weightClass(name)` (a `font-[NNN]` class) and `weightValue(name)` resolve a text weight; `codeWeightValue(name)` resolves a code weight. Never a `font-<name>` class or a numeric `fontWeight` (`scripts/weights.test.mjs` fails on both, outside the module; test files are skipped). NSH's `font-<name>` classes are build-time constants and `font-(number:--w)` / `font-[var(--w)]` do not resolve a weight, which is why the weight is a number resolved in JS. `AppearanceProvider`'s root carries the regular weight at the offset, which every `Text` with no weight of its own inherits; code (`codeFontStyle`, `codeFontWeight`), the Editor and the DiffView carry the code face's weights. Native menus and pickers, notifications and window titles, TextView's task-list check and the syntax colours' own weights keep their native weights. On macOS a numeric weight draws continuously (NSH nightly `f8a249d`, measured in headless macOS frames: text width and ink change at every 50 step, so a 50 step moves every token). iOS is not verified; the 0.10.0 crates map it to nine system faces, 100 apart, which would move a 50 step only where it crosses 350, 450, 550 or 650. Android's variable fonts draw the exact number. A text that does not change between 0 and ±50 on the Mac is one the offset misses; on iOS compare it at ±100 too until that is measured. The sidebar rows,
chat and Markdown body, the cards' labels and the composer's text and toolbar labels draw at book (400); in the stream the
cards' titles and buttons keep medium (450), headings stay bold (550) and strong text draws semibold (500 at 0); the stream's one-step lift stops there. The settings-like views (Choose host,
Add project, Usage, Hosts, Settings, Machine, Automations, History), the composer's model and agent labels, the
side panel's tab rows (the shared tab label carries no `control` flag, so only wrapped rows lift) and the Files panel
wrap in `BookTextProvider`, which draws their regular text
(no weight, or normal) at book (400) and leaves set weights and control labels (buttons, menus, segmented controls) alone;
inputs inside take `scopedInputWeightClass()` (book, like the composer). The mockup's weights take the
nearest token (`MOCKUP_WEIGHT`, in `ui/design/weights.ts`): 400 and 450 → normal, 500 and 550 → medium, 600 and 620 → semibold, 650 → bold. Code is the regular
weight (400; the default stack is `SFMono-Regular`): a role asks for bold with `weight="bold"` (600).

**Tracking** is the `tracking` prop of `UiText` (`TRACKING`, em of the size, drawn as points): `snug` −0.005em (the Mac's header title), `tight`
−0.01em (titles, headings), `wide` 0.08em (uppercase section labels).

**Roles** (`textRole(name)`, spread on a `UiText`; one table for both inputs): `meta` (`meta`), `title` (Mac `base` 550 snug; phone `lg` 550 tight),
`question` (`base` 400), `placeholder` (`base`, the input's size), `picker` (`picker` 14 on both), `verb` (`compact`
medium 450), `section` (`xs` 500 wide).

## Text: `text.tsx`

| Export | What |
|---|---|
| `UiText` | `size?: TextSize` (`2xs xs meta sm note picker compact base lg xl 2xl 3xl 4xl content code`, default `base`), `color?: ColorToken` (default `foreground`; NSH's default is black, so always use `UiText` or set a color), `weight?: "normal"\|"medium"\|"semibold"\|"bold"`, `tracking?: "snug"\|"tight"\|"wide"` (em of the size), `mono?` (the code face, regular; `weight` asks for bold: `codeFontWeight`), `leading?: "sm"\|"base"\|"content"\|"bubble"\|"code"`, `numberOfLines?`, `ellipsizeMode?: "tail"\|"head"\|"middle"\|"clip"` (where `numberOfLines` cuts; `head` keeps a path's end, the project row's directory), `role?: AccessibilityRole` (`header`, `alert`, …), `selectable?`, `class?`, `style?`, `testID?` |
| `IDENTITY_FOREGROUND_DARK` | the identity colors' foregrounds on dark surfaces (hex, by name: the agent editor's color choices) |
| `textRole(name)`, `MOCKUP_WEIGHT`, `TRACKING` | the named roles (props to spread on a `UiText`), the mockup-weight → token map, the tracking steps (see Type scale) |
| `textSize`, `lineHeight` | class maps (`textSize.base` = `text-(length:--text-size-base)`) |
| `textClass(props)` | the composed class string, for `Input`s and other text hosts |
| `ColorToken` | the theme's color token names (type) |

## Icons: `icons/`

| Export | What |
|---|---|
| `Icon` | `name: IconName`, `size?: "xs"\|"sm"\|"md"\|"lg"\|number` (12/14/16/20, default 16), `color?: ColorToken` (default `foreground`), `hoverColor?` (applies while the nearest `group` is hovered), `strokeWidth?: 1.7\|2\|2.2\|2.4`, `filled?` (the glyph filled with its color too, as for the pinned usage pin, `fill: foreground`, and Stop's square; only icons in `FILLED_VARIANTS`, `pin` and `square`, have one, others draw their outline), `runtimeColor?: string \| null` (a color from data over `color`: an Agent's own on its star, model-picker-panes.tsx `AgentIcon`; a CSS color string, never a literal in code; empty keeps `color`, and NSH logs and ignores one it can't read), `accessibilityLabel?` (else hidden from screen readers), `class?`, `style?` |
| `LUCIDE_ICON_NAMES`, `CUSTOM_ICON_NAMES`, `IconName` | the 103 lucide 1.83.0 icons the app imports (design.md §9's 150 plus `monitor-smartphone`, Settings › Host › Devices) + `claude effort-level-1` to `effort-level-5` (the Thinking meter's five bars) `gateway gemini openai opencode opendesign hoorse-logo` |
| `ICON_SIZE`, `iconPixelSize(size)` | the icon size scale and its pixel conversion |
| `ICON_DEFAULT_COLOR`, `iconTintClasses(color?, hoverColor?)` | the classes an `Icon` emits: `tint-<color>` (default `foreground`) and `group-hover:tint-<hoverColor>`; `icons/dev/icon-tints.test.tsx` checks every `ColorToken` with `token()` |
| `FileIcon` | `fileName`, `size?` (16): the material-icon-theme icon by extension (58 icons, toned to chroma 0.65 in OKLab as `file-icon-svg.ts` does), `_default` otherwise. The Machine page's runtime names resolve to their language icons (`runtime.bun` bun, `runtime.node` nodejs, `runtime.deno`, `.py`, `.rb`, `.go`, `.java`, `.dockerfile` docker, `.rs`, `.php`, `.swift`) |
| `fileIconName(fileName)` | the icon name a file gets |

Icons are template SVGs tinted by `tint-<token>`, stroked 1.7 (the Ink & Signal mockup's). Other stroke widths exist
only for specific icons (`2.4` plus; `2.2` folder-plus, keyboard, folder, circle-dashed, check,
x; `2` chevron-right); other combinations fall back to 1.7. Where the mockup draws a glyph of its own, the app uses
it (custom `dots`, `dots-vertical`, `sidebar`, `panel`, `chat`, `tasks`, `gauge`, `code`) instead of Lucide's. Add an icon: put its
name in `generate-icons.mjs`, run `bun src/ui/icons/generate-icons.mjs` (reads lucide from the workspace
`node_modules`, writes `assets/icons/**` and `registry.ts`). File icons are vendored SVGs in `assets/icons/files/`, picked by `file-icon-registry.ts`.

## Motion: `motion.ts`

`PopupAnimation` (`"menu"`: 150 ms linear fade and scale in, gone at once on close: `Menu`, `ContextMenu`,
`Popover`'s default; `"fade"`: 80 ms `ease` in and out: `HoverCard`, tooltips; `"none"`: shown at once
once placed: `Select`, `ComboboxPopover`'s default; see its doc for the origin of each).
`MOTION` (ms: `menuOpen` 150, `tooltipFade` 80, `hoverCardCloseGrace`
100, `hoverCardFade` 80, `dialogOpen` 160 / `dialogOffsetY` -4, `switchToggle` 180, `toast` 2200, `statusRingPeriod` 900,
`spinnerPeriod` 750, `syncedLoaderPeriod` 950, …), `EASING` (CSS timing names), `shimmerDurationMs(width)`.
Use them in styles (`transitionDuration: MOTION.menuOpen`).
The shared indicator clock (indicator-motion/): `INDICATOR_STEP_MS` (30 steps a second), `indicatorSteps(period)`,
`indicatorPhase(now, period, steps)` → `{ step, remainingMs }`, and `playOnSharedClock(motion, remainingMs, hold, loop)`:
a stepped native loop that holds until the next step turns over, so every ring and loader turns at the same
instant (they share frames) and ignores Reduce Motion.

## Controls: `controls/`

| Export | Props (summary) |
|---|---|
| `Button` | `variant?: "default"\|"secondary"\|"outline"\|"ghost"\|"destructive"` (default secondary), `size?: "xs"\|"sm"\|"md"` (default md; 30/32/44 tall, the mockup's `.btn` 30; glyph 14/14/16; the primary 14 in at the sides on xs and sm, the others 12), `labelWeight?: TextWeight` / `labelSize?: TextSize` (override the label's weight or UiText step; the question and permission cards use both), `leftIcon?: IconName`, `trailing?` (e.g. `<Kbd>`), `loading?`, `disabled?`, `accessibilityLabel?` (defaults to a string label), `accessibilityHint?` (what pressing it does: the queue button's), `onPress`, `children` (label). Ink & Signal: `default` is the one primary (accent fill, semibold label), `outline` the quiet one (no fill, `border-accent`, `surface2` hovered), labels medium, radius 9 (xs, sm) or 12 (md). Variants with their own geometry (`size` does not apply, no press dimming, plain Pressables): `"tile-primary"` (welcome-screen.tsx action buttons: row, gap 12, padding-y 16, radius xl, 1 px border, 18 pt glyph, medium label; `surface2` + `border`, or `accent`), `"bare"` (back-header.tsx back button: padding 8, radius lg, no fill or hover fill, `foreground-muted` 20 pt glyph; pass `accessibilityLabel` when icon-only) |
| `IconButton` | `icon`, `accessibilityLabel` (required), `size?: "large"\|"small"\|"overlay"` (28 radius 8 / 20 radius 6 / 40 radius 12 with a 22 pt glyph over a full-window image; all 44 touch-sized with a 20 pt glyph), `round?`, `active?`, `disabled?`, `color?` / `hoverColor?` (muted → foreground), `strokeWidth?`, `tooltip?: string`, `shortcut?: string[]`, `tooltipPlacement?` (bottom), `hitSlop?` (press area outside the frame; a small pointer button defaults to 4 pt a side for the 28 pt Mac floor, capped to half the gap beside another button, unless the caller passes its own as the Files explorer's 8 does), `tooltipDelay?` (ms, default 0 as `HeaderToggleButton` does; the sidebar header row and pane toolbars pass `TOOLTIP_DELAY.toolbar`, 300), `expanded?: boolean \| null` (`aria-expanded`; with `hasPopup` it is held highlighted while true, icon-button-chrome.ts's `open`, a menu trigger's; a panel toggle, header-toggle-button.tsx, is only announced), `hasPopup?`, `onPress`, `children?` (custom glyph); the glyph carries the `<testID>-icon` test id |
| `DiscButton`, `DiscTone` | the composer's round filled button: `accessibilityLabel`, `accessibilityHint?`, `tone?: "accent"\|"stop"` (accent disc, `accent-foreground` glyph; stop: the theme's red, the app's only red fill, a rounded square rather than a disc, with lucide's `square` filled `surface-sidebar` inside), `sizing?: "pointer"\|"touch"` (pointer, default: 28 pt, 16 pt glyph, the keyboard ring; touch: 36 pt, 20 pt glyph, presses up to a 44 pt target on every side, no tooltip; Stop is 30 pt with a 10 pt radius pointer-sized, a 40 pt disc touch-sized, its `sm` glyph, `TOOLBAR_STOP_SIZES`. The composer passes `touchSize`/`touchGlyphSize` overrides for its 32 pt discs; its box takes `-my-px` so the 28 pt toolbar row keeps its height), `icon?` (default `arrow-up`; Create's `corner-down-left`), `loading?` (14 pt spinner, busy), `disabled?` (0.5), `tooltip?` + `shortcut?` / `chord?` (pointer: above, 8 pt, at once), `onPress?`, `testID?` (the disc: `<testID>-disc`). Touch only: `onLongPress?` (one contact presses once: NSH runs no press after a long press), `onContact?(down)` (a finger went down / the contact ended: released, cancelled, or the button went away under it) and `held?` (the caller's hold from `onContact`: a disabled disc keeps taking a held contact, so its end still arrives, `useSendGesture`'s `!held && disabled`). The caller spaces it (4 pt pointer, 12 pt before the composer's touch discs, so their side slops stay clear). 0.7 opacity pressed |
| `TooltipContent`, `TOOLTIP_DELAY` | for any view's `tooltip` prop: `label`, `keys?` / `chord?`, `placement?` (top), `offset?` (6), `delay?` (0), `maxWidth?`, `children?`. `TOOLTIP_DELAY`: the `delayDuration`s, `instant` 0, `row` 250, `toolbar` 300, `tab` 400. `disabled?` never shows it |
| `HideTooltipsWhile`, `TooltipsHidden`, `popupOpenState` | `HideTooltipsWhile { when, children }` hides every `TooltipContent` made inside it while `when` (nesting adds up). `Menu`, `ContextMenu`, `Popover`, `Select` and `ComboboxPopover` do it on their trigger already, so **don't hide a trigger's tooltip by hand there** (`tooltip={open() ? undefined : …}`); wrap the trigger of any other popup. Without it a tooltip re-shown by the pointer resting on the trigger sits over the open popup and the first Escape closes the tooltip, not the popup. `TooltipsHidden`: the context (`() => boolean`); `popupOpenState(controlled)`: a popup's open state from its controlled `open` or what it last reported |
| `Pressable`, `PRESSABLE_HIGHLIGHT`, `PRESSABLE_FOCUS_RING` | a pressable surface with the caller's content and layout (`class`, `style`, children): every `nsh/base` Button prop (`selected`, `expanded`, `busy`, `role`, `accessibilityLabel`, `tooltip`, `onPress`, `onPressDown`, `onPressUp`, `onContextMenu`, `hitSlop`, `testID`, …); `highlight?: "none"\|"sidebar"\|"surface1"\|"surface2"\|"surface3"\|"interaction"` (the fill while hovered, pressed or selected: tree rows `sidebar`; default none); `focusRing?: "outside"\|"inside"\|"none"` (default outside, the app ring; `inside` for rows in clipped lists). States as classes: `hover:`, `active:`, `selected:`, `aria-expanded:`, `disabled:`; add `group` for `group-hover:` content |
| `Kbd`, `formatShortcut`, `normalizeDisplayChord`, `hardwareKeyboardPresent()` | `Kbd` draws nothing without a hardware keyboard (iOS and Android, where none is detected), so callers check neither; `formatShortcut(keys)` is `keymap.label`: Apple's symbols (⇧⌘K, ↩ ⎋ ⇥ ⌫) on macOS and iOS and in a browser on one, `Ctrl+Shift+K` (Enter, Esc, Space) elsewhere. `?` and `1-9` are display-only names that pass through after the modifiers. `keys?: string[]` (`["mod","shift","k"]` → ⇧⌘K; key names are keymap's, case-insensitive: `Enter Backspace Esc Space Tab Delete Left Right Up Down`), `chord?: string[][]`, `color?: ColorToken` (the text, default `foreground-secondary`; the add-project flow's footer keys are `foreground`); each step is one view in a `border-accent` hairline, radius 4 |
| `StatusDot`, `StatusRing`, `StatusIndicator`, `StatusIcon`, `StatusGlyph`, `StatusBadge` | `StatusIcon { bucket, backdrop, testID?, children }` (status-icon.tsx, the panel tabs' `PanelTabIcon`): a 14 pt glyph, centred, with the running ring 5 pt past its bottom-right corner (its frame knocked out of `backdrop`, label "Agent running"), an 8 pt dot 2 pt out with a 1 pt `backdrop` border (failed, usage limited, attention), or the 12 pt needs-input alert 3 pt out (CircleAlert filled `status-dot-warning`, stroked `surface0`); other buckets draw the glyph alone; the mark is `<testID>-mark`; `StatusBadge { label, variant?: success\|warning\|error\|muted\|idle\|running\|waiting }` (the mockup's `.pill`: a tinted pill, no outline, a medium `xs` label in a box 18 tall, 21 on touch); `StatusIndicator { bucket, backdrop? }`; `StatusDot { color, size? }`; `StatusRing`'s head turns in 27 steps per 900 ms on the shared clock (status-ring/geometry.ts `STATUS_RING_STEPS`) |
| `StatusBucket`, `STATUS_PRESENTATION`, `STATUS_BUCKET_ORDER`, `STATUS_GEOMETRY` | the bucket model (labels, badge variant, glyph, dot) |
| `Spinner`, `SyncedLoader` | `Spinner { size?: "small"\|"large"\|number, color? }`; `SyncedLoader { size? (10), color? }`: each dot steps through its six opacities natively (held, `step-end`) on the shared clock, so all loaders show the same step and no JS timer runs |
| `Alert` | `title?`, `description?`, `variant?: default\|info\|success\|warning\|error`, `size?: sm\|md`, children = actions |
| `TextField`, `TextFieldChrome` | `value?`, `defaultValue?`, `onChange?(value: string)`, `onSubmit?(value)`, `placeholder?`, `size?: xs\|sm\|md` (30/32/44), `disabled?`, `masked?`, `autoFocus?`, `returnKeyType?` (the keyboard's return key: `next`, `done`, …), `maxLength?`, `mono?: boolean (the code face at the code size and line height, as the automation form's code fields), `leading?`, `trailing?`, `accessibilityLabel?`, `testID?`; `chrome?: "field"\|"settings"\|"sheet"\|"rename"` (field: `FormTextInput`, default; settings: appearance-section.tsx font family / size inputs, min 36, 12 × 8, radius 6, 1 pt `border`, `surface2`; sheet: add-host-modal.tsx, 16 × 12, radius 8, `surface2`; rename: **the standard input**, `AdaptiveTextInput` in rename-modal.tsx (the commit dialog and every rename dialog): padding 12, radius 6, 1 pt `border`, `surface0`, `base` text, and while focused the 2 pt `accent` ring 2 pt outside; the other plain boxes have no hover / focus states, and all ignore `size`), `style?` (the box's, after the chrome), `align?: "left"\|"right"`, `readonly?` (not editable, full opacity), `selectTextOnFocus?`, `keyboardType?` (`number-pad`, `url`, …), `autoCapitalize?` (none), `autoCorrect?` (off), `onBlur?`, `submitBehavior?: "blurAndSubmit"\|"submit"\|"newline"` (one line's default reports `onSubmit` and leaves the field; `submit` keeps the focus, as a find bar's return goes to the next match) |
| `BareInput` | an input with no chrome (no border, padding, margin or fill; `foreground` text, `foreground-muted` placeholder, no autocorrect): every `nsh/base` Input prop, `size?: TextSize` (base), `class?` (the caller's box and type), `onEscape?` (Escape while focused and not composing: NSH inputs keep their keys, so it binds `escape` through `keymap` while focused). `bareInputClass(size?)` is its look as a class string: NSH's `Command` draws nothing of its own, so every Command search field (`searchClass`) takes it, or its text is the platform's near-black |
| `SearchInput` | a search glyph and a bare input, no field chrome: `variant?: "inline"\|"sheet"` (inline: a popover's search row under its header, padding 12 × 8, 1 pt `border` below, 14 pt glyph, the model picker's; sheet: a dialog header's, padding 24 sides and 12 below, 16 pt glyph), `rowTestID?`, every `BareInput` prop (`placeholder` default "Search", also the label) |
| `InlineTextField`, `InlineCommitVia` | rename in place: `initialValue`, `onCommit(text, via: "enter"\|"blur")`, `onCancel()`, `accessibilityLabel`, `placeholder?`, `readOnly?` (holds the submitted text while saving), `testID?`. As big as its slot (`h-full w-full`), a 1 pt `accent` outline 2 pt outside, radius sm; takes the focus with the text selected; one outcome only; a blur before the first focus doesn't count |
| `FormField` | `label`, `hint?`, `error?` (replaces the hint), children = the control |
| `SearchField`, `SearchFieldHandle` | `value`, `onChange(value)`, `placeholder?`, `clearTestID?`, … (clear button while not empty); `autoFocus?`; `onEscape?` (Escape while focused and not composing, bound as `TextField`'s); `ref?(handle)` → `{ isFocused(), focus(), blur() }` |
| `Switch` | `checked`, `onChange?(checked: boolean)`, `disabled?`, `accessibilityLabel?`, children = label |
| `SegmentedControl` | `options: { value, label, icon?, disabled?, testID? }[]`, `value`, `onChange(value)`, `size?: xs\|sm\|md`, `wrap?` |
| `Select` | `options: SelectOption[]` (`{ value, label, description?, icon?, disabled?, group? }`), `value: string\|null`, `onChange(value)`, `accessibilityLabel`, `placeholder?`, `size?: sm\|md`, `loading?`, `disabled?`, `searchable?` (search row on top; it matches the label and the description), `searchPlaceholder?`, `emptyText?`, `trigger?` (e.g. `DropdownTrigger`), `title?` (select-field.tsx `title`: on iOS and Android a titled select is a Combobox, `ComboboxPopover`, a sheet titled `title` in the compact layout and a popover at the trigger on a wide iPad, without option groups; its picker's test id is `<testID>-picker`; the desktops keep the list popup), `testID?`, `searchTestID?`; `SelectOption.leading?: JSX` (any element in the 16 pt slot: a `foreground` glyph, a project icon, a host dot); `placement?` / `align?` (default `nsh/base`'s: below, start; the composer toolbar's `placement="top"`), `margin?`, `popupMinWidth?` (border included: the combobox `minWidth`), `open?` / `onOpenChange?(open)`, `optionTestID?(value)` (on each drawn row); `SelectOption.testID?` (one row's, over `optionTestID`) |
| `ComboboxPopover`, `ComboboxOption`, `COMBOBOX_ROW_CLASS`, `COMBOBOX_SEARCH_ROW_CLASS` | **the searchable picker** (the host and project pickers, the sidebar's hosts picker, the host chooser): `trigger` (any element; it is placed against it; optional with `anchor`), `anchor?` / `flip?` / `margin?` (8) (see **Anchoring** below), `options: ComboboxOption[]` (`SelectOption` + `searchText?` matched but not shown, `trailing?`, `trailingAction?`: a button floated beside the row over a 14 pt slot it keeps, 34 pt wide and the row's height, so it never presses the row, though hovering it highlights the row: the hosts picker's settings button), `value?` (its row has the check and is highlighted first), `onSelect(value)` (closes), `open?`/`onOpenChange?`, `searchable?` (true), `searchPlaceholder?` ("Search..."), `searchAccessibilityLabel?`, `searchTestID?`, `emptyText?` ("No options match your search."; `""` shows none; testID `emptyTestID?` = `combobox-empty-text`), `footer?` (under a 1 pt `border` line: the new-workspace project picker's), `placement?`/`align?` (bottom, start), `offset?` (4), `minWidth?` (`desktopMinWidth`), `maxWidth?` (the host filter's 400 or its pill's), `width?`, `optionTestID?(value)` (an option's own `testID` first), `animation?` (`"none"`), `testID?`. **With neither `trigger` nor `anchor` it is a dialog** (an AdaptiveModalSheet): `title?` ("Select"), `dialogWidth?` (the host chooser's 640; default 520), the search in the dialog's header (`SearchInput variant="sheet"`, focused, Escape closes), rows 8 in with 4 above and 32 below; `testID` names the dialog. Look: `LIST_POPUP_CLASS`; search row `surface1`, padding 12 sides, 16 pt muted glyph, `base` input 12 above and below, 1 pt `border` below, focused on open; rows min 36, 12 × 8, `surface1` hovered or highlighted. Keys: Up / Down move the highlight (wrapping; Page Up / Down by a page) and scroll it into view, the pointer moves the same one (a hovered row and the keyboard row are never both lit), Return chooses it (passes through while no row shows), Escape closes. The popover and anchored popup are NSH's `Command` over the app's ranking (only the rows in view are made; the longest row is drawn unseen at no height so the popup sizes to it, and the chosen row is highlighted a tick after opening); its search field has no test id, so tests find it by its label (`searchTestID` names the dialog's and the compact sheet's, which keep their own rows and keys). `highlightFirst={false}` applies to the dialog rows only. There is no `keepOpenOnSelect` or `onQueryChange`. |
| `anchorRoom`, `roomAboveAnchor`, `AnchorRoom` | the room a list above an anchor may take (the composer's completions): `const room = anchorRoom(active)` in the list's component (inside the anchor's `KeyboardTranslateView` if it has one), `<room.Probe />` inside the anchor (a positioned view: it fills it, unseen, no touches), `room.maxHeight()` (null until measured) = `roomAboveAnchor`: the anchor's top measured at rest (NSH's `measure()` leaves transforms out) less the keyboard's lift of it (`keyboardAnchor().reservedLift`, held at both ends while the keyboard moves: `reserveKeyboardLayoutShift`), the top safe inset and 12 pt either side (`OFFSET_FROM_ANCHOR`). Measured while `active`, again as the anchor resizes, as the window resizes, as the keyboard starts moving and once it stops. The list stays a child of the anchor (`bottom-full mb-3`), so it follows the anchor's live size and translate by layout rather than through a portal |
| `AnchoredPopup`, `PopoverAnchor`, `roomOnSide`, `staticAnchorRect`, `AnchorRect`, `PopupPlacement` | what `Popover` / `ComboboxPopover` draw with `anchor`: an `Overlay` against a view ref, a `Point` or a `Bounds` in the root view, in the caller's `PopupAnimation` (default `"menu"`: opacity and scale 0.97 in over 150 ms, gone at once); `roomOnSide(anchor, placement, offset, margin, window, insets)` is the room `flip={false}` caps it to |
| `rankComboboxOptions`, `nextComboboxIndex`, `initialComboboxIndex`, `ComboboxMatchable` | the picker's logic alone: the ranking (`@hoorse/protocol/search/text-match`: label and value, then description and `searchText` a tier lower), the wrapping arrow walk, the first highlight (the chosen row unless searching) |
| `SelectTrigger`, `DropdownTrigger`, `ListRow` | the triggers and the list row alone |
| `Menu` | `trigger`, children = items, `sheetTitle?` (menu-surface.tsx: its sheet's title in a compact window (below 600 pt), scrolling with the items under the pinned grabber, `MenuSheetHeader`, test id `<testID>-title`; `ContextMenu` takes it too), `placement?` (bottom), `align?` (start), `offset?` (4), `minWidth?` (180), `width?` (fixed, border included), `maxWidth?` (border included: Open in editor's 176; labels past it end in "…" on one line, leading and trailing slots stay whole), `maxHeight?` (for `scrollable` menus with a `maxHeight`: History's folder filter 360, the MCP menu; the items scroll inside, the keys bring the one they reach into view; without it the popup is never taller than the room either), `open?`/`onOpenChange?`, `closeOnPressOutside?` (default true: false lets a secondary click outside open the menu it asks for), `contentTestID?` (on the popup's content around the items: the `<testID>-content` surface; the keys still move through the items). Opens with the 150 ms fade and scale, goes at once (`"menu"`) |
| `MenuItem` | `label`, `description?`, `icon?`, `leading?`, `trailing?`, `shortcut?: string[]`, `selected?` (trailing check), `checkColumn?` (leading check column, radio role), `role?`, `destructive?`, `disabled?`, `pending?` (spinner), `keepOpen?`, `onSelect` |
| `MenuSeparator`, `MenuLabel`, `Submenu` | `Submenu { label, icon?, value? (muted, before the chevron), indicator? (accent dot), disabled?, testID?, children }` |
| `MenuSheetHeader` | `title`, `testID?`: a menu sheet's title row (padding 12, 4 above, 12 below) |
| `ContextMenu` | `items` (the menu's items), children = the area (right click / Control-click / Shift+F10), `width?` (fixed, border included: the file explorer's 240), `closeOnPressOutside?` (default true: false lets a right click on another menu's area open that menu in one click), `onOpenChange?`, `contentTestID?` |
| `Popover`, `HoverCard` | `trigger`, children, Popover `compactMode?: "popover"\|"sheet"` (menu-overlay.tsx; `"sheet"`: in the compact layout the trigger opens a content-sized bottom sheet, menu-surface.tsx `MenuSheetSurface`) and `sheetTitle?` (`<testID>-title`), `placement?`, `align?`, `offset?`, `class?`; Popover `anchor?` (see **Anchoring** below; `trigger` optional with `anchor`); Popover `closeOnEscape?` (default true) and `onCancel?` (Escape or a press outside was tried, closed or not: the agent pickers that keep their own keys). HoverCard closes after 100 ms and fades in and out over 80 ms, `ease` (hover-card.tsx `FADE_MS`); a card closed with Escape stays closed under the resting pointer until it leaves and comes back (`nsh/base`'s own hover handling, tested in the gallery); the other two hover rules (open only on a pointer move, no second card while one fades) are left to `nsh/base` and not tested. HoverCard `disabled?` stays closed and closes while true (the turn stats' card while its press popover is open: `disabled={open()}`), `open?` / `onOpenChange?(open)` control it; a card with none of the three keeps `nsh/base`'s own state |
| `RadioGroup`, `RadioOption`, `RadioIndicator`, `RADIO_OPTION_CLASS` | `RadioGroup` (every `nsh/base` RadioGroup prop: `axis?`, `accessibilityLabel?`, `class`; lays nothing out): one Tab stop entering at the checked option; the arrow keys move the focus to the next / previous option, wrapping, skipping disabled ones, and check it (a roving `tabIndex`). `RadioOption` (every `nsh/base` Radio prop: `checked`, `disabled?`, `accessibilityLabel?`, `ref` for `focus()`) adds `class?`, `onSelect?()`. `RADIO_OPTION_CLASS` is the question row (px 9 inside its 1 pt ring, py 8, radius 12, 46 pt touch-sized, `surface2` hovered, 0.9 pressed; chosen, a radio's `checked:` or a checkbox Pressable's `selected:`, an accent 8 % fill in a 35 % accent ring). `RadioIndicator { checked, kind?: "radio"\|"checkbox" }`: 20 pt, a 1.6 pt ring of the text colour at 30 % (the mockup's `.opt .rd`); checked a 6 pt `accent` ring (one view) or a filled box with a 12 pt check |
| `Dialog` | `open`, `onClose`, `title`, `subtitle?`, `actions?`, `actionsYieldToTitle?` (the actions give way before the title does: usage-modal.tsx's host filter beside "Usage"), `footer?`, `footerAlign?: between\|end\|stack` (`stack`: a column stretched across, 12 apart: form-sheet.tsx), `maxWidth?` (520), `height?` (`desktopHeight`, at most 85 %), `scroll?` (true; `false`: the children lay out in a shrinking column and scroll themselves), `dismissible?` (true; `false`: Escape, the backdrop and a swipe leave it open, since `nsh/base` closes a dialog the user dismissed whatever `open` says), `flush?`, `testID?` (close button: `<testID>-close`), `onDismiss?` (it has gone: once per closing, whoever closed it; navigate or open the next sheet here. NSH reports an app's close after the 200 ms fade, a user's close (Escape, backdrop) at once; headless runs never report an app's close, so it then comes 250 ms after `open` went false). `search?` (the header's search row under the title, inside the bordered header: adaptive-modal-sheet.tsx `header.search`; pass `<SearchInput variant="sheet" onEscape={close} … />`, since a focused input takes Escape before the dialog). `subtitle`, `actions`, `footer` and `search` are built once per opening, inside the shown dialog |
| `FormDialog`, `FormDialogSubmit`, `FormDialogCancel` | **a form in a dialog: the shared footer**. Every `Dialog` prop but `footer` / `footerAlign`, plus `submit: { label, pendingLabel?, onPress, disabled?, variant?: default\|destructive, leftIcon?, testID?, accessibilityLabel? }`, `cancel?: { label? ("Cancel"), onPress? (`onClose`), testID?, accessibilityLabel? } \| false`, `pending?`, `error?`, `errorTestID?`. Footer: the last attempt's failure (`sm`, `destructive`, role alert), then Cancel (secondary) and the submit action sharing the width, 12 apart. While `pending` both actions are off, the submit shows `pendingLabel` (else a spinner), and nothing closes it (Escape, backdrop, Close, Cancel). For the rename, remove-host, MCP server, project, agent, direct-host and backup-address forms |
| `RenameDialog` | `open`, `title`, `initialValue` (read as it opens), `placeholder?`, `submitLabel?` ("Rename"), `onClose`, `onSubmit(value)` (a rejection's message shows above the actions, "Unable to save" without one), `testID?` (`-input`, `-submit`, `-cancel`, `-error`): one focused field with its text selected; Rename only for a changed, valid name ("Name is required"), Return submits, "Saving..." while it saves. A content-sized sheet in the compact layout. The sidebar's and hosts' renames |
| `PanelDialog`, `PanelDialogPanel` | **the top-anchored picker panel** over `nsh/base`'s Dialog (`animation="fade"`: NSH's 200 ms ease-out fade in and out). `PanelDialog { open, accessibilityLabel, onClose (a backdrop press; Escape is the content's), onDismiss?, testID? (the popup), backdropTestID?, placement? ("top": 48 pt below the top, centered, 50 % black; "center": 24 pt of room all around, 55 % black), width? (640 top, 520 center, at most 92 % of the window on top), height? (the command center's 560), children }`: the popup is a transparent layout shell (max height 80 % / 85 % of the window less 48 pt), the backdrop is the dialog's own (`backdropClass`, the pointing hand through `pressCursor`). `PanelDialogPanel { testID?, accessibilityLabel?, children }` fills the popup: `surface0`, 1 pt `border`, radius 8, shadow lg (Android elevation), clipped. Key the panel per request inside the layer when each request starts over |
| `HostFilter`, `HostDot`, `HostStatusDotSlot`, `ALL_HOSTS`, `hostFilterLabel`, `orderHostsLocalFirst`, `hostStatusDotColor`, `hostStatusLabel`, `HostFilterHost`, `HostDotHost` | `HostFilter { hosts, label(host) (pass `hostLabel`), selectedHost (an id or `ALL_HOSTS`), onSelectHost(id), includeAllHost? (true), compact?, triggerTestID?, testID? (rows `<testID>-item-<id>`), hostOptionTestID?(id), retryOnOpen? }`: the `surface1` pill (1 px `border`, radius 6, padding 6×12, gap 6, `surface2` hovered, `surface3` pressed; a 14 pt muted `server` glyph for All hosts, else the host's dot; `base` medium label (`getHostPickerLabel`: All hosts / the name / "Host"); 14 pt muted chevron; named "Filter: <label>"; `compact` bounds the label to 48 pt and lets it shrink) opening the non-searchable host popover (`ComboboxPopover searchable={false}`, below, start-aligned, at least the pill's width, at most 400): "All hosts" with the 14 pt `server` glyph unless `includeAllHost` is false, then each host, the local one first (`isLocal?()`), with its dot; the chosen row checked and highlighted first; Up / Down / Return / Escape. `retryOnOpen` retries offline and failed hosts on opening (`link.retry?()`). Hosts are any `{ id, link: { status(), retry?() }, isLocal?() }`: `HostStore` is one. `HostDot { host }` / `HostStatusDotSlot { status }`: the 8 pt dot (online `status-success`, error `status-danger`, else `foreground-muted`, named Online / Connecting / …) centred in a 14 pt slot; Connecting is a neutral ring instead, a 1.5 pt `foreground-muted` border and no fill (host-status-dot.tsx `dotConnecting`; `hostStatusDotRing(status)`); testID `host-status-dot-<status>` |
| `confirmDialog(input)` | `await confirmDialog({ title, message?, confirmLabel?, cancelLabel?, destructive? })` → `boolean`. The platform's own alert (`AlertDialog.show`: NSAlert, UIAlertController, a Material dialog): `true` for the confirm button, `false` for Cancel, Escape, back or a press outside. Nothing to mount. `destructive` gives the confirm button the system's destructive role. A test answers it with `app.onDialog` (`testing/alerts.ts`), as the alert has no testIDs |
| `toast`, `ToastHost` | `toast.show(message, { variant?: default\|info\|success\|warning\|error, icon?, durationMs? (2200; null stays) })`, `toast.copied(label?)`, `toast.error(message)` (3200 ms), `toast.dismiss()`; each returns a dismiss function. **Mount `<ToastHost topOffset={…} bottomOffset={…} />` once** over the content (absolute): at the top, 8 pt below `topOffset`, or with `bottomOffset`, at the bottom, 8 pt above it (the compact layout's placement) |
| `Tabs` | `tabs: TabItem[]` (`{ id, label, icon?, leading?, unread?, status?, closable?, tooltip?, menu?, testID? }`, rows kept by `id`; `status`: the glyph's `StatusIcon` mark, knocked out of `surface2` on the active tab and `surface-sidebar` on the others (workspace-tab-presentation.tsx `statusBucket`), `<testID>-icon` / `<testID>-icon-mark`; the unread dot is `<testID>-unread`; the unsaved dot went with file editing), `selected`, `onSelect(id)`, `onClose?(id)` (a `closable` tab's cross shows on hover, and always on iOS, Android and below 600 pt: `showClose`), `actions?`; `tabMenu?(tab)` → a tab's context menu items (right click / Control-click / Shift+F10 on the tab, a long press on a touch screen; `menu: false` on a tab: none), `tabMenuWidth?`; menu testID `<tab testID>-menu` |
| `SettingsSection`, `SectionHeader`, `SettingsCard`, `SettingsRow`, `SettingsSwitch`, `SettingsSelect` | `SectionHeader` is the Ink section label (`textRole("section")` at `sm`: semibold wide uppercase, `foreground-muted`, `mb-2 ml-1.5`); `SettingsCard` is the Ink group box (`surface1`, 16 pt radius, 1 px ring; `class`, `role` and `accessibilityLabel` pass through; the composer's sheet uses both). `SettingsRow { label, hint?, error?, class? }`: each row draws a top border, and the first native child of its card draws none (`first:border-t-0`: an `If` or `Each` adds no view, so a row after one that renders nothing is the first). A row after another element of its container (a sibling `If`'s content, a section's header) passes `class="border-t-0"`; `SettingsSwitch` takes `class` too |
| `ProjectIcon`, `deriveIdentityColorName`, `projectIconRadius`, `projectIconTextSize` | `ProjectIcon { initial, identityKey, size, color?, iconDataUri? }`: a picked or detected image filling the same rounded square (centre-cropped, no initial), or a solid square in the identity colour's light tone (`identity-fg-*`) with a semibold `surface-sidebar` initial at `projectIconTextSize(size)` (`size × 0.5 + 2.5` pt, never under 12: 13.5 on the 22 pt sidebar badge, 15.5 on the 26 pt phone one, 12 on 16 pt tiles, 22.5 on the 40 pt edit preview); `identityKey` comes from core's `projectIdentityKey(projectName)` (the name alone picks the Default colour) and `color` from `projectColorName(project.icon.color)` (core's host-palette name, mapped from OpenCode's avatar keys). An SVG `iconDataUri` (a favicon) draws as a browser in the app's appearance shows it: its `@media (prefers-color-scheme: …)` rules are applied first (`svgDataUriForScheme`), since NSH's SVG renderer skips `@media` ("The @media rule is not supported. Skipped.") and would draw the light look |
| `svgDataUriForScheme`, `applySvgColorScheme`, `applyCssColorScheme`, `SvgColorScheme` | `svgDataUriForScheme(uri, scheme)`: an SVG data URI (base64 or URL-encoded) with color-scheme rules comes back URL-encoded with them applied, anything else as it is (last 64 kept). `applySvgColorScheme(svg, scheme)` on each `<style>`; `applyCssColorScheme(css, scheme)`: a matching `@media` block's rules stay in place (after the base rules they override), a non-matching one goes; `screen and`, `only`, `not` and query lists count; other `@media` blocks are kept |
| `ZoomableImage` | `ZoomableImage { uri? (string or asset) \| children? (shown at `contentSize`, no zoom), contentSize?, fit?: { padding?, maxWidth?, maxHeight? }, maxScale? (8; 1 for none, and no zoom buttons), actions?: { icon, label, onPress, testID? }[], accessibilityLabel?, onPressOutside?, resetKey? (a change starts again from the fit while the view stays mounted), onSwipe?(direction: -1 | 1), canSwipe?(direction) (a horizontal swipe at the fit pages a gallery: onSwipe moves, canSwipe says whether that direction has a page; zoomed drags pan and never swipe), safeAreaToolbar? (the full-screen lightbox keeps the toolbar clear of the status bar, cutout and side insets), onError?(message), class?, testID? }`: NSH's `Scroll` zoom (`maximumZoomScale`, `centerContent`): the image fitted in its viewport, zoomed by a trackpad pinch or Control + wheel on the desktops (the mouse wheel scrolls), by pinches on iOS and Android (where NSH's scroll view zooms around the top left corner). The toolbar (zoom in ×1.25, zoom out ×0.8, reset: testIDs `<testID>-zoom-in` / `-zoom-out` / `-reset`, then `actions`; `overlay` icon buttons on `surface2`, 40 pt with 22 pt glyphs on pointer layouts and 44 pt touch targets, top right inset by `OVERLAY_TOOLBAR_INSET` and gapped by `OVERLAY_TOOLBAR_GAPS`) shows while hovered or focused, and always on iOS and Android; `onScroll`'s `zoomScale` drives the disabled states. A press beside the content reports `onPressOutside`; a double press (`PressEvent.clickCount`) goes back to the fit. Hidden until loaded (testID default `zoomable-image`; image `<testID>-image`, scroll view `<testID>-canvas`) |
| `Lightbox`, `LightboxSource`, `LightboxGallery`, `lightboxActions`, `LIGHTBOX_FIT`, `LIGHTBOX_NOTICE_SIZE` | **the image lightbox**. `Lightbox { source: { type: "uri", uri, contentSize? } \| { type: "pending" \| "failed" \| "too-large" } \| null (open while set), onClose, gallery?: { index, count, onNavigate(-1 \| 1) (at the ends too: clamp), onSave? }, testID? ("attachment-lightbox") }`: an `Overlay` over the window, `palette-black` 90 % backdrop ("Dismiss image", closes), the image in a `ZoomableImage` (fitted in 16 pt of room at most 960 × 640, zoomable 1×–8× on NSH's Scroll zoom: a trackpad pinch or Control + wheel, the mouse wheel scrolls; hidden until loaded); the toolbar's Previous / Next image (chevrons, only where there is one), Save image ("Share image" on iOS and Android; download, with `onSave`, image pages only) and Close image; its toolbar, "i / n" `base` white page marker and the fitted image sit inside the safe area (below the status bar and cutout, and above the gesture bar; the image is fitted within the insets and its 16 pt padding and stays so when zoomed); Escape closes, ← / → page on the desktop, and a horizontal swipe at the fit pages a touch gallery: the frame follows the finger and the next image slides in; zoomed drags pan and never page, pinch still zooms, first/last pages do not wrap and vertical drags do not page. Notices: "Image is too large to open", "Couldn't load image" (also when the image fails to load; the failure belongs to that image, so the next one starts without it from its first frame), a spinner while `pending`; a single image's show bare, a gallery's inside the `ZoomableImage` (`LIGHTBOX_NOTICE_SIZE` 320 × 96, no zoom) so its toolbar keeps paging. A gallery keeps one `ZoomableImage` across pages (`resetKey`), so the toolbar under a resting pointer stays shown. Test ids `<testID>` (the zoomable image), `-canvas` (the scroll view), `-backdrop`, `-close`, `-page`, `-notice`, `-image`, `-overlay`, `-previous`, `-next`, `-save` |
| `revealTextRange`, `textRangeLineBounds`, `TextRangeLine` | **scrolling a `List` to a text range inside a row**. `textRangeLineBounds(lines, start, end?, content?)`: the box of the lines (`onTextLayout`'s) a UTF-16 range covers, in the text's content box, or null; pass the text's `content` to place lines whose texts leave out a break or a wrap's spaces. `await revealTextRange({ list, text (the Text's ref), lines, start, end?, content?, position? (0.5: the viewport's middle), animated? (false) })`: measures the text and the list and scrolls the list (`measureScrollPosition` + `scrollToIndex` `viewOffset`) so the range's lines sit at `position`; false when the range or a view is missing. Rows out of view aren't laid out: `scrollToIndex` the row first, call it from the text's `onTextLayout` (find's mark changes the text, so a new layout follows) |
| `ScrollArea`, `SCROLLBAR_THEME` | `ScrollArea { horizontal?, scrollbar? (false hides the bar: the sidebar list's `showsVerticalScrollIndicator={false}`), class?, contentClass?, testID?, ref?, onScrollDragStart? (the reader starts dragging: `onScrollBeginDrag`) }` (the 8 pt overlay bar, shown while the content overflows: thumb at 0.4, full on hover or drag) |
| `FOCUS_RING`, `cx`, `CONTROL_HEIGHTS`, `DENSITY` | shared class strings and geometry for custom controls |

Class constants for custom popups: `MENU_POPUP_CLASS`, `MENU_ITEM_CLASS`, `MENU_STARTING_CLASS`, `LIST_POPUP_CLASS`,
`LIST_ITEM_CLASS` (a column: `nsh/base` wraps what `renderItem` draws in a view of its own, which the column stretches across the row, so a `ListRow`'s check reaches the row's end), `POPOVER_CLASS`, `DIALOG_MAX_WIDTH`.

## Mobile: `mobile/`

The phone and tablet side of the controls (packages/app/docs/mobile.md), exported from `src/ui` (`mobile/index.ts`). The
platform facts come from `src/app/platform/form-factor.ts` (`isCompact()`, `isNative`), a
leaf module, so importing it makes no cycle. The Mac never changes: its window is at least 600 pt wide, so it is
never compact, and touch is not its primary input. Every branch below is pointer-sized and desktop-shaped there.

| Export | What it is |
| --- | --- |
| `controlSizing()`, `resolveControlSizing`, `controlSizingForLayout`, `bySizing`, `TOUCH_TARGET` (44) | The one gate: `"touch"` in the compact layout (below `md`, 600 pt) or on iOS and Android, `"pointer"` otherwise. `bySizing({ touch, pointer })` is a breakpoint value `{ xs, md }` |
| `layoutClass(utility, { xs, md })`, `sizingClass(utility, sizes)`, `layoutValue`, `sizedValue` | A breakpoint value as classes: `layoutClass("h", { xs: 44, md: 26 })` is `"h-[44px] md:h-[26px]"` (`nsh.json` `tailwind.breakpoints`: sm 576, md 600, lg 992, xl 1200), or as a reactive number |
| `ICON_BUTTON_SIZING`, `OVERLAY_TOOLBAR_GAPS`, `OVERLAY_TOOLBAR_INSET`, `TOOLBAR_*`, `TOUCH_ICON_SIZE`, `iconSizeFor`, `toolbarGlyphsFor`, `density`, `densityIconBox`, `densityIconSize`, `MENU_ITEM_HEIGHT` | The sizes in both sizings (`OVERLAY_TOOLBAR_GAPS` / `OVERLAY_TOOLBAR_INSET`: the image viewer toolbar's gap and edge inset, 12 / 16 pointer and 4 / 8 touch; `TOUCH_TARGET` the 44 pt chrome bars: the sidebar's top row, the side panel's tab rail, the Files toolbars) |
| `BottomSheet`, `BottomSheetScroll`, `useSheetHiddenBottom`, `snapPointHeight`, `DEFAULT_SHEET_SNAP_POINTS` (65 %, 90 %), `SHEET_BACKDROP_OPACITY` (0.52: every scrim but the lightbox's), `SHEET_GRABBER_CLASS` (40 × 5 pt bar, 10 pt margins), `SHEET_SURFACE_CLASS` (28 pt top corners), `FIT_CONTENT_MAX_HEIGHT` (0.8) | `BottomSheet { open, onClose, onOpen?, onDismiss?, snapPoints? ("65%" or points; none: fits its content up to `maxHeight`, default 80 % of the window), index?, maxHeight?, backdropOpacity? (none: clear, and a press on it doesn't close), closeOnSwipe?, dismissible?, handle?, surface?, backEnabled?/onBack?, keepsKeyboard?, footer?, padBottom?, accessibilityLabel?, testID?, children }` over `nsh/base`'s Sheet: detents from the snap points, gorhom's handle (the 40 × 5 pt `SHEET_HANDLE_BAR_CLASS` bar, 10 pt of padding), `SHEET_SURFACE_CLASS` (`surface0`, 28 pt top corners), the keyboard dismissed as it opens on iOS and Android unless `keepsKeyboard`. With snap points the content frame fills NSH's panel (as tall as the largest snap point), so it moves with the panel's native drag at every drag frame while the part below a smaller detent's visible bottom stays hidden; `footer` sits in NSH's footer slot at the bottom of what shows over the safe area, and a scroller inside it pads its content's end by the hidden part (`useSheetHiddenBottom`), so the last content still reaches the visible bottom at a smaller detent. `backEnabled`: Escape and Android Back call `onBack` and the sheet stays. `BottomSheetScroll { fill?, extraBottom?, padBottom?, … }` is `BottomSheetScrollView`: no indicator, `keyboardShouldPersistTaps="handled"`, the safe area under the content |
| `menuPresentsAsPopup(compactMode)`, `selectPresentsAsPopup()`, `SHEET_BACKDROP_CLASS`, `pickerSheetMaxHeight()`, `SheetHandleBar` | Which presentation `nsh/base`'s pickers take (a Menu is a popup on desktops and in any regular-width window, at least 600 pt, on iPad, Android or web alike, an anchored popover by default and a sheet below 600 pt when `compactMode` is `"sheet"`, the `isCompact && compactMode === "sheet"` rule in menu-context.ts; a Select only on desktops), and the sheet look they share |
| `dismissKeyboardOnOpen(open, enabled?)` | `Keyboard.dismiss()` as a surface opens: at once, on the next frame and 150 ms later. `Menu` calls it on iOS and Android (menu-context.ts), `ComboboxPopover` in the compact layout (combobox.tsx) |

What the controls do with it:

- `Dialog`'s header title shows up to two lines before it truncates. `Dialog` is the card in a wide window and a `BottomSheet` in the compact layout (adaptive-modal-sheet.tsx): snap
  points 65 % and 90 % (`snapPoints`), the 0.52 backdrop, the same header, the content scrolling in what shows
  (padding 24, gap 16) and the footer at its bottom. `fitContent`: as tall as its content up to 80 %, header and
  content in one scroller and the footer under it, so a one-field form stands on the keyboard with nothing empty
  above its actions. `RenameDialog` uses it: a FormSheet resting at 65 % / 90 % left a tall gap under
  the field on an Android phone. `keepsKeyboard` leaves a raised keyboard up. `FormDialog` follows. On an iPad the card is at most 85 % of the window less 48 (`nativeDialogCard`).
- `ComboboxPopover` opens the anchorless picker's sheet in the compact layout (`usesSheet = isCompact || !anchorRef`):
  `COMBOBOX_SHEET_SNAP_POINTS` (60 %, 90 %), the search row unfocused, the keyboard dismissed. The trigger keeps its
  popover's press, keys and accessibility state.
- `Menu` defaults to an anchored popover. `ContextMenu` is a sheet in a compact window.
  On non-desktop platforms below 600 pt (a phone or a tablet at a compact or split width), sheet mode uses `SHEET_SURFACE_CLASS`
  (`surface0`, 28 pt top corners), the 0.52 backdrop (`MENU_BACKDROP_CLASS`), gorhom's pinned
  handle and `sheetTitle` above the items (the title scrolls with them, the grabber does not), at most
  80 % of the window, and the safe area's bottom inset plus 4 under them (`menuPopupClass(compactMode)`,
  `menuPopupStyle(popupStyle, compactMode)`). Popovers anchor at the trigger, with neither handle nor title. Rows
  are `MENU_ITEM_HEIGHT` tall: 28 on the Mac, 44 touch-sized. A ContextMenu opens on a long press on touch screens.
- `Popover compactMode="sheet"`: in the compact layout its trigger opens a `BottomSheet` as tall as the content (up
  to 80 %), `sheetTitle` above it, the safe area's inset plus 4 below (usage's Settings).
- `Select`, `SelectField`'s Combobox: the picker sheet look and the backdrop on phones and tablets. A `Select` with
  `title` is `ComboboxPopover` there instead: the sheet titled `title` on a phone (select-field.tsx).
- A field in a `BottomSheet` works like a `BottomSheetTextInput` with no wrapper: while the keyboard is up
  NSH's sheet rests at its largest snap point standing on the keyboard (gorhom's `keyboardBehavior="extend"`), a
  content-sized one lifts whole (`"interactive"`), and each goes back when it hides (`keyboardBlurBehavior="restore"`).
  The safe area's bottom padding drops while the keyboard covers it.
- `IconButton`: `large` frames follow the breakpoint (44 compact or on touch devices, 28 on the Mac), `small` ones
  the device and the caller's `compact` (44 / 20), `overlay` ones 40 on a pointer and 44 touch-sized with a 22 pt
  pointer glyph (the lightbox and Files image preview toolbar), and glyphs `TOUCH_ICON_SIZE.md` touch-sized
  (`iconButtonFrameSize`, `iconButtonGlyphSize`, icon-button-chrome.ts). `<IconButtonChromeProvider value="header-island">`
  makes the icon buttons inside it `large` and round, `foreground-secondary` at rest (the compact header's islands and the
  drawer's close: the mockup's phone `.tbtn`).
- `HoverCard` draws only its trigger on iOS and Android (the card is web-only).
- `TooltipContent`: phones and tablets show a tooltip only when the caller opens it (`open` / `onOpenChange`). There is no `enabledOnMobile` prop that opens it on a press of the trigger.
- `ScrollArea` shows the system's indicator on iOS and Android.
- The panel dialog takes Android's material elevation (`SHADOW_ELEVATION.lg`) in place of its box shadow.
- Button, SegmentedControl, Switch, SearchInput and the fields keep one size on every device (only `hitSlop` 8 on the switch and the search field's clear button).

Tests: `src/ui/gallery/Gallery.mobile.test.tsx` on the mobile gallery (`gallery/pages-mobile.tsx`; the whole screen in
`gallery/mobile-entry.tsx`, the Mobile section of the desktop gallery): an Android phone (412×915), an iPad (834×1194)
and the Mac's section. `scripts/device-test.sh android|ios src/ui/gallery/Gallery.mobile.test.tsx` runs it on the
devices and saves `artifacts/mobile/<os>/gallery-*.png`. The touch `DiscButton` case (36 pt; a held contact through
`disabled`; no press after a long press) holds a finger with `dragAndHold`, so it runs headless only.

## Read-only code view: `code-view.tsx`

`ReadOnlyCodeView { code, language?, lineNumbers?, softWrap?, minRows?, maxRows?, fontSize, lineHeight, testID?, accessibilityLabel?, class? }`
wraps nsh/base's read-only `Editor` for code that is only displayed: the file Source view (features/files,
soft-wrapped) and a Read or Write tool detail's code (features/timeline, long lines scrolling sideways).
On iOS/Android the view reports that sideways scroll to the drawer's open swipe
(`registerHorizontalScrollOffset` under its own id, flipping only when scrolled past 1 pt and
unregistered as it leaves); the Mac has no drawer swipe.
The Editor resolves the language from the name, extension or path and colours it with the theme's syntax
group (nsh #6065, shared with TextView's code blocks and DiffView), so these surfaces do not use a highlighter of this layer's own. Folding markers, indent guides and the active-line band stay off; line numbers run
from 1 within the text shown (the Editor has no first-line offset). `minRows` grows the view with
its text to at least that many rows (a file page); `maxRows` grows it to at most that many rows, then its
text scrolls inside the view (a tool detail). The code face is `codeFontStyle()` read in the JSX (tracked,
so a Settings change after mount reaches the Editor): `fontFamily` from it, and the face's weight (none by default: the
regular 400) as a class on the Editor's `line` rows, since the Editor measures its font by family, size and
line only. `fileCodeViewMetrics()` is the file Source view's code size and line (the chat code
block's). Tests: `src/ui/appearance/dev/font-weight.test.tsx`; the surfaces are pinned by `features/files/dev/file-views.editor.test.tsx` and measured by
`file-views.perf.test.tsx`.

## Code colors

Code colors are NSH's built-in highlighting (TextView code blocks, `ReadOnlyCodeView`, `DiffView`); the app keeps no highlighter of its own. The editable code editor (`CodeEditor`, `editorTheme`, `EDITOR_*`, `editorSyntaxDecorations`, `SyntaxToken`) and the terminal surface
(`TerminalSurface`, `terminalFont`, the ANSI palette) are gone: nothing edits files or runs a terminal in the
source any more. Display-only code goes through `ReadOnlyCodeView` (above), nsh's read-only Editor.

**Markdown** already exists in `src/features/timeline/markdown/` (`Markdown`, `BlockCopyButton`) and is not duplicated in `src/ui`; promote that folder here when other
features need it (files' Markdown preview asks for it).

### Anchoring a popup to something other than its trigger

`Popover` and `ComboboxPopover` take `anchor` (read when they are made): an existing view's ref, a `Point` or a
`Bounds` in the root view (NSH's `Overlay` anchor; an `ActionAnchor` is one). They are then opened by `open` and
closed through `onOpenChange(false)` on a press outside or Escape; a `trigger`, if passed, is drawn in place and
opens nothing. A press on the anchor view is not a press outside (NSH), so a button that opens it should toggle it
itself. The floating rules (combobox.tsx `buildFloatingMiddleware`, desktop):

| Source | Here |
|---|---|
| `desktopPlacement="bottom-start"`: `flip` above / below, `shift`, `size` | `placement="bottom" align="start"` (`flip` default true): the other side when only that one has room, the side with more room when neither has; capped to the room on the side it took (`onPosition`'s `available`), so it never slides over its anchor |
| `desktopPlacement="top-start"` (the sidebar's hosts picker): no flip, `shift`, `size` | `placement="top" align="start" flip={false}`: always above, its height capped to the room there (`roomOnSide`, with `maxHeight`, 400) |
| `floatingOffset(5)`, `collisionPadding` 16 | `offset={5} margin={16}` (the defaults stay 4 and 8 for the existing callers) |
| `desktopMinWidth` | `minWidth` |

It slides along its side to stay `margin` inside the safe area either way, follows the anchor as it moves, and stays
unseen until placed. The sidebar's Hosts picker uses `anchor` from its registered overlay.
`src/ui/controls/dev/anchored-popup.test.tsx` checks placement, dismissal, and mounting an already-open picker in
a keyed branch (headless and `--target web`: `artifacts/ui/anchored-*-web.png`).

## Testing controls (`nsh/test`)

**Forward a `ref` prop through a function** (`ref={(node) => props.ref?.(node)}`), never `ref={props.ref}` on an
element: NSH compiles a member-expression ref to assign the node back to it when it is not a function
(`props.ref = node`), and on the web a component's props are a proxy when its caller spreads and adds props
(`<TextField {...props} multiline />`), where that assignment throws "Cannot redefine property: ref" and the tree
never mounts. Headless QuickJS lets the write through, so only `--target web` shows it.

Open apps as a desktop (`open(entry, { platform: "macos" })`): headless defaults to a phone, where menus show
submenus in place and right clicks don't exist. Overlays play exit transitions: wait for them to go
(`app.waitUntil(() => !app.shows("role:menu"))`) instead of asserting right after a choice. Selectors that work:
`role:option[Label]` (Select/Combobox rows), `role:menuitem[Label]` / `role:menuitemradio[…]` /
`role:menuitemcheckbox[…]`, `role:listbox`, `role:menu`; `accessibility(sel)?.checked` is a string
(`"true"`/`"false"`/`"mixed"`). Toasts: `open(…, { clock: {} })` and `app.clock.runFor(ms)`.

## Gallery and checks

- `src/ui/gallery/Gallery.tsx` (`GALLERY_SECTIONS`; nav `nav-<id>`, pages `page-<id>`), entry `entry.tsx`.
- `nsh test src/ui/gallery/Gallery.test.tsx`: headless interactions (every page, select/combobox options, menus,
  submenus, context menus and their width, popover, hover card, dialog, confirm, sheet, toasts, tabs and a tab's
  menu, settings rows, toggles, fields, pressables, button variants, `expanded`, the 300 ms tooltip delay, the
  zoomable image, the inline rename field, the bare input, paged menus in both presentations,
  ProjectIcon point sizes, radio arrow keys, the hover card kept closed by its popover, diff fills, the code
  face's weight, the list check at the row's end, the growing bare editor, Send / Stop discs, the search row,
  Select placement / popup width / custom trigger, the settings TextField boxes and input
  props, code text at the face's weight, the combobox popover's keys, ranking, empty line and footer, the host filter,
  a dialog's element props built once and its `onDismiss`, a popover in a dialog taking Escape alone, the panel
  dialog's place and closing, `Kbd` colors, `UiText role`, per-option select test ids, a menu's max height and
  scrolling, a popover Escape doesn't close, a find field keeping its focus on return, a dialog's search row, the
  lightbox's paging, toolbar under a resting pointer, keys, Save image and notices, `revealTextRange` in a List, a
  question card's focus moves: Next focuses the next question's first stop, checkboxes take Tab / Space / Return;
  a menu's `contentTestID` with the keys going through it and no exit, the Connecting ring, `FormDialog`'s footer,
  failure and pending hold, the anchorless `ComboboxPopover` dialog, and a hover card kept closed after Escape).
- `nsh test --target macos src/ui/gallery/Gallery.macos.test.tsx` (also headless): one Escape closes a menu,
  popover, select or combobox popover while the pointer rests on its trigger (whose tooltip stays hidden until it
  closes); a popover inside a dialog takes Escape alone after a press inside it.
- `nsh test src/ui/controls/combobox-logic.test.ts`, `nsh test src/ui/svg-color-scheme.test.ts` (dark-scheme
  favicons), `nsh test src/ui/icons/file-icon.test.ts` (runtime names).
- `nsh test src/ui/controls/dev/lightbox.touch.test.tsx` (headless `app.touch` on iPad and Android: a swipe left/right at the fit pages the gallery, the edges do not wrap, zoomed drags do not page, two fingers are not a swipe, the toolbar's next still pages),
  `nsh test --target macos src/ui/controls/dev/lightbox-zoom.screens.test.tsx` (the Mac's toolbar zooms natively to 8×, reset and a double press return to the fit; not in the headless sweep) and `scripts/device-test.sh android src/ui/controls/dev/lightbox-zoom.device.test.tsx` (the same on the emulator),
  a tap outside waiting for a second, swipe vs pan when zoomed, the lightbox's swipe paging; the Mac ignores touches),
  `nsh test src/ui/controls/dev/anchor-room.test.tsx` (`anchorRoom` on macOS and Android: 12 pt under the top inset,
  remeasured as the anchor grows and reopens),
  `nsh test src/ui/controls/text-range.test.ts` (which lines a text range covers),
  `nsh test src/ui/tokens.test.ts` (the theme tables: the 9 presets, Darkest, half-strength lines, the table grid, the tree guides, the shadows and their Android elevation),
  `nsh test src/ui/appearance/fonts.test.tsx` (each platform's default stacks, in the app on iOS, Android and the
  Mac), `nsh test src/ui/motion.test.ts` (the shared
  indicator clock).
- `nsh test src/ui/controls/host-filter.test.ts`: the host
  filter's label, local-first order, dot colours and the Connecting ring. `nsh test src/ui/icons/dev/icon-tints.test.tsx`: every color an
  `Icon` can emit (`tint-<color>`, `group-hover:tint-<color>`) is a theme token in every preset and resolves with
  `token()` in the running app (NSH logs an unknown run-time class only to stderr, which a test cannot read).
- `nsh build src/ui/gallery/entry.tsx -o .nsh/ui-out` must print no "unknown class" warning.

## Known gaps

- Mobile, Android ripple and elevation (NSH 0.8.0): `ripple` and `elevation` exist only on a plain view's `android`
  prop (`AndroidHostProps`). `nsh/base`'s Button (under `Pressable`, `Button`, `IconButton`), `Menu`, `Select`,
  `Popover`, `Tooltip` and `Toast` take `ComponentHostProps`, which has no `android`. So a `Pressable` keeps its pressed
  fill on Android and those popups keep their box shadow there (`SHADOW_CLASS` would leave them with none). A `View`
  with `onPress` can take press-highlight.android.tsx's ripple itself:
  `android={{ ripple: { color: token("interaction-highlight"), foreground: true } }}`. NSH has no hardware-keyboard
  API, so `Kbd` shows no chips on iOS and Android. The sheet's slide is
  NSH's own (gorhom's 250 ms `Easing.out(exp)` on Android, a spring on iOS, are not configurable). `nsh/base`'s
  Input has no `disableFullscreenUI`. There is no `presentation: "replace"` stacking for sheets: NSH sheets stack
  over each other. A headless `nsh/test` layout reports a sheet resting below its largest detent unmoved (the
  panel is as tall as the largest and the frame fills it), so tests check the frame against the panel and the
  devices show where the sheet rests.
- The anchored picker with a search row on top is `ComboboxPopover` (or `Select searchable` for a plain field). `ComboboxPopover` has no custom-value row (`allowCustomValue`), no `desktopFixedHeight` (pass `maxHeight`) and stays a popover on phones.
- `HostFilter` retries offline hosts on opening only with `retryOnOpen`; its popover is the
  desktop one on phones too, so the "Filter by host" sheet title does not appear there.
- Element props (`actions`, `footer`, `leading`, `children`, …): NSH builds a JSX prop again on each read, an `If`'s
  value accessor included, so controls hold them in a `computed` and read that. A caller's prop expression that
  reads a signal is still rebuilt when the signal changes (a popover in it starts closed again): key it (`Each … key`).
- Escape in a focused field: NSH hands the first Escape to the input (macOS blurs it; a headless run does nothing),
  so a `Dialog` with a focused `TextField` closes on the second Escape. `SearchInput` / `BareInput` `onEscape` closes from the field; `TextField` has no `onEscape` yet.
- The dialog card eases in from -4 pt over 160 ms; it leaves with the fade only. There is no easing of the overlay's opacity with `ease`.
- `Tabs` covers the tab row's look, selection, close, unread marks and per-tab context menus; no
  drag-to-reorder yet (each tab is its own subtree, wrapped by its menu, so a drag layer can wrap it the same way
  without an API change).
- `Lightbox`: "Save image" is the caller's (NSH has no save dialog). Touch swipe paging is iOS and Android; the
  Mac pages with ← / →, the toolbar and the wheel, and a trackpad swipe is out of scope (the web build's touch
  screens get the pointer's handlers, which pinch and swipe with touch pointers too).
- `revealTextRange`: headless runs lay a text out as one line, so there it places the whole text; the line-exact
  placement needs a platform's text layout.
- Focus moves: a question card focuses the next question's first stop with its option's `ref` (`focus()`) once the
  option is laid out (`onLayout`: a view not on screen takes no focus); a multi-select option is an NSH
  `Checkbox` (Tab, Space and Return). There are no arrow keys in checkbox lists (only radios); the question tabs are NSH
  `Tabs`: one Tab stop at the selected tab, Left, Right, Home and End move to a tab and select it.
- `ZoomableImage`: the zoom is NSH's Scroll zoom on iOS, Android and the desktops; a headless run does not zoom, so the zoom checks run on the Mac and on the emulator (the `*.screens.test.*` and `*.device.test.*` files).
- `HoverCard` doesn't close a sibling card on the same layer (one card per layer).
- `Menu` / `ContextMenu` `contentTestID` sits on a view around the items inside the popup, not on the
  popup surface itself (`nsh/base` menus take no popup test id); `layout()` of it is the items' box.
- Indicators run while mounted. They are not stopped while they can't be seen (`useIndicatorMotion`: a hidden
  retained panel, the app in the background); there is no check for either.
- Reopening a `Menu` right after a choice in a `Submenu` has brought the submenu back open (an `nsh/base` quirk,
  reproduced without our styling; seen while menus had an exit, not rechecked since they close at once); the
  first Escape then closes only the submenu.
- File icons map by extension only; names like `Dockerfile` or `go.mod` get `_default`.
- The side panel sheet's content drag, claimed: `BottomSheet`'s `contentPan={false}` puts a pan-responder claim on the content
  wrapper, so a drag on the body stays with the body and only the grabber and the header (outside the claim) pan
  the sheet. The claim holds wherever responders arbitrate (headless, the web, the desktop:
  src/app/workspace.test.tsx); on iOS and Android NSH's native Sheet still takes a content drag
  outside a scroller (and a scroller hands its downward drag over at its top), which no JS claim stops there:
  check it on a device. The only caller is `src/app/panels/SidePanelSheet.tsx`: the compact dialogs
  (`src/ui/controls/dialog.tsx`'s SheetDialog) and menus (`src/ui/controls/popover.tsx`'s SheetPopover) carry no
  claim, so their drag behavior is unchanged. The claim answers only while `contentPan` is `false`, and the sheet frees it
  on the Work tab (one scroller: on the web the claim took the finger from the card, so it never scrolled), where a drag
  scrolls the card first and hands a downward drag over to the sheet at its top.
- Clipboard images on Android: NSH's Android clipboard holds text only (`Clipboard.readImage` rejects with
  `ERR_FEATURE_UNAVAILABLE_ON_PLATFORM`, `hasImage` is `false`). The composer's **Paste image**
  menu omits that action on Android; a paste from the keyboard still attaches an image (`Input.onPaste`).
  Caller: `src/features/composer/attachments.ts`.
- macOS runs log `Tokens is not supported` (setTheme on AppKit) once; it is harmless.
