# Menus

Use the shared NSH `Menu` and `ContextMenu` in `packages/app/src/ui/controls/menu.tsx` for press and right-click/long-press menus. Reuse their positioning and presentation; let drag own long press where the gestures compete. Choose by form factor, not platform: wide menus use anchored popovers with flyouts; compact menus can use a popover or one sheet with in-place pages. Share rows across triggers when the actions match (see [side panel](side-panel.md#tabs)); split the framing when they differ.

## Action rows

Reuse registered action metadata rather than redefining labels and icons in each menu. Keep labels consistent with shortcut help, Settings, and the command palette, and show the effective binding and pending label where applicable. Shorten the label when the row already names the subject (Archive, not Archive session). In session menus that offer pinning, show Pin or Unpin from the host's state; show neither until it answers. History rows are archived sessions and offer Restore and Delete.

Pickers, filters, and setting values are choices, not app actions. Use a check for `selected`, with `checkColumn` when choices need alignment. Reserve the active fill for the open submenu, not the chosen value. Keep independent toggles together as a checklist; use a submenu for a pick-one option whose current value belongs on the root row. Row density follows shared touch/pointer sizing, not sheet versus popover.

## Dismissal, pages, and focus

Close on selection when navigating away or opening another task surface; keep the menu open for updates to the current page. On iOS, sequence follow-up presentation after dismissal in shared selection handling, not in a callback owned by the disappearing surface or a call-site delay.

Keep one overlay, backdrop, and navigation path across pages. Back pops a page and restores focus to its opener if it survives; at the root it closes the menu. If a page disappears, fall back to a surviving ancestor. Close a retained menu when its panel goes inactive rather than hiding it with open state intact. Use the shared [overlay focus scope](keyboard-shortcuts.md#overlay-ownership): enabled sheet rows take Tab and activate with Space or Enter; popover rows use arrows rather than individual Tab stops.

Keep flyouts aligned to the row top and overlapping it so the pointer doesn't cross the backdrop. Let the shared surface own hover delays and cancel a pending close while the pointer is inside; follow [hover](hover.md). Resolve anchor geometry before entering and check other surfaces when changing shared positioning.

Form pages must not open or dismiss on hover. Use the [form kit](forms.md#form-kit) and keep input above the keyboard even in a content-sized sheet. Give a full-height page its own bounded scroller; let the header pan the sheet without making the body drag it. A virtualized list owns its viewport, scroller, and navigation to unmounted rows. Don't nest it in another scroller or swap its presentation while open; preserve pending keyboard destinations across status updates and skip disabled rows even offscreen. See [floating panels](floating-panels.md) for sheet lifecycle and backdrop rules.

## Model picker

Keep the wide picker the same size while open. It is one list with a heading per provider; the highlight starts on the selected model, or the first row. Show Agents only if the host has any; one provider and no Agents need just a list. Configure Agents in OpenCode; in-app edit controls are for existing Agents, not creation. Provider IDs can themselves be `agents`: keep `provider:` section keys and `provider-` test IDs distinct from the Agents entry.

Derive **Older models** per provider from native catalog metadata, not stored state. Fold only when another model in the same models.dev family has both a higher, unambiguous release version and a later UTC release day. Set aside size, date, and build tokens before looking for a single version number: GPT OSS 20B and 120B are sizes of one release. Missing or ambiguous metadata and same-day comparisons do not justify a fold. Never fold the host default; reveal the fold containing a selected model.

Search replaces the list with results across Agents and all providers. Identify each model's provider because IDs can repeat. Rank by match strength, then shown before folded, and mark folded results **Older**. Escape clears the query before dismissal. NSH's Command owns the highlight, Up/Down, Enter and the announcement; the app ranks the results with `filterable={false}`, because Command's own filter matches substrings only. Enter chooses the highlighted row. Keep search focused through pointer choices and fold toggles. Leave Enter to standalone controls.

On compact agent settings, use a sheet on phones and a dialog in a narrow composer pane of a wide window. Keep Thinking pills and Mode radios on Home, with Full access in the warning color. Model opens as the only in-place page, not a second sheet. Keep one accordion section open, with a fixed-height internal list and search below it. Escape or system Back clears search, then returns Home, then closes. Keep the field mounted on clear so delayed text updates can't swallow new typing. After a page mounts, focus the open section on Model and scroll it into view, or return focus to the Model row on Home; don't summon the touch keyboard during the handoff. Keep section triggers stable when toggled. Reveal the selection only once its list is visible, with bounded retries that yield to touch scrolling.
