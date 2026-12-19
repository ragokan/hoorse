# Agent stream disclosures

## The contract

Keep a tapped inline disclosure trigger at the same screen y in the first painted frame of opening or closing, without animation. Hold the top edge for headers and the bottom edge for `MessagePreview`: Show more/Show less is below the text, so the text changes size above it. Route the toggle through the timeline hold; the row should not manage scroll geometry. The trigger can move if there is not enough scroll room to hold it.

Choose sheets for tool details and groups in compact layouts and inline expansion in wide layouts. This is a form-factor rule, not an OS split.

## State that survives a remount

Keep expansion in the agent's timeline view, keyed by item ID, rather than in the mounted row. Decide the first painted shape in the mounting commit: resolve the message cap, fade, and control, and reserve gallery space. Use later layout reports for later size changes; ignore zero height from a hidden panel.

Tool image galleries reserve their rows before the images load. Wide layouts use fixed tiles;
compact layouts fit as many 3:2 tiles as the column can hold. The virtualized list mounts galleries
near the viewport, where they read stored originals and NSH decodes them at tile size.

## Who owns the offset

Only one owner moves the timeline at a time: placement or restoration, end following, a disclosure hold, or the reader's position. Reuse the end anchor if it already holds the bottom edge; otherwise suspend following during the hold. Correction events cannot reattach following. After a hold or gesture, resume automatically only at the measured end and once the reader releases control; overscroll past the end counts. A prompt submitted during a gesture can request following; rewind and tail-fetch completions cannot override a scroll away. A sent prompt scrolls to the end again as each new row arrives, until the list rests at its end or the reader scrolls: NSH drops an animated scroll's end target when the rows change, so its row arriving mid-scroll used to leave the list short of it.

A transcript drag cancels a hold or restore. Taps and gestures consumed by nested scroll surfaces do not take ownership. Verify a restored position from the observed offset after pending scrolls settle, not the requested destination. If restoration times out, anchor where it landed so a later reply cannot revive the old target. Move the timeline and composer with the keyboard by translation, not by changing list size, padding, or offset.

## Scroll view corrections

Reconcile a shrink from the pre-change offset and clamp once; starting from an already-clamped offset can apply the shrink twice. Hold partially visible triggers too. During a drag, suppress the end correction without disabling detached anchoring when older rows arrive.

On Android, touches on selectable read-only text should not trigger focus reveal; inputs, keyboard focus, and dragged selections still need it. On iOS, use the app's header fade rather than a scroll-edge effect that ignores keyboard translation. Keep status-bar taps from scrolling **any** Hoorse list to the top: the tap region can overlap header buttons. The rule is app-wide.

## Verification

Start with the `timeline.disclosure.test` tests in `packages/app/src/features/timeline/dev/timeline.entry-c.test.tsx`. Follow [QA](qa.md) for device checks of first-frame holds, drag and keyboard behavior, and iOS header taps. Exercise fast flings and long jumps with expanded turns under recorded host load; collapsed turns can hide blanking.
