# Design

Use the shared tokens and controls in `packages/app/src/ui` ([README](../packages/app/src/ui/README.md)). Keep surfaces quiet: show the action, its state and the context needed to choose it. Reuse a control before matching its styles by hand.

## Components and hierarchy

Use the shared pane toolbar for icon actions in pane chrome. Use `PressHighlight` for custom interactive rows: it provides button semantics, keyboard focus and optional state fill without styling the row's content. A scroll gesture must be able to cancel a press.

Use the interface size for controls, navigation and metadata, the content size for prose, the code size for code, diffs and editors, and the Work card size for the Work card. Keep the four sizes independent. The Work card has its own ladder (`scaleWorkFontSize`, `workFontSizes()`: its `base`, `sm`, `meta` and `xs` scaled from the setting the way the interface ladder scales from Interface size, never under 12 pt), so a change to it never moves a shared `text-size-*` token. Its default is 16 on a pointer and 15, the phone's own sizes, on a touch device. The shared theme owns appearance defaults and palette application.

Use normal weight (300) for content and row titles. Use medium (450) for structural labels, modal titles and button labels; the primary button's label is semibold (500). `ScreenTitle` is semibold (500), at every width. Every weight comes from `packages/app/src/ui/design/weights.ts` (`weightClass`, `weightValue`, `codeWeightValue`), never a `font-<name>` class or a numeric `fontWeight`. Text weights are regular 350, normal 300, book 400, medium 450, semibold 500 and bold 550 on every device. Settings › Appearance › Fonts › Font weight adds −100, −50, 0 (default), +50 or +100 to text weights on that device only (interface, chat and Markdown); resolved text is clamped to 200–650, so 0 draws 350/300/400/450/500/550 (regular, normal, book, medium, semibold, bold), −100 draws 250/200/300/350/400/450, −50 draws 300/250/350/400/450/500, +50 draws 400/350/450/500/550/600 and +100 draws 450/400/500/550/600/650. Code never takes the offset and keeps its own weights (normal 400, book 500, medium 550, semibold 600, bold 600) across code blocks, diffs, command output and the file Editor on every platform. Markdown strong text draws semibold (500 at 0, following the Font weight offset), while Markdown headings and table headers stay bold (550), body text and question cards' question text draw at the chat body's book (400, in the stream too) and code inside bold keeps its code weight (600). Bold is the heaviest text weight: `MIN_TEXT_WEIGHT` (200, normal at −100) and `MAX_TEXT_WEIGHT` (650, bold at +100) hold every resolved text weight, so the six tokens differ at every step (a tighter bound would draw normal like regular, or bold like semibold), while code tops out at 600 (`MAX_CODE_WEIGHT`), the native Markdown engines' bold faces included. Foreground identifies the primary content; `foregroundSecondary` labels quiet controls (nav rows, tool rows, pickers, ghost buttons); `foregroundMuted` carries context and glyphs, and meets WCAG AA (4.5 : 1) on every surface up to `surface2` in every theme. There is no dimmer text tier: separators are a line colour, `borderAccent`; a mark that is no line (a scrollbar's thumb, an outline's resting ticks) is `foreground` at 14 %, since lines are fainter than a mark can be; the composer's empty placeholder is `foregroundMuted` (the mockup's dim tone), a text tone, never a surface token. Do not lower SVG opacity to make a quieter icon: overlapping strokes become uneven.

The placeholder on the composer's `surface1` and every other muted text must meet the 4.5:1 text target in each shipped palette: check contrast when a palette's dimmed tones change and fix shortfalls by raising `foregroundMuted`, not by switching tokens per screen.

## Buttons

Text actions use `Button`. Features import controls from the `src/ui` barrel, not directly from `nsh/base`. Do not add raw pressable imports outside UI primitives; remove any existing lint exemptions as callers migrate.

Choose a variant by its role:

| Variant       | Role                                         |
| ------------- | -------------------------------------------- |
| `default`     | The primary action; at most one per surface  |
| `secondary`   | Ordinary action; component default           |
| `outline`     | Low-frequency row action                     |
| `ghost`       | Navigation or structural chrome              |
| `destructive` | The destructive action inside a confirmation |

