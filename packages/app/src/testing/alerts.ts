// The system alert `confirmDialog` shows (NSH's AlertDialog), answered and read in headless tests. The runner calls
// the handler the moment an alert shows, so a test sets it before the press that asks the question; with none,
// the alert's Cancel is pressed. `app.dialogs()` keeps every alert the app showed, in order.
import { type App } from "nsh/test";

/** The alerts that show from now on press their confirm button (the last one). */
export function confirmAlerts(app: App): void {
  app.onDialog((dialog) => dialog.buttons[dialog.buttons.length - 1] ?? null);
}

/** The alerts that show from now on press Cancel (the first button). */
export function cancelAlerts(app: App): void {
  app.onDialog((dialog) => dialog.buttons[0] ?? null);
}

/** The alerts that show from now on close without a button, as Escape or a press outside does. */
export function closeAlerts(app: App): void {
  app.onDialog(() => null);
}

const seen = new WeakMap<App, number>();

/** Waits for the next alert the test has not read yet and returns it: its title, message and buttons. */
export async function alertShown(app: App) {
  const index = (seen.get(app) ?? 0) + 1;
  await app.waitUntil(() => app.dialogs().length >= index);
  seen.set(app, index);
  return app.dialogs()[index - 1]!;
}

/** The latest alert's title, message and buttons, as the texts a test looks for. */
export function alertTexts(app: App): string[] {
  const alert = app.dialogs().at(-1);
  return alert ? [alert.title, alert.message, ...alert.buttons].filter((text): text is string => typeof text === "string") : [];
}

/** The latest alert's message ("" when it has none). */
export function alertMessage(app: App): string {
  return app.dialogs().at(-1)?.message ?? "";
}
