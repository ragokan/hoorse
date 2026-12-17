# Hover

Keep the hover region around both the row and its revealed actions. The row handles selection; each action handles its own press. See `packages/app/src/features/sidebar/components/SessionRow.tsx`.

## The pattern

Use shared row density and reserve a fixed trailing slot. Hover must not change the row’s padding, border width, dimensions or element type. Use hit slop to enlarge an icon’s target without enlarging its painted box. The Work card’s Attention rows keep their full resting width and reveal Answer and ✓ over a masked hover plate at the row’s right end: 24 pt of fade into the row’s hover background, then solid behind the controls (`packages/app/src/features/work/need-row.tsx`).

Keep menu state in the row. Pointer leave alone must not hide or unmount an open menu’s trigger. Suppress the hover card while either row menu is open.

During inline rename, hide hover actions and detach row selection, drag and context-menu handlers without marking the row disabled: the editor must remain operable and be announced as such. Keep the row body mounted and the editor in the one-line title slot. Use the rename sheet on compact or mobile layouts and when the branch name is the row title.

## Failure modes

Pointer leave can arrive during a Tab handoff. Give focus a frame to settle before hiding actions, and keep a revealed control mounted while it has focus.

## Native fallback

Use the shared [design](design.md) layout rules. On touch and compact layouts, make actions reachable directly or through the menu without hover, even with an attached pointer. On iOS and Android, `HoverCard` renders only its trigger.

## Real gaps with floating panels

Use `HoverCard` (`packages/app/src/ui/controls/popover.tsx`) for interactive content, not a non-interactive tooltip. Give the pointer time to cross the gap and keep only one card open. Position it before first paint so an unplaced card cannot keep an unrelated area active. If the pointer returns during a hover-out fade, reuse the same card rather than creating a second accessible dialog.

For pointer opening, require actual movement over the trigger after entry. A trigger moving under a resting cursor or a finger dragging across it must not open a card. After Escape, scroll or resize dismisses it, require the pointer to leave and re-enter. Provide a focusable, accessible trigger and equivalent keyboard access.

Verify that the pointer can reach every revealed action and cross visible gaps, that open menus and keyboard focus survive pointer leave, and that the same actions work without hover.
