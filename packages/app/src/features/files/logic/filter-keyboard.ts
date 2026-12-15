import { isNative } from "../../../app";
import type { SearchFieldHandle } from "../../../ui";

/**
 * Opening a file covers the Files pane on a phone (a sheet tab), so the Files filter gives up the
 * software keyboard if it has focus when the file opens. Only that field is blurred, and only on native: the
 * Mac has no software keyboard, and another focused input, such as the composer, keeps its focus.
 * (`native` is for tests: the platform's own by default.)
 */
export function releaseFilterKeyboard(filter: SearchFieldHandle | undefined, native: boolean = isNative): void {
  if (native && filter?.isFocused()) filter.blur();
}
