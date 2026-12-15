// History's keep-focus rule (list-focus.web.ts `keep`). Pure: the screen passes its list region and the pressed
// control regions (a bulk button, a row's Delete, the delete-error alert).

/** What the rule reads of a focus region: whether the keyboard focus is inside it. */
export interface HeldRegion {
  owns(): boolean;
}

/**
 * Hands the focus to the list before a pressed control is disabled or removed ahead of a confirmation (the
 * confirmation returns focus to whatever held it on opening). With `controls`, only when one of them holds the
 * focus: focus that moved elsewhere meanwhile (the search field, which the keyboard reached while the press was
 * held) stays. Without `controls` (a row press, a click on empty space) the list takes it outright.
 */
export function keepFocus(list: { focus(): void }, controls?: readonly HeldRegion[]): void {
  if (!controls || controls.some((control) => control.owns())) list.focus();
}
