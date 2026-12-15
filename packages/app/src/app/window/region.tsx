// Which window corners a pane holds. A header in a region that does not hold the top-left corner leaves out
// the traffic lights' inset and the sidebar toggle slot (Settings' detail pane, right of the
// settings sidebar). Outside any region a pane holds both corners, as the shell's columns did.
import { context, type JSX } from "nsh";

export type WindowChromeCorners = "none" | "top-left" | "top-right" | "both";
export type WindowChromeCorner = "top-left" | "top-right";

const CornersContext = context<WindowChromeCorners>("both");

function includes(corners: WindowChromeCorners, corner: WindowChromeCorner): boolean {
  return corners === "both" || corners === corner;
}

/** The corners both hold (intersectWindowChromeCorners): a region never gains a corner its parent lacks. */
export function intersectWindowChromeCorners(inherited: WindowChromeCorners, declared: WindowChromeCorners): WindowChromeCorners {
  const left = includes(inherited, "top-left") && includes(declared, "top-left");
  const right = includes(inherited, "top-right") && includes(declared, "top-right");
  return left && right ? "both" : left ? "top-left" : right ? "top-right" : "none";
}

/** Marks what its children hold of the window's top corners (within what the region around it holds). */
export function WindowChromeRegion(props: { corners: WindowChromeCorners; children?: JSX.Element }): JSX.Element {
  const inherited = CornersContext();
  return (
    <CornersContext.Provider value={intersectWindowChromeCorners(inherited, props.corners)}>
      {props.children}
    </CornersContext.Provider>
  );
}

/** The corners the calling component's region holds. Call it while rendering. */
export function windowChromeCorners(): WindowChromeCorners {
  return CornersContext();
}

/** Whether the calling component's region holds `corner` (useOwnsWindowChromeCorner). Call it while rendering. */
export function ownsWindowChromeCorner(corner: WindowChromeCorner): boolean {
  return includes(CornersContext(), corner);
}