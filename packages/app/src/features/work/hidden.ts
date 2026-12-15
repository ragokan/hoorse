// The per-device choice to hide the Work card column: stored in NSH Storage, shown by default.
// The Hydration read is asynchronous; a choice made before it lands wins and is written over it.
import { signal, Storage } from "nsh";

export const WORK_CARD_HIDDEN_KEY = "@hoorse:work-card/card-hidden";

const hidden = signal(false);
let hydrated = false;
let pending: boolean | undefined;

const persist = (value: boolean) => {
  void Storage.setItem(WORK_CARD_HIDDEN_KEY, value ? "true" : "false").catch(() => {});
};

void Storage.getItem(WORK_CARD_HIDDEN_KEY)
  .catch(() => null)
  .then((raw) => {
    hydrated = true;
    const stored = raw === "true";
    const chosen = pending;
    pending = undefined;
    hidden.set(chosen ?? stored);
    if (chosen !== undefined && chosen !== stored) persist(chosen);
  });

void (() => {
  try {
    Storage.on("change", (event) => {
      if (event.key !== WORK_CARD_HIDDEN_KEY) return;
      hydrated = true;
      pending = undefined;
      hidden.set(event.value === "true");
    });
  } catch {
    // No cross-window storage events on this platform.
  }
})();

/** Whether the user hid the Work card column on this device (reactive; default false). */
export function cardHidden(): boolean {
  return hidden();
}

/** Hides or shows the Work card column on this device; persisted. */
export function setCardHidden(next: boolean): void {
  hidden.set(next);
  if (hydrated) persist(next);
  else pending = next;
}
