// Leaves the app for a Back nothing in the app consumed: on Android the task goes to the background. NSH's own
// default for that press, `BackHandler.exitApp()`, calls `Activity.onBackPressed()`, which on Android 12 and later
// finishes a task that did not start from the launcher (a notification, a link), and the app's state is lost.
// The native module native/hoorse-android-task moves the task to the background instead.
// Without it (the web, the desktops, headless runs) NSH's default is used.
import { BackHandler } from "nsh/mobile";

/** `hoorse-android-task`'s `HoorseAndroidTask`: resolves `true` when the task moved to the background. */
export interface AndroidTaskModule {
  moveTaskToBack(): Promise<boolean>;
}

let task: AndroidTaskModule | null = null;

/** App.tsx gives the loaded module (`loadNativeModules().androidTask`); tests give a stand-in, or null. */
export function configureLeaveApp(module: AndroidTaskModule | null): void {
  task = module;
}

/**
 * Leaves the app with its state kept. The native call decides: `BackHandler.exitApp()` runs only when
 * the module is missing or answers `false` (no activity to move), as Default's MainActivity falls back.
 * A failed call does nothing, because finishing the activity is what this avoids.
 */
export async function leaveApp(): Promise<void> {
  if (!task) {
    BackHandler.exitApp();
    return;
  }
  let moved: boolean;
  try {
    moved = await task.moveTaskToBack();
  } catch (error) {
    console.error("[leaveApp] the task couldn't be moved to the background", error);
    return;
  }
  if (!moved) BackHandler.exitApp();
}