A destructive operation starts from quiet page chrome and confirms before it runs. Ask for archive confirmation only when the inspected session tree has running work that the archive would stop ([session lifecycle](agent-lifecycle.md#archive-and-automatic-archive)).

Buttons, fields and segmented controls share a size ladder. A row supplies its trailing control size; do not shrink an individual control's padding or font to force alignment. Use `resolveControlSizing` or `bySizing`: compact layouts or a touch-primary device take touch sizes, including an iPad with a trackpad. Otherwise use pointer sizes. The primary-pointer fact is read at startup; changing inputs alone does not resize controls. Gate swipes on touch capability, not control size.

On dense touch toolbars, use shared geometry for the discs and glyphs. Keep full touch targets: adjacent highlights can touch but must not overlap. A run of row icons whose gap cannot fit two 44 pt targets keeps the full floor on its free outer sides and takes at most half the gap toward a neighbour, so the press areas meet without overlapping; where the gap or the window edge still caps one, it takes the largest area that fits and the frames stay unchanged (`rowIconRunHitSlop`). A row that clips its labels on pointer layouts leaves overflow visible on touch so a child's hit slop is not cut off. Align the end controls' visible ink with the composer text rails without shrinking their targets. Leave clearance before the always-painted Send and Stop controls; apply optical offsets to glyphs, not hit areas.

Controls layered over a full-window image (the lightbox and the Files image preview) take the `overlay` icon-button step: 40 pt frames with 22 pt glyphs and 12 pt corners on pointer layouts, 12 pt gaps and a 16 pt inset from the viewport edge, added to the safe-area insets. Touch layouts keep the 44 pt target, 20 pt glyph, 6 pt corners, 4 pt gap and 8 pt inset. The larger frame gives the toolbar weight over the image while the shared icon-button states and focus ring stay the same.

An icon-only control's glyph matches the header icons and rests at `foreground`; a glyph beside a label rests at `foregroundMuted`, so the two read as one quiet unit (`toolbarGlyphsFor`). Header and toolbar interaction fills use `interactionHighlight` as a background, preserving content opacity: the theme's text at 4 %, so on any surface it is that surface's next step (the mockup's `--s1` hover), and the glyph turns `foreground`. Draw icon-button keyboard focus rings inside the control frame in `accentBright`. Check for at least 3:1 contrast against adjacent colors in each shipped theme.

The composer frame keeps one ring, `borderAccentOverPage`, focused or not: mockup 01 draws no focused composer, and the accent would outline the largest control on screen; the caret and the focus hint show focus. Hover does not change it. Fields have no ring at rest (the mockup's `.other` is its `surface2` fill alone): hover takes the fill's next step, `surface3`, and focus the 2 pt accent ring.

## Surfaces and alignment

Group related settings rows inside one card. `SettingsCard` owns separators; sections own the gap between groups. Page lists use spacing and selection fills instead of a border per item. The window's panes (the sidebar, the main column, the Work column, the side panel, and Settings' two) are rounded boxes 4 pt apart on the darker `surface-shell`, with no line and no shadow between them, from 600 pt up (`packages/app/src/app/layout/panes.ts`); compact screens run edge to edge, and Trustme keeps one dividing border. Only a surface raised over the transcript casts one, `SHADOW_CLASS.lg` (the docked permission and question cards, the composer on wide windows, the panel dialog); phones draw the composer flat, and a scrolling list ends at the header's hairline, without a fade.

The look is Ink & Signal: a quiet canvas where colour means something (a status, a diff, the one action to take next). Every theme mixes its surfaces, lines and text levels from its own palette once, when the theme is built (`buildInkColors` in `tokens.ts`), and nothing mixes colours while rendering. Surfaces are the theme's text mixed into its page; the chat page, the sidebar, the drawer and the side panel share one colour (`surface0` and `surfaceSidebar` are the same, a Monokai theme's background a quarter to black), told apart by the sidebar's right border; code, diffs and command output sit in `surfaceWell`, the page 20 % toward black so it stays a recess under it (a file's source in the side panel does not: it draws on the panel's surface). Lines are faint: the text at 4 % (`border`) and 7 % (`borderAccent`), about half of mockup 01's (`LINES` in `tokens.ts`; Trustme keeps the mockup's 7.5 and 13 %, which its light theme needs); draw one only where the mockup does, and let everything else (fields, pills, hovered and pressed controls) stand on its fill. A filled box's ring (a card, the composer, a chip, a settings group) is the text at 5.5 % (7.5 % for the accent ring) flattened over what the box sits on, `borderOverPage`, `borderAccentOverPage` or `borderOverSidebar`; at 4 % it would be the box's own fill: mockup 01 draws these rings outside the box, over the page, and a translucent border inside the box would blend over its lighter fill and read up to twice as strong. A card has two levels of line: its ring is `borderAccentOverPage` and the hairlines inside it (around a bleeding diff, between rows) are `border`; a card adds no colour token of its own. Status, diff and pill colours are the palette's six signals; Stop is the only red fill, and `default` (the accent fill) the only filled button on a surface. Quiet actions take `outline`. Code in code blocks, files and diffs takes the theme's `syntax` group: Monokai Pro's mockup mapping from the theme's own palette (keyword red, string yellow, function and class names green, parameters orange italic, numbers purple, types cyan, comments the dim tone italic); OpenCode Dark has the OpenCode app's own code colours instead (`InkPalette.syntax`).

Use the opaque `tableGrid` tone for Markdown tables so overlapping strokes do not brighten where the grid lines cross. It is `border` flattened over the lightest surface it crosses, the header's `surface2`, so it stays a step above both row stripes.

Tree indent guides use `treeGuide`, the foreground made translucent to 1.35:1 on the sidebar, so the line keeps that weight on hover fills and every theme. A solid `border` varies between themes and fades into a hovered row.

Align visible glyphs and text to common rails. Grow hit targets outward from those rails. An absent icon must not shift a label. Use a small documented optical offset only where the glyph's ink disagrees with its box. Keep control dimensions stable across hover and pending states; revealed actions must not move the pointer target.

The transcript is one centred column (`content-max-width`), Standard 900 pt, Wide 1040, Wider 1240 or Full window (no cap, the 16 pt side padding kept; Settings › Appearance, per device); the composer, its chips, the cards docked above it and the callouts that replace it are the same column under it (`dock-max-width`), sharing one side padding value on pointer and wide layouts. When a timeline outline is shown, the transcript and the composer's lane share one column. Reserve outline space on the left and mirror only as much of that gutter on the right as the selected column width permits. Fullscreen composing does not reserve outline space.

A section explanation belongs in its heading's `info` tooltip. A row explanation belongs in that row. Keep error text at the smallest scope that can explain the failure.

## Corners

Settings › Appearance › Corners offers five styles, saved per device (`corners`): Default, Nested, Sharp, Round and Pills. A style is ten numbers, one for each part of the app (`CORNER_STYLES` in `packages/app/src/ui/design/radius.ts`), so a new corner takes the token of the part it belongs to: a card is `card`, a thing you press is `button`, what highlights behind a row is `row`. A corner on the wrong token looks right in Default and wrong in the other four.

- Default keeps the rule of 2026-12-16: nothing above 12 and nothing fully round. The other styles may go above it.
- Default gives some parts a second size (`card-8`). The other styles draw both alike, so don't rely on the difference.
- Dots, bars, switches, checkboxes and radio marks keep their shape in every style (`round`, `mark-N`): the shape says what they are.
- A style changes corners only: it moves no box and no text, and the same boxes are rounded in every style. Round did the same work as the version before styles (starting, streaming, switching, scrolling and memory on a Mac, 2027-01-01).

## Long text

Do not cut the part of a string that tells two rows apart. A row that names a path leads with the folder's name and puts the parent second, cut from its start. A name beside an ID keeps the ID whole and moves it to a second line when both do not fit; a picker keeps its width. Prose such as an error message wraps. Only code and command output scroll sideways.

Give a pill, chip or row around text a `minHeight`, not a fixed `height`, so it can grow with the device's text size. At compact and wide widths, check what the reader can actually see, not just the underlying string. On Android, check large text for clipping and labels near the fit boundary for premature ellipsis from width rounding.

## Pickers and tasks

Use `DropdownMenu` for a small fixed action/value set, `ComboboxPopover` for searchable options and `ContextMenu` for actions on a target ([menus](menus.md)). Use `AdaptiveModalSheet` for a focused task, `FormSheet` for a form with a submit action and `confirmDialog` for imperative confirmation (the platform's own alert; a confirmation that needs pending or error state is a `FormDialog`, as Remove host is). Do not add a custom modal for these jobs.

`confirmDialog` is the system's alert (NSAlert, UIAlertController, a Material dialog), so it is not themed and has no testIDs. The system queues alerts, owns the keyboard and the key focus while one is open, and keeps it up when the page behind it changes: the app does not cancel it on navigation. A caller closes over what it acts on (the session, the file) instead of reading the current page when the answer comes. A destructive question passes `destructive: true` for the system's destructive role.

Follow [forms](forms.md#the-form-model) for editing lifetime and [floating panels](floating-panels.md) for content insets, portals and native presentation. Do not add a second compact gutter around sheet content.

## Responsive layout

Use `useIsCompactFormFactor()` for layout and the shared sizing gate for touch targets. The compact boundary is 600 logical points wide; a window shorter than 600 points, such as a short desktop window, keeps its layout but folds the sidebar's nav rows into one icon line ([mobile panels](mobile-panels.md)). The [side panel](side-panel.md#column-or-sheet) has its own width rule for two columns. A narrow content pane can need compact controls inside a wide window. Keep these decisions separate.

Lay out fixed-width columns by the row's measured width, not the window's. In History, drop the host column first, then stack the row before the title or folder name falls below its minimum. Keep enough of the folder name visible to distinguish worktrees that share a prefix. Measure before the first paint and recompute when the available width changes, including when the sidebar docks or resizes.

The shell owns route framing. Keep the route tree mounted when appearance changes so navigation state is preserved.

Give each window edge one safe-area owner. Follow the [safe-area rules](floating-panels.md#safe-areas) when nesting sheets and overlays.

## Copy and voice

Use sentence case and imperative actions: Add host, Save, Cancel, Restart. Keep labels short, with no trailing period. Explain a recoverable error directly and provide an action where possible. Use the terms in [the glossary](glossary.md).

## States

Keep loading and errors next to the affected operation. Use `LoadingSpinner`, menu item `status="pending"`, and `Alert` rather than custom copies. Preserve the previous value during a refresh when the resource supports it. A disconnected host has not answered with an empty list.

A resource that needs a choice first is empty, not loading: with no project selected the model control says "Choose a project to see models" and Create is disabled. Give the reason where the control is. Put a disabled control's tooltip on an enabled wrapper (`SendButtonTooltip`). Keep the reason in the accessibility hint so it is available without hover, including in compact layouts.

Say what failed, once per surface. A failed OpenCode read says "OpenCode is unavailable": the daemon's fallback message (`OPENCODE_UNAVAILABLE`), the sidebar notice and History use the same words, and a message that already names a specific cause, such as a timeout, keeps it. An alert that gives the reason is not repeated as an inline error under the composer. Put Retry with the message where trying again can help, and make it do the work the failure needs: a refused event subscription is sent again (`retrySessionRead`), because a plain refresh waits for the stream and does nothing. An unsupported OpenCode version needs an update, and an offline host or an OpenCode the daemon reports down comes back by itself, so none of them gets Retry. The store keeps the native client's wrapper around the daemon's error, so read the code along `cause` (`isOpenCodeUnavailable`). Key a session read failure and its Retry to the session that was read, and show them only in that session's pane. The sidebar and History add no notice of their own unless OpenCode is the cause. The store loads the session list regardless of that read ([timeline sync](timeline-sync.md#snapshot-recovery)).

A failure stays visible until retry or dismissal. A disappearing toast cannot be the only record of a failed action. See [fallible actions](testing.md#fallible-user-actions).

A host that is offline uses muted status, and every session row of it reads Unknown. Where its last data shows, one muted line gives its age, "Offline · last updated 18:46", and says what is off ("· Send is off" above the composer); it never takes the error treatment ([offline](connected-hosts.md#offline-the-last-data)). A control that writes to the host is disabled or left out, never left to fail with a toast, and nothing is claimed that only the host could confirm: the Dashboard's Needs You reads "Unknown while the host is offline", not "Nothing needs you right now". Do not keep the badges that survive a disconnect (Needs You, Ready to review) beside rows whose live status went away. Reserve error treatment for a refusal or a problem the user can act on. Reserve space for late badges, counters and actions so state changes do not reflow a row under the pointer. Disable the same control with opacity instead of inventing a disabled palette.

Do not animate a brain icon in reasoning rows, group summaries or the working indicator. See [reasoning disclosure](agent-stream-performance.md).

## Status and identity

Use semantic status tokens. `StatusBadge` owns the tinted pill fill and corresponding text; dots have their own tokens because a small solid mark needs a different contrast band. Do not hand-build translucent status colors or invent a separate palette for one screen. Idle and Done stay apart: Done is the muted grey (`foregroundMuted`, `statusPillMutedTint`), and Idle is a soft yellow (`statusIdle`, `statusPillIdle`, `statusPillIdleTint`; `idleYellow` in `tokens.ts` settles the Monokai palette's yellow 25 % toward grey), calmer than the orange warning so it reads as resting. Hoorse Dark and Trustme use their palette's yellow as is. The Work count, the "Attention" row and the machine Swap ring read `statusNeutral` and `statusPillNeutral`, not the idle tokens, so they keep the colours idle had before it turned yellow.

Keep identity colors in their shared contrast band and use the shared foreground helper for host labels. A generated project icon is a solid square in its identity colour's light tone with a semibold initial in `surfaceSidebar`, sized from its tile (`size × 0.5 + 2.5` pt: 13.5 on the 22 pt sidebar badge, 15.5 on the 26 pt phone one, 12 on 16 pt tiles, 22.5 on the 40 pt edit preview, never under 12 pt). Keep identity and execution state separate.

A project's generated icon takes its colour from the server and project IDs that `ProjectIconView` receives, and derives the key itself. A surface never passes its own key: the sidebar, Command Center, project picker and Settings must show one colour for one project.

## Provider marks

Resolve OpenCode provider IDs through one shared provider-to-mark map on every surface. Add a new mark and its ID mapping there, not in individual pickers or rows. Use monochrome single-path SVGs tinted by the theme ([icon assets](../packages/app/assets/icons/README.md)). This table records each mark's source and licence:

| Mark       | Source                                                                              | Licence                                                                                                     |
| ---------- | ----------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| OpenDesign | `/favicon.svg` from open-design.ai, read 2026-12-08                                 | Apache-2.0 for the project's files (github.com/nexu-io/open-design); the name and logo belong to its owners |
| OpenKodo   | `/favicon.svg` from openkodo.ai, read 2026-12-19; strokes and dot drawn as one path | No licence stated; the name and logo belong to its owners                                                   |

## Bundled fonts

Settings › Appearance's Interface font menu offers Geist and Inter; the Code font menu offers Geist Mono. They ship
as WOFF2 variable fonts in `packages/app/assets/fonts/`. At launch the app awaits `Storage` for the saved choice and
registers only the chosen bundled font(s) before the root mounts; System registers none, and another bundled font is
registered on demand when picked in Settings. The Mac, the desktop web app and the Android app draw them without an
installed-font check and at exact variable weights (NSH's `registerFont` decodes WOFF2 and sets the `wght` axis on
Android). iOS bundles no font: its package holds no font file (the `hoorse-no-bundled-fonts` resolve condition
resolves `#bundled-font-files` to an empty module), it draws the system font, and Settings › Appearance shows no font
rows there (a saved bundled choice reads as System; a browser in the phone or tablet idiom behaves the same, though
the web bundle still carries the files). The Default entry stays the system face: "System" on phones and tablets
(including Android, where the bundled fonts are offered beside it) and "Default (SF Pro)" / "Default (SF Mono)" on
the Mac. Each font's source, version, SHA-256 and licence are recorded in
[assets/fonts/SOURCES.md](../packages/app/assets/fonts/SOURCES.md); the OFL licence files ship beside the fonts.

Ligatures and contextual alternates are off everywhere (`liga`, `clig`, `calt`, `dlig` at 0): the shared static style is inherited from `AppearanceProvider`'s root and carried by the shared text and code styles, so interface text, chat, Markdown, code blocks, diffs, the Editor and command output draw plain glyphs with no per-row work.

| Font              | Source                                                                         | Version | Licence     |
| ----------------- | ------------------------------------------------------------------------------ | ------- | ----------- |
| Geist, Geist Mono | [vercel/geist-font](https://github.com/vercel/geist-font/releases/tag/v1.10.0) | v1.10.0 | SIL OFL 1.1 |
| Inter             | [rsms/inter](https://github.com/rsms/inter/releases/tag/v4.1)                  | v4.1    | SIL OFL 1.1 |

## Constraints

Do not add hardcoded colors outside palette/identity definitions, local spacing scales, bespoke status pills, raw loading indicators, or hover handlers on nested press targets. Follow [hover](hover.md) and [forms](forms.md) at their boundaries.

Keep animated running feedback active under Reduce Motion. On Android, keep the launch hand-off to a short cross-fade with no movement or zoom. Run the loader, status ring and tool-call shimmer in steps on the platform animation engine, without per-frame app work. See [running indicators](running-indicators.md) before changing them.
