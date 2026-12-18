// The screens of the Font weight sweep (weights.device.test.tsx on a device, weights.screens.test.tsx on the web target): the
// same screens at the Font weight steps, so a frame that does not change between 0 and +100 shows text the offset does not reach
// (a 100 step moves every token on every platform: macOS and Android draw the exact weight, iOS is unverified).
// Frames: <folder>/weights-<screen>-<step>.png, step m100, m50, 0, p50, p100.
import type { App } from "nsh/test";

export const ROUTE_KEY = "@hoorse:app/last-route";
export const SETTINGS_KEY = "@hoorse:app-settings";
export const STEPS = [-100, -50, 0, 50, 100] as const;
/** The ends and the middle: enough to tell text the offset does not reach (it stays the same at both ends) on a slow device. */
export const END_STEPS = [-100, 0, 100] as const;
export const stepName = (offset: number) => (offset > 0 ? `p${offset}` : offset < 0 ? `m${-offset}` : "0");

const NEW = { kind: "new", hostId: "local" };
const SESSION = { kind: "session", sessionId: "ses_fx_timeline", hostId: "local" };
const PLAN = "id:agent-stream-list >> text:Here's the plan for hardening the dispatcher: >> nth=0";
const SEEN = "text:Finish the loop conversion and run the whole suite.";

export interface SweepScreen {
  name: string;
  route: object;
  /** What shows once the screen is up (none: the launch cover going is enough). */
  ready?: string;
  /** Steps after it is up (a drawer, a typed draft, a scroll). */
  then?: (app: App) => Promise<void>;
  /** Only where the layout is compact (the drawer is a phone's). */
  compactOnly?: boolean;
}

/** Scrolls the stream until the reply with the heading, bold text and code block is in view. */
async function scrollToPlan(app: App): Promise<void> {
  const inView = () => {
    const y = app.layout(PLAN)?.y ?? -1e9;
    return y >= 120 && y < 480;
  };
  for (let i = 0; i < 80 && !inView(); i++) {
    await app.scroll("id:agent-stream-list", (app.layout(PLAN)?.y ?? -1e9) < 200 ? -300 : 300);
  }
}

/** Opens Settings through the sidebar (a Settings route is not restored from storage), then one of its pages when given. */
async function openSettings(app: App, page?: "appearance" | "hosts"): Promise<void> {
  if (app.shows("id:header-menu-button")) await app.press("id:header-menu-button");
  await app.waitFor("id:sidebar-settings");
  await app.press("id:sidebar-settings");
  await app.waitFor("id:settings-section-hosts");
  if (!page) return;
  await app.press(`id:settings-section-${page}`);
  await app.waitFor(`id:settings-${page}`);
}

export const SCREENS: SweepScreen[] = [
  { name: "new", route: NEW, ready: "id:message-input", then: async (app) => void (await app.type("id:message-input", "Typed composer text, 0123456789 mmmm")) },
  { name: "session", route: SESSION, ready: SEEN },
  { name: "reply", route: SESSION, ready: SEEN, then: scrollToPlan },
  { name: "session-draft", route: SESSION, ready: "id:message-input", then: async (app) => void (await app.type("id:message-input", "A draft in the session composer, 0123456789")) },
  {
    name: "drawer",
    route: SESSION,
    ready: "id:header-menu-button",
    compactOnly: true,
    then: async (app) => {
      await app.press("id:header-menu-button");
      await app.waitFor("id:sidebar-close");
    },
  },
  { name: "history", route: { kind: "history" }, ready: undefined },
  { name: "machine", route: { kind: "machine" }, ready: undefined },
  { name: "automations", route: { kind: "automations" }, ready: undefined },
  { name: "settings", route: NEW, ready: "id:message-input", then: (app) => openSettings(app) },
  { name: "appearance", route: NEW, ready: "id:message-input", then: (app) => openSettings(app, "appearance") },
  { name: "hosts", route: NEW, ready: "id:message-input", then: (app) => openSettings(app, "hosts") },
];
