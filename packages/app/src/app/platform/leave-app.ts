// Leaves the app for a Back nothing in the app consumed: on Android the task goes to the background. NSH's own
// default for that press, `BackHandler.exitApp()`, calls `Activity.onBackPressed()`, which on Android 12 and later
// finishes a task that did not start from the launcher (a notification, a link), and the app's state is lost.
// The native module native/hoorse-android-task moves the task to the background instead.
// Without it (the web, the desktops, headless runs) NSH's default is used.
//
// A task the home app (the launcher) started needs none of this: Android's own Back at its root moves it to the
// background, with the system's back-to-home animation. That animation plays only while the window has no Back
// callback, and NSH keeps one for as long as the app has any Back listener or a page that prevents back (root.tsx,
// MobilePanels.tsx, screens.tsx). So where the system does the leaving (`systemBacksTask`), the app registers none at
// the root of Back and leaves the press to it. The system keeps only a task the home app started: any other start
// finishes the root activity on its Back, with the same animation, and its state is lost.
import { BackHandler } from "nsh/mobile";

/** `hoorse-android-task`'s `HoorseAndroidTask`: resolves `true` when the task moved to the background. */
export interface AndroidTaskModule {
  moveTaskToBack(): Promise<boolean>;
  /** Whether the home app started the activity; a stand-in without it counts as no. */
  startedFromHome?(): Promise<boolean>;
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

/**
 * Whether Android's own Back moves this task to the background with its state kept: the home app started the
 * activity. False for any other start (a notification, a link, `am start`) and where the module is missing or fails:
 * the app then keeps its own Back listener at the root and leaves through `leaveApp`.
 */
export async function systemBacksTask(): Promise<boolean> {
  if (!task?.startedFromHome) return false;
  try {
    return await task.startedFromHome();
  } catch (error) {
    console.error("[systemBacksTask] the task's start couldn't be read", error);
    return false;
  }
}
