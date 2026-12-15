import type { App } from "nsh/test";

export const WINDOW = { platform: "macos" as const, width: 1200, height: 800 };

export function box(app: App, selector: string) {
  const l = app.layout(selector);
  return l ? { x: l.x, y: l.y, width: l.width, height: l.height } : null;
}

export const boxId = (app: App, id: string) => box(app, `id:${id}`);

// A headless run disables later captures in this suite only.
export function createShot<Args extends string[]>(wait: number, path: (...args: Args) => string) {
  let drawn = true;
  return async (app: App, ...args: Args) => {
    if (!drawn) return;
    await app.wait(wait);
    try {
      await app.screenshot(path(...args));
    } catch (error) {
      if (!/real platform/.test(String(error))) throw error;
      drawn = false;
    }
  };
}
