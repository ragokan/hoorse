// A horizontal scroll of code (a diff, a tool call's command, file or output) that reports how far it is scrolled
// to the drawer (`registerHorizontalScrollOffset` on drag and momentum end, `unregisterHorizontalScrollOffset`
// on cleanup), which keeps its swipes from the mobile panels.
import { cleanup, type JSX, Scroll } from "nsh";
import { isNative, registerHorizontalScrollOffset, unregisterHorizontalScrollOffset } from "../../../app";
import { CHROMIUM_WHEEL_LINE } from "../../../ui/controls/layout";

let nextScrollId = 0;

/**
 * `<Scroll horizontal>` that, on iOS and Android, reports its offset when a drag or a fling ends
 * (`registerHorizontalScrollOffset`): while it is scrolled right, the drawer's open swipe fails and the swipe
 * scrolls the code back. It unregisters as it goes. The source reports only while its retained panel is active;
 * here only a showing tab is mounted (the side panel mounts its active tab alone), so mounting covers that. The
 * Mac has no drawer swipe: nothing to report.
 */
export function CodeScroll(props: { class?: string; contentClass?: string; children?: JSX.Element }) {
  let report: ((event: { offset: { x: number } }) => void) | undefined;
  if (isNative) {
    const id = `timeline-code-scroll-${++nextScrollId}`;
    report = (event) => registerHorizontalScrollOffset(id, event.offset.x);
    cleanup(() => unregisterHorizontalScrollOffset(id));
  }
  return (
    <Scroll
      horizontal
      class={props.class}
      contentClass={props.contentClass}
      onScrollDragEnd={report}
      onMomentumEnd={report}
      // Horizontal notches (Shift + wheel, a tilt wheel) glide like the message list around it
      // (agent-stream-view.tsx); a vertical notch goes to the vertical scroll around it.
      smoothWheel
      wheelLineHeight={CHROMIUM_WHEEL_LINE}
    >
      {props.children}
    </Scroll>
  );
}
