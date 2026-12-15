/** The desktop settings the app's local-daemon settings store reads and writes. Types only; nothing here is a daemon wire message. */

export interface DesktopSettings {
  notifications: { playSound: boolean };
  daemon: { runWhileOpen: boolean };
}

export interface DesktopSettingsPatch {
  notifications?: Partial<DesktopSettings["notifications"]>;
  daemon?: Partial<DesktopSettings["daemon"]>;
}
