# Floating panels

## Avoid the two-measurement flash

When placing a popover from measurements, measure content at its final width and keep it hidden, out of hit testing, and unfocusable until placement resolves. A placeholder width can publish a stale height and briefly reveal the wrong position. Opacity alone does not stop an invisible surface from taking presses.

## Bottom sheet lifetime

Drive the sheet from the owner's desired visibility and dismissal callbacks, not from a ref attaching or detaching. Gate overlays owned by a retained panel on whether the panel is active, not whether the opener is still mounted.

## Context across sheets

NSH stands a bottom sheet on the keyboard, and knows that only for `env(keyboard-inset-height)`: the shift read in JS does not. `BottomSheet` therefore wraps its content in `KeyboardContainerInsetScope`, and `contentKeyboardShift` reads 0 inside. Lifting by the shift again leaves a keyboard-high gap.

## Safe areas

Read safe-area insets where an overlay draws. For an overlay laid out in window coordinates, `keyboardWindowInset` includes the part of the safe area the keyboard covers. Count that overlap once. If the available height drops below a picker's minimum, lower the minimum as well as the maximum.
