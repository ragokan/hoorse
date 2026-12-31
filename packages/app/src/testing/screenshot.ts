import type { App } from "nsh/test";

export const WINDOW = { platform: "macos" as const, width: 1200, height: 800 };

export function box(app: App, selector: string) {
  const l = app.layout(selector);
  return l ? { x: l.x, y: l.y, width: l.width, height: l.height } : null;
}

export const boxId = (app: App, id: string) => box(app, `id:${id}`);

/** A suite's `shot(app, ...args)`: waits `wait` ms, then saves to `path`. A headless run disables later captures in this suite only. */
export function createShot<Args extends string[]>(wait: number, path: (app: App, ...args: Args) => string) {
  let drawn = true;
  return async (app: App, ...args: Args) => {
    if (!drawn) return;
    if (wait) await app.wait(wait);
    try {
      await app.screenshot(path(app, ...args));
    } catch (error) {
      if (!/real platform/.test(String(error))) throw error;
      drawn = false;
    }
  };
}
