// The sidebar's touch gate (sidebar-workspace-row.tsx `isTouchPlatform = isNative || isCompact`): no hover, so
// the row's kebab and the project's actions always show, at touch size; rename happens in the rename sheet;
// long-press opens the row's menu. Reactive: an iPad crossing 600 pt in Split View switches.
import { isCompact, isNative } from "../../app";

export function touchLayout(): boolean {
  return isNative || isCompact();
}
